BEGIN;
SET LOCAL lock_timeout='5s';

CREATE TABLE public.gift_voucher_shops (
 beautician_id uuid PRIMARY KEY REFERENCES public.beauticians(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 expires_months integer NOT NULL DEFAULT 6 CHECK(expires_months IN (3,6,12)),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.gift_voucher_orders (
 id uuid PRIMARY KEY,
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 token_hash text NOT NULL CHECK(length(token_hash)=64),
 input_hash text NOT NULL CHECK(length(input_hash)=64),
 booking_slug text NOT NULL, business_name text NOT NULL, stripe_account_id text NOT NULL,
 type text NOT NULL CHECK(type IN ('amount','treatment')),
 treatment_id uuid REFERENCES public.treatments(id) ON DELETE SET NULL, treatment_name text,
 amount_cents integer NOT NULL CHECK(amount_cents BETWEEN 1 AND 1000000),
 expires_months integer NOT NULL CHECK(expires_months IN (3,6,12)),
 purchaser_name text NOT NULL, purchaser_email text NOT NULL,
 recipient_name text NOT NULL, recipient_email text NOT NULL, message text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','expired','paid','partially_refunded','refund_pending','refunded')),
 checkout_payload jsonb, checkout_session_id text UNIQUE, checkout_url text,
 stripe_payment_intent_id text UNIQUE, stripe_charge_id text,
 voucher_id uuid UNIQUE REFERENCES public.gift_vouchers(id) ON DELETE SET NULL,
 refunded_cents integer NOT NULL DEFAULT 0 CHECK(refunded_cents BETWEEN 0 AND amount_cents),
 refund_requested_at timestamptz, refund_id text, attention_reason text,
 refund_fee_payload jsonb, refund_fee_id text,
 refund_fee_status text NOT NULL DEFAULT 'not_needed' CHECK(refund_fee_status IN ('not_needed','pending','complete','needs_review')),
 checked_at timestamptz NOT NULL DEFAULT now(), paid_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.gift_vouchers ADD COLUMN purchase_order_id uuid UNIQUE REFERENCES public.gift_voucher_orders(id) ON DELETE SET NULL;
REVOKE INSERT, UPDATE, DELETE ON public.gift_vouchers FROM PUBLIC,authenticated,anon;
GRANT SELECT ON public.gift_vouchers TO authenticated;
GRANT ALL ON public.gift_vouchers TO service_role;
CREATE INDEX gift_voucher_orders_owner ON public.gift_voucher_orders(beautician_id,created_at DESC);
CREATE INDEX gift_voucher_orders_reconcile ON public.gift_voucher_orders(checked_at) WHERE status IN ('pending','refund_pending');
CREATE INDEX gift_voucher_orders_fee_reconcile ON public.gift_voucher_orders(checked_at) WHERE refund_fee_status='pending';

CREATE TABLE public.gift_voucher_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 order_id uuid NOT NULL REFERENCES public.gift_voucher_orders(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('buyer','recipient')),
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','needs_review','skipped')),
 generation integer NOT NULL DEFAULT 0, payload jsonb, provider_id text,
 first_attempt_at timestamptz, sent_at timestamptz, next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid, lease_until timestamptz, last_error text,
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(order_id,kind)
);
CREATE INDEX gift_voucher_deliveries_due ON public.gift_voucher_deliveries(next_attempt_at) WHERE status IN ('pending','sending');
ALTER TABLE public.gift_voucher_shops ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_voucher_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_voucher_deliveries ENABLE ROW LEVEL SECURITY;
-- The API exposes a limited catalogue/status response. Bearer tokens, email
-- payloads and provider metadata stay off the browser's direct Data API.
REVOKE ALL ON public.gift_voucher_shops, public.gift_voucher_orders, public.gift_voucher_deliveries FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.gift_voucher_shops, public.gift_voucher_orders, public.gift_voucher_deliveries TO service_role;

CREATE FUNCTION public.guard_gift_voucher_order_creation() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 PERFORM id FROM public.beauticians WHERE id=NEW.beautician_id FOR KEY SHARE;
 IF EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=NEW.beautician_id) THEN RAISE EXCEPTION 'gift_voucher_account_closing'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER guard_gift_voucher_order_creation BEFORE INSERT ON public.gift_voucher_orders FOR EACH ROW EXECUTE FUNCTION public.guard_gift_voucher_order_creation();

CREATE FUNCTION public.guard_gift_voucher_business_deletion() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.gift_voucher_orders WHERE beautician_id=OLD.id AND (status IN ('pending','refund_pending') OR refund_fee_status IN ('pending','needs_review'))) THEN RAISE EXCEPTION 'gift_voucher_recovery_pending'; END IF;
 IF EXISTS(SELECT 1 FROM public.gift_vouchers WHERE beautician_id=OLD.id AND purchase_order_id IS NOT NULL AND status='active' AND remaining_cents>0 AND (expires_at IS NULL OR expires_at>now())) THEN RAISE EXCEPTION 'gift_voucher_credit_outstanding'; END IF;
 RETURN OLD;
