BEGIN;
SET LOCAL lock_timeout='5s';

-- A separate, unguessable gift link never exposes the buyer's order token.
-- Existing owner-only SELECT policies apply; no public Data API access is added.
ALTER TABLE public.gift_vouchers ADD COLUMN gift_token uuid NOT NULL DEFAULT gen_random_uuid() UNIQUE;
ALTER TABLE public.gift_voucher_deliveries ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE public.gift_voucher_deliveries
 ADD COLUMN voucher_id uuid REFERENCES public.gift_vouchers(id) ON DELETE CASCADE,
 ADD COLUMN delivery_email text,
 ADD CONSTRAINT gift_voucher_delivery_target CHECK (
  (order_id IS NOT NULL AND voucher_id IS NULL AND delivery_email IS NULL) OR
  (order_id IS NULL AND voucher_id IS NOT NULL AND kind='recipient' AND delivery_email IS NOT NULL AND length(delivery_email) BETWEEN 3 AND 254)
 );
CREATE UNIQUE INDEX gift_voucher_manual_delivery ON public.gift_voucher_deliveries(voucher_id) WHERE voucher_id IS NOT NULL;
CREATE TABLE public.gift_voucher_delivery_requests (
 id uuid PRIMARY KEY,
 voucher_id uuid NOT NULL REFERENCES public.gift_vouchers(id) ON DELETE CASCADE,
 delivery_email text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.gift_voucher_delivery_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.gift_voucher_delivery_requests FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.gift_voucher_delivery_requests TO service_role;
CREATE INDEX gift_voucher_delivery_requests_voucher ON public.gift_voucher_delivery_requests(voucher_id);

CREATE FUNCTION public.queue_manual_gift_voucher(p_owner uuid,p_voucher uuid,p_email text,p_request uuid,p_confirm boolean)
RETURNS SETOF public.gift_voucher_deliveries LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v public.gift_vouchers%ROWTYPE; d public.gift_voucher_deliveries%ROWTYPE; r public.gift_voucher_delivery_requests%ROWTYPE;
BEGIN
 SELECT * INTO v FROM public.gift_vouchers WHERE id=p_voucher AND beautician_id=p_owner FOR UPDATE;
 IF NOT FOUND OR v.purchase_order_id IS NOT NULL OR v.status<>'active' OR v.remaining_cents<=0 OR v.expires_at<=now()
  OR EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=p_owner) THEN RAISE EXCEPTION 'Voucher delivery unavailable'; END IF;
 p_email:=lower(trim(p_email));
 IF p_request IS NULL OR p_email IS NULL OR length(p_email)>254 OR p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' THEN RAISE EXCEPTION 'Enter an email address'; END IF;
 SELECT * INTO r FROM public.gift_voucher_delivery_requests WHERE id=p_request;
 IF FOUND THEN
  IF r.voucher_id<>p_voucher OR r.delivery_email<>p_email THEN RAISE EXCEPTION 'Delivery request changed'; END IF;
  RETURN QUERY SELECT * FROM public.gift_voucher_deliveries WHERE voucher_id=p_voucher; RETURN;
 END IF;
 SELECT * INTO d FROM public.gift_voucher_deliveries WHERE voucher_id=p_voucher FOR UPDATE;
 IF FOUND THEN
  IF d.lease_until>now() THEN RAISE EXCEPTION 'Delivery is in progress'; END IF;
  IF d.status IN ('sent','needs_review','skipped') OR d.first_attempt_at<now()-interval '23 hours' THEN
   IF NOT p_confirm THEN RAISE EXCEPTION 'Confirm sending another copy'; END IF;
   UPDATE public.gift_voucher_deliveries SET status='pending',generation=generation+1,delivery_email=p_email,payload=NULL,first_attempt_at=NULL,provider_id=NULL,sent_at=NULL,lease_token=NULL,lease_until=NULL,next_attempt_at=now(),last_error=NULL WHERE id=d.id RETURNING * INTO d;
  ELSE
   IF d.delivery_email<>p_email THEN RAISE EXCEPTION 'The first email is still pending. Wait before changing the address'; END IF;
   UPDATE public.gift_voucher_deliveries SET next_attempt_at=now() WHERE id=d.id RETURNING * INTO d;
  END IF;
 ELSE
  INSERT INTO public.gift_voucher_deliveries(voucher_id,kind,delivery_email) VALUES(p_voucher,'recipient',p_email) RETURNING * INTO d;
 END IF;
 INSERT INTO public.gift_voucher_delivery_requests(id,voucher_id,delivery_email) VALUES(p_request,p_voucher,p_email);
 RETURN NEXT d;
END $$;