END $$;
CREATE TRIGGER guard_gift_voucher_business_deletion BEFORE DELETE ON public.beauticians FOR EACH ROW EXECUTE FUNCTION public.guard_gift_voucher_business_deletion();
REVOKE ALL ON FUNCTION public.guard_gift_voucher_order_creation(), public.guard_gift_voucher_business_deletion() FROM PUBLIC,anon,authenticated;

CREATE FUNCTION public.attach_gift_voucher_checkout(p_id uuid,p_session text,p_url text)
RETURNS SETOF public.gift_voucher_orders LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.gift_voucher_orders%ROWTYPE;
BEGIN
 SELECT * INTO o FROM public.gift_voucher_orders WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR p_session IS NULL OR p_session NOT LIKE 'cs_%' OR (o.checkout_session_id IS NOT NULL AND o.checkout_session_id<>p_session) THEN RAISE EXCEPTION 'Voucher checkout mismatch'; END IF;
 UPDATE public.gift_voucher_orders SET checkout_session_id=p_session,checkout_url=coalesce(p_url,checkout_url),checkout_payload=NULL,updated_at=now() WHERE id=p_id RETURNING * INTO o;
 RETURN NEXT o;
END $$;

CREATE FUNCTION public.settle_gift_voucher_order(p_id uuid,p_owner uuid,p_session text,p_intent text,p_charge text,p_amount integer,p_refunded integer,p_paid_at timestamptz)
RETURNS SETOF public.gift_voucher_orders LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.gift_voucher_orders%ROWTYPE; v public.gift_vouchers%ROWTYPE; delta integer; code text; tax_start integer; paid_date date;
BEGIN
 SELECT * INTO o FROM public.gift_voucher_orders WHERE id=p_id AND beautician_id=p_owner FOR UPDATE;
 IF NOT FOUND OR o.checkout_session_id IS DISTINCT FROM p_session OR o.amount_cents IS DISTINCT FROM p_amount
  OR p_intent IS NULL OR p_intent NOT LIKE 'pi_%' OR p_charge IS NULL OR p_charge NOT LIKE 'ch_%'
  OR (o.stripe_payment_intent_id IS NOT NULL AND o.stripe_payment_intent_id<>p_intent)
  OR p_refunded IS NULL OR p_refunded<0 OR p_refunded>p_amount OR p_paid_at IS NULL THEN RAISE EXCEPTION 'Voucher payment mismatch'; END IF;
 IF o.voucher_id IS NULL THEN
  code:='GIFT-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,20));
  INSERT INTO public.gift_vouchers(beautician_id,code,type,treatment_id,treatment_name,amount_cents,remaining_cents,purchaser_name,purchaser_email,recipient_name,recipient_email,message,status,purchased_at,expires_at,purchase_order_id)
  VALUES(o.beautician_id,code,o.type,o.treatment_id,o.treatment_name,o.amount_cents,o.amount_cents,o.purchaser_name,o.purchaser_email,o.recipient_name,o.recipient_email,o.message,'active',p_paid_at,p_paid_at+make_interval(months=>o.expires_months),o.id) RETURNING * INTO v;
  -- The existing receipt-key trigger also protects the wider payments ledger.
  paid_date:=(p_paid_at AT TIME ZONE 'Europe/London')::date;
  tax_start:=extract(year FROM paid_date)::integer;
  IF paid_date<make_date(tax_start,4,6) THEN tax_start:=tax_start-1; END IF;
  INSERT INTO public.transactions(beautician_id,amount_cents,type,status,stripe_payment_intent_id,stripe_charge_id,payment_method,description,created_at,tax_year)
  VALUES(o.beautician_id,o.amount_cents,'payment','completed',p_intent,p_charge,'card_online','Gift voucher '||code,p_paid_at,tax_start::text||'-'||lpad(((tax_start+1)%100)::text,2,'0'));
  UPDATE public.gift_voucher_orders SET voucher_id=v.id,stripe_payment_intent_id=p_intent,stripe_charge_id=p_charge,paid_at=p_paid_at,status='paid',checkout_payload=NULL,checkout_url=NULL WHERE id=o.id RETURNING * INTO o;
  INSERT INTO public.gift_voucher_deliveries(order_id,kind) VALUES(o.id,'recipient');
  IF lower(o.recipient_email)<>lower(o.purchaser_email) THEN INSERT INTO public.gift_voucher_deliveries(order_id,kind) VALUES(o.id,'buyer'); END IF;
 ELSE
  SELECT * INTO v FROM public.gift_vouchers WHERE id=o.voucher_id AND beautician_id=o.beautician_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Voucher missing'; END IF;
 END IF;
 delta:=greatest(0,p_refunded-o.refunded_cents);
 IF delta>0 THEN
  UPDATE public.gift_vouchers SET remaining_cents=greatest(0,remaining_cents-delta),
   status=CASE WHEN remaining_cents<=delta OR p_refunded=o.amount_cents THEN 'cancelled' ELSE status END WHERE id=v.id;
  -- A running-total refund can represent several provider refunds. Record the
  -- confirmed difference on reconciliation day, never at the original sale date.
  paid_date:=(now() AT TIME ZONE 'Europe/London')::date;
  tax_start:=extract(year FROM paid_date)::integer;
  IF paid_date<make_date(tax_start,4,6) THEN tax_start:=tax_start-1; END IF;
  INSERT INTO public.transactions(beautician_id,amount_cents,type,status,stripe_payment_intent_id,stripe_charge_id,payment_method,description,created_at,tax_year)
  VALUES(o.beautician_id,-delta,'refund','completed',p_intent,p_charge,'card_online','Gift voucher refund '||v.code,now(),tax_start::text||'-'||lpad(((tax_start+1)%100)::text,2,'0'));
 END IF;
 UPDATE public.gift_voucher_orders SET refunded_cents=greatest(refunded_cents,p_refunded),
  status=CASE WHEN greatest(refunded_cents,p_refunded)=amount_cents THEN 'refunded'
   WHEN status='refund_pending' THEN status WHEN greatest(refunded_cents,p_refunded)>0 THEN 'partially_refunded' ELSE 'paid' END,
  attention_reason=CASE WHEN greatest(refunded_cents,p_refunded)=amount_cents THEN NULL WHEN status='refund_pending' THEN attention_reason ELSE NULL END,
  checked_at=now(),updated_at=now() WHERE id=o.id RETURNING * INTO o;
 IF o.status='refunded' THEN UPDATE public.gift_voucher_deliveries SET status='skipped',lease_token=NULL,lease_until=NULL WHERE order_id=o.id AND status IN ('pending','sending','needs_review'); END IF;
 RETURN NEXT o;
END $$;

CREATE FUNCTION public.begin_gift_voucher_delivery(p_id uuid,p_lease uuid,p_payload jsonb)
RETURNS SETOF public.gift_voucher_deliveries LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE d public.gift_voucher_deliveries%ROWTYPE;
BEGIN
 SELECT * INTO d FROM public.gift_voucher_deliveries WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR d.status<>'sending' OR d.lease_token IS DISTINCT FROM p_lease OR d.lease_until IS NULL OR d.lease_until<=now() THEN RAISE EXCEPTION 'Voucher delivery lease expired'; END IF;
 IF d.first_attempt_at IS NOT NULL AND d.first_attempt_at<=now()-interval '23 hours' THEN
  UPDATE public.gift_voucher_deliveries SET status='needs_review',lease_token=NULL,lease_until=NULL,last_error='Delivery outcome needs checking before another copy is sent' WHERE id=d.id; RETURN;
 END IF;
 IF EXISTS(SELECT 1 FROM public.gift_voucher_orders o JOIN public.account_deletions a ON a.beautician_id=o.beautician_id WHERE o.id=d.order_id)
 OR NOT EXISTS(SELECT 1 FROM public.gift_voucher_orders o JOIN public.gift_vouchers v ON v.id=o.voucher_id WHERE o.id=d.order_id AND o.status IN ('paid','partially_refunded') AND v.status='active' AND v.remaining_cents>0 AND v.expires_at>now()) THEN
  UPDATE public.gift_voucher_deliveries SET status='skipped',lease_token=NULL,lease_until=NULL WHERE id=d.id; RETURN;
 END IF;
 IF p_payload IS NULL OR jsonb_typeof(p_payload->'mail') IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'Voucher email content required'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gift_voucher_orders o JOIN public.gift_vouchers v ON v.id=o.voucher_id WHERE o.id=d.order_id AND v.remaining_cents=(coalesce(d.payload,p_payload)->>'balance_cents')::integer) THEN
  IF d.first_attempt_at IS NULL THEN RAISE EXCEPTION 'Voucher changed before email'; END IF;
  UPDATE public.gift_voucher_deliveries SET status='needs_review',lease_token=NULL,lease_until=NULL,last_error='Voucher balance changed after an uncertain email delivery' WHERE id=d.id; RETURN;
 END IF;
 UPDATE public.gift_voucher_deliveries SET payload=coalesce(payload,p_payload),first_attempt_at=coalesce(first_attempt_at,now()),lease_until=now()+interval '2 minutes' WHERE id=d.id RETURNING * INTO d;
 RETURN NEXT d;