-- Keep the proven paid-order path unchanged. The wrappers add delivery for
-- vouchers the artist has already issued after arranging payment themselves.
ALTER FUNCTION public.claim_gift_voucher_delivery(uuid,uuid) RENAME TO claim_paid_gift_voucher_delivery;
CREATE FUNCTION public.claim_gift_voucher_delivery(p_id uuid,p_lease uuid)
RETURNS SETOF public.gift_voucher_deliveries LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE d public.gift_voucher_deliveries%ROWTYPE;
BEGIN
 SELECT * INTO d FROM public.gift_voucher_deliveries WHERE id=p_id FOR UPDATE;
 IF d.order_id IS NOT NULL THEN RETURN QUERY SELECT * FROM public.claim_paid_gift_voucher_delivery(p_id,p_lease); RETURN; END IF;
 IF NOT FOUND OR d.status NOT IN ('pending','sending') OR d.next_attempt_at>now() OR d.lease_until>now() THEN RETURN; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.gift_vouchers v WHERE v.id=d.voucher_id AND v.purchase_order_id IS NULL AND v.status='active' AND v.remaining_cents>0 AND (v.expires_at IS NULL OR v.expires_at>now()) AND NOT EXISTS(SELECT 1 FROM public.account_deletions a WHERE a.beautician_id=v.beautician_id)) THEN
  UPDATE public.gift_voucher_deliveries SET status='skipped',lease_token=NULL,lease_until=NULL WHERE id=d.id; RETURN;
 END IF;
 IF d.first_attempt_at<now()-interval '23 hours' THEN
  UPDATE public.gift_voucher_deliveries SET status='needs_review',lease_token=NULL,lease_until=NULL,last_error='Delivery outcome needs checking before another copy is sent' WHERE id=d.id; RETURN;
 END IF;
 UPDATE public.gift_voucher_deliveries SET status='sending',lease_token=p_lease,lease_until=now()+interval '2 minutes' WHERE id=d.id RETURNING * INTO d;
 RETURN NEXT d;
END $$;

ALTER FUNCTION public.begin_gift_voucher_delivery(uuid,uuid,jsonb) RENAME TO begin_paid_gift_voucher_delivery;
CREATE FUNCTION public.begin_gift_voucher_delivery(p_id uuid,p_lease uuid,p_payload jsonb)
RETURNS SETOF public.gift_voucher_deliveries LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE d public.gift_voucher_deliveries%ROWTYPE; v public.gift_vouchers%ROWTYPE;
BEGIN
 SELECT * INTO d FROM public.gift_voucher_deliveries WHERE id=p_id FOR UPDATE;
 IF d.order_id IS NOT NULL THEN RETURN QUERY SELECT * FROM public.begin_paid_gift_voucher_delivery(p_id,p_lease,p_payload); RETURN; END IF;
 IF NOT FOUND OR d.status<>'sending' OR d.lease_token IS DISTINCT FROM p_lease OR d.lease_until IS NULL OR d.lease_until<=now() THEN RAISE EXCEPTION 'Voucher delivery lease expired'; END IF;
 IF d.first_attempt_at IS NOT NULL AND d.first_attempt_at<=now()-interval '23 hours' THEN
  UPDATE public.gift_voucher_deliveries SET status='needs_review',lease_token=NULL,lease_until=NULL,last_error='Delivery outcome needs checking before another copy is sent' WHERE id=d.id; RETURN;
 END IF;
 SELECT * INTO v FROM public.gift_vouchers WHERE id=d.voucher_id;
 IF NOT FOUND OR v.purchase_order_id IS NOT NULL OR v.status<>'active' OR v.remaining_cents<=0 OR v.expires_at<=now()
  OR EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=v.beautician_id) THEN
  UPDATE public.gift_voucher_deliveries SET status='skipped',lease_token=NULL,lease_until=NULL WHERE id=d.id; RETURN;
 END IF;
 IF p_payload IS NULL OR jsonb_typeof(p_payload->'mail') IS DISTINCT FROM 'object'
  OR (p_payload->'mail'->>'to') IS DISTINCT FROM d.delivery_email THEN RAISE EXCEPTION 'Voucher email content required'; END IF;
 IF v.remaining_cents IS DISTINCT FROM (coalesce(d.payload,p_payload)->>'balance_cents')::integer THEN
  IF d.first_attempt_at IS NULL THEN RAISE EXCEPTION 'Voucher changed before email'; END IF;
  UPDATE public.gift_voucher_deliveries SET status='needs_review',lease_token=NULL,lease_until=NULL,last_error='Voucher balance changed after an uncertain email delivery' WHERE id=d.id; RETURN;
 END IF;
 UPDATE public.gift_voucher_deliveries SET payload=coalesce(payload,p_payload),first_attempt_at=coalesce(first_attempt_at,now()),lease_until=now()+interval '2 minutes' WHERE id=d.id RETURNING * INTO d;
 RETURN NEXT d;
END $$;
REVOKE ALL ON FUNCTION public.queue_manual_gift_voucher(uuid,uuid,text,uuid,boolean),public.claim_gift_voucher_delivery(uuid,uuid),public.begin_gift_voucher_delivery(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.queue_manual_gift_voucher(uuid,uuid,text,uuid,boolean),public.claim_gift_voucher_delivery(uuid,uuid),public.begin_gift_voucher_delivery(uuid,uuid,jsonb) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