END $$;

CREATE FUNCTION public.prepare_gift_voucher_refund(p_id uuid,p_owner uuid)
RETURNS SETOF public.gift_voucher_orders LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE o public.gift_voucher_orders%ROWTYPE; v public.gift_vouchers%ROWTYPE;
BEGIN
 SELECT * INTO o FROM public.gift_voucher_orders WHERE id=p_id AND beautician_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Voucher purchase not found'; END IF;
 IF o.status IN ('refund_pending','refunded') THEN RETURN NEXT o; RETURN; END IF;
 SELECT * INTO v FROM public.gift_vouchers WHERE id=o.voucher_id AND beautician_id=p_owner FOR UPDATE;
 IF NOT FOUND OR o.status<>'paid' OR o.refunded_cents<>0 OR v.remaining_cents<>o.amount_cents OR v.status NOT IN ('active','expired') THEN RAISE EXCEPTION 'Only a completely unused voucher can be refunded here'; END IF;
 -- Redeem locks the same voucher row, so a refund and spending cannot win together.
 UPDATE public.gift_vouchers SET status='cancelled' WHERE id=v.id;
 UPDATE public.gift_voucher_orders SET status='refund_pending',refund_requested_at=now(),attention_reason=NULL,updated_at=now() WHERE id=o.id RETURNING * INTO o;
 RETURN NEXT o;
END $$;

CREATE FUNCTION public.claim_gift_voucher_delivery(p_id uuid,p_lease uuid)
RETURNS SETOF public.gift_voucher_deliveries LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE d public.gift_voucher_deliveries%ROWTYPE;
BEGIN
 SELECT * INTO d FROM public.gift_voucher_deliveries WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR d.status NOT IN ('pending','sending') OR d.next_attempt_at>now() OR d.lease_until>now() THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.gift_voucher_orders o JOIN public.account_deletions a ON a.beautician_id=o.beautician_id WHERE o.id=d.order_id) THEN
  UPDATE public.gift_voucher_deliveries SET status='skipped',lease_token=NULL,lease_until=NULL WHERE id=d.id; RETURN;
 END IF;
 IF d.first_attempt_at<now()-interval '23 hours' THEN
  UPDATE public.gift_voucher_deliveries SET status='needs_review',lease_token=NULL,lease_until=NULL,last_error='Delivery outcome needs checking before another copy is sent' WHERE id=d.id; RETURN;
 END IF;
 IF EXISTS(SELECT 1 FROM public.gift_voucher_orders WHERE id=d.order_id AND status='refund_pending') THEN
  UPDATE public.gift_voucher_deliveries SET status='pending',lease_token=NULL,lease_until=NULL,next_attempt_at=now()+interval '5 minutes' WHERE id=d.id; RETURN;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gift_voucher_orders o JOIN public.gift_vouchers v ON v.id=o.voucher_id
  WHERE o.id=d.order_id AND o.status IN ('paid','partially_refunded') AND v.status='active' AND v.remaining_cents>0 AND v.expires_at>now()) THEN
  UPDATE public.gift_voucher_deliveries SET status='skipped',lease_token=NULL,lease_until=NULL WHERE id=d.id; RETURN;
 END IF;
 UPDATE public.gift_voucher_deliveries SET status='sending',lease_token=p_lease,lease_until=now()+interval '2 minutes' WHERE id=d.id RETURNING * INTO d;
 RETURN NEXT d;
END $$;

CREATE FUNCTION public.retry_gift_voucher_delivery(p_order uuid,p_owner uuid,p_confirm boolean)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE d public.gift_voucher_deliveries%ROWTYPE;
BEGIN
 IF NOT EXISTS(SELECT 1 FROM public.gift_voucher_orders WHERE id=p_order AND beautician_id=p_owner AND status IN ('paid','partially_refunded')) THEN RAISE EXCEPTION 'Voucher delivery unavailable'; END IF;
 FOR d IN SELECT * FROM public.gift_voucher_deliveries WHERE order_id=p_order ORDER BY id FOR UPDATE LOOP
  IF d.lease_until>now() THEN RAISE EXCEPTION 'Delivery is in progress'; END IF;
  IF d.status IN ('sent','needs_review','skipped') OR d.first_attempt_at<now()-interval '23 hours' THEN
   IF NOT p_confirm THEN RAISE EXCEPTION 'Confirm sending another copy'; END IF;
   UPDATE public.gift_voucher_deliveries SET status='pending',generation=generation+1,payload=NULL,first_attempt_at=NULL,provider_id=NULL,sent_at=NULL,lease_token=NULL,lease_until=NULL,next_attempt_at=now(),last_error=NULL WHERE id=d.id;
  ELSE
   UPDATE public.gift_voucher_deliveries SET status='pending',next_attempt_at=now(),lease_token=NULL,lease_until=NULL WHERE id=d.id;
  END IF;
 END LOOP;
END $$;

REVOKE ALL ON FUNCTION public.attach_gift_voucher_checkout(uuid,text,text),public.settle_gift_voucher_order(uuid,uuid,text,text,text,integer,integer,timestamptz),public.prepare_gift_voucher_refund(uuid,uuid),public.claim_gift_voucher_delivery(uuid,uuid),public.begin_gift_voucher_delivery(uuid,uuid,jsonb),public.retry_gift_voucher_delivery(uuid,uuid,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.attach_gift_voucher_checkout(uuid,text,text),public.settle_gift_voucher_order(uuid,uuid,text,text,text,integer,integer,timestamptz),public.prepare_gift_voucher_refund(uuid,uuid),public.claim_gift_voucher_delivery(uuid,uuid),public.begin_gift_voucher_delivery(uuid,uuid,jsonb),public.retry_gift_voucher_delivery(uuid,uuid,boolean) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
