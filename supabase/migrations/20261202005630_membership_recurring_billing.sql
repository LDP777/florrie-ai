BEGIN;

-- Existing plans and manual enrolments remain unchanged until an owner opts in.
ALTER TABLE public.client_memberships ADD COLUMN billing_enabled boolean NOT NULL DEFAULT false;

CREATE TABLE public.membership_billing_enrolments (
 id uuid PRIMARY KEY,
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 membership_id uuid NOT NULL REFERENCES public.client_memberships(id),
 purchaser_name text NOT NULL CHECK(length(purchaser_name) BETWEEN 1 AND 160),
 purchaser_email text NOT NULL CHECK(length(purchaser_email) BETWEEN 3 AND 254),
 management_token_hash text NOT NULL UNIQUE CHECK(management_token_hash ~ '^[a-f0-9]{64}$'),
 consent_at timestamptz NOT NULL,
 consent_version text NOT NULL DEFAULT 'membership-monthly-v1',
 plan_name text NOT NULL,
 plan_benefits jsonb NOT NULL DEFAULT '[]',
 business_name text NOT NULL,
 amount_cents integer NOT NULL CHECK(amount_cents BETWEEN 50 AND 1000000),
 currency text NOT NULL DEFAULT 'gbp' CHECK(currency='gbp'),
 billing_interval text NOT NULL DEFAULT 'month' CHECK(billing_interval='month'),
 stripe_account_id text NOT NULL,
 stripe_checkout_id text UNIQUE,
 stripe_subscription_id text UNIQUE,
 stripe_customer_id text,
 checkout_expires_at timestamptz NOT NULL,
 status text NOT NULL DEFAULT 'checkout_pending' CHECK(status IN ('checkout_pending','incomplete','active','past_due','unpaid','paused','cancelled','expired')),
 current_period_end timestamptz,
 paid_through timestamptz,
 cancel_at_period_end boolean NOT NULL DEFAULT false,
 cancelled_at timestamptz,
 provider_observed_at timestamptz,
 checked_at timestamptz,
 reconcile_pending boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX membership_billing_owner ON public.membership_billing_enrolments(beautician_id,created_at DESC);
-- Repeated taps and two browsers cannot create two live plans for one address.
CREATE UNIQUE INDEX membership_billing_one_open_per_email ON public.membership_billing_enrolments(membership_id,lower(purchaser_email))
 WHERE status NOT IN ('cancelled','expired');
ALTER TABLE public.membership_billing_enrolments ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.membership_billing_enrolments FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.membership_billing_enrolments TO service_role;

CREATE TABLE public.membership_billing_invoices (
 stripe_invoice_id text PRIMARY KEY,
 enrolment_id uuid NOT NULL REFERENCES public.membership_billing_enrolments(id) ON DELETE CASCADE,
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 stripe_subscription_id text NOT NULL,
 stripe_payment_intent_id text,
 amount_cents integer NOT NULL CHECK(amount_cents>=0),
 refunded_cents integer NOT NULL DEFAULT 0 CHECK(refunded_cents BETWEEN 0 AND amount_cents),
 currency text NOT NULL CHECK(currency='gbp'),
 paid_at timestamptz NOT NULL,
 period_end timestamptz,
 transaction_id uuid REFERENCES public.transactions(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.membership_billing_invoices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.membership_billing_invoices FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.membership_billing_invoices TO service_role;

CREATE FUNCTION public.membership_billing_check_owner() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='INSERT' THEN
  PERFORM 1 FROM public.beauticians WHERE id=NEW.beautician_id FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=NEW.beautician_id) THEN
   RAISE EXCEPTION 'Account deletion has been requested';
  END IF;
 END IF;
 IF NOT EXISTS(SELECT 1 FROM public.client_memberships WHERE id=NEW.membership_id AND beautician_id=NEW.beautician_id) THEN
  RAISE EXCEPTION 'Membership owner mismatch';
 END IF;
 IF TG_OP='UPDATE' AND (NEW.beautician_id IS DISTINCT FROM OLD.beautician_id OR NEW.membership_id IS DISTINCT FROM OLD.membership_id
   OR NEW.amount_cents IS DISTINCT FROM OLD.amount_cents OR NEW.stripe_account_id IS DISTINCT FROM OLD.stripe_account_id
   OR NEW.consent_at IS DISTINCT FROM OLD.consent_at OR NEW.consent_version IS DISTINCT FROM OLD.consent_version
   OR (OLD.stripe_customer_id IS NOT NULL AND NEW.stripe_customer_id IS DISTINCT FROM OLD.stripe_customer_id)
   OR (OLD.stripe_subscription_id IS NOT NULL AND NEW.stripe_subscription_id IS DISTINCT FROM OLD.stripe_subscription_id)
   OR (OLD.stripe_checkout_id IS NOT NULL AND NEW.stripe_checkout_id IS DISTINCT FROM OLD.stripe_checkout_id)) THEN
  RAISE EXCEPTION 'Membership agreement is immutable';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.membership_billing_check_owner() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER membership_billing_check_owner BEFORE INSERT OR UPDATE ON public.membership_billing_enrolments FOR EACH ROW EXECUTE FUNCTION public.membership_billing_check_owner();

CREATE FUNCTION public.sync_membership_billing_state(p_id uuid,p_snapshot jsonb,p_observed_at timestamptz)
RETURNS SETOF public.membership_billing_enrolments LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE e public.membership_billing_enrolments%ROWTYPE; sub_id text:=p_snapshot->>'subscription_id'; customer_id text:=p_snapshot->>'customer_id';
BEGIN
 SELECT * INTO e FROM public.membership_billing_enrolments WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR sub_id IS NULL OR customer_id IS NULL OR p_observed_at IS NULL
  OR (e.stripe_subscription_id IS NOT NULL AND e.stripe_subscription_id<>sub_id)
  OR (e.stripe_customer_id IS NOT NULL AND e.stripe_customer_id<>customer_id)
  OR p_snapshot->>'stripe_account_id' IS DISTINCT FROM e.stripe_account_id
  OR p_snapshot->>'beautician_id' IS DISTINCT FROM e.beautician_id::text THEN RAISE EXCEPTION 'Membership connection mismatch'; END IF;
 IF p_snapshot->>'status' NOT IN ('incomplete','active','past_due','unpaid','paused','cancelled','expired') THEN RAISE EXCEPTION 'Unknown membership state'; END IF;
 -- A cancelled subscription cannot become active through a delayed request.
 IF (e.status='cancelled' AND p_snapshot->>'status'<>'cancelled') OR e.provider_observed_at>p_observed_at THEN RETURN NEXT e; RETURN; END IF;
 UPDATE public.membership_billing_enrolments SET stripe_subscription_id=sub_id,stripe_customer_id=customer_id,
  status=p_snapshot->>'status',current_period_end=(p_snapshot->>'current_period_end')::timestamptz,
  cancel_at_period_end=coalesce((p_snapshot->>'cancel_at_period_end')::boolean,false),
  cancelled_at=(p_snapshot->>'cancelled_at')::timestamptz,provider_observed_at=p_observed_at,reconcile_pending=true,updated_at=now()
 WHERE id=e.id RETURNING * INTO e;
 RETURN NEXT e;
END $$;
REVOKE ALL ON FUNCTION public.sync_membership_billing_state(uuid,jsonb,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.sync_membership_billing_state(uuid,jsonb,timestamptz) TO service_role;

-- The invoice key and the money row commit together. Aliased events, retries,
-- zero-value invoices and concurrent webhooks never create a second receipt.
CREATE FUNCTION public.record_membership_billing_invoice(p_id uuid,p_invoice jsonb)
RETURNS SETOF public.membership_billing_invoices LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE e public.membership_billing_enrolments%ROWTYPE; old_receipt public.membership_billing_invoices%ROWTYPE;
 invoice_id text:=p_invoice->>'id'; sub_id text:=p_invoice->>'subscription_id'; pi_id text:=p_invoice->>'payment_intent_id';
 amount integer:=(p_invoice->>'amount_cents')::integer; paid_at timestamptz:=(p_invoice->>'paid_at')::timestamptz;
 period_end timestamptz:=(p_invoice->>'period_end')::timestamptz; tx_id uuid; year_start integer;
BEGIN
 SELECT * INTO e FROM public.membership_billing_enrolments WHERE id=p_id FOR UPDATE;
 IF NOT FOUND OR e.stripe_subscription_id IS DISTINCT FROM sub_id OR invoice_id IS NULL OR amount IS NULL OR amount<0
  OR paid_at IS NULL OR p_invoice->>'currency' IS DISTINCT FROM e.currency THEN RAISE EXCEPTION 'Membership receipt mismatch'; END IF;
 SELECT * INTO old_receipt FROM public.membership_billing_invoices WHERE stripe_invoice_id=invoice_id;
 IF FOUND THEN
  IF old_receipt.enrolment_id<>e.id OR old_receipt.beautician_id<>e.beautician_id OR old_receipt.amount_cents<>amount
   OR old_receipt.stripe_subscription_id<>sub_id OR old_receipt.currency<>e.currency
   OR (pi_id IS NOT NULL AND old_receipt.stripe_payment_intent_id IS NOT NULL AND old_receipt.stripe_payment_intent_id<>pi_id)
  THEN RAISE EXCEPTION 'Membership receipt changed'; END IF;
  RETURN NEXT old_receipt; RETURN;
 END IF;
 IF amount>0 THEN
  year_start:=extract(year FROM paid_at AT TIME ZONE 'Europe/London')::integer;
  IF (paid_at AT TIME ZONE 'Europe/London')::date<make_date(year_start,4,6) THEN year_start:=year_start-1; END IF;
  INSERT INTO public.transactions(beautician_id,amount_cents,type,status,stripe_payment_intent_id,payment_method,description,tax_year,created_at)
   VALUES(e.beautician_id,amount,'payment','completed',pi_id,'card_online','Membership: '||e.plan_name,
    year_start::text||'-'||right((year_start+1)::text,2),paid_at) RETURNING id INTO tx_id;
 END IF;
 INSERT INTO public.membership_billing_invoices(stripe_invoice_id,enrolment_id,beautician_id,stripe_subscription_id,stripe_payment_intent_id,amount_cents,currency,paid_at,period_end,transaction_id)
 VALUES(invoice_id,e.id,e.beautician_id,sub_id,pi_id,amount,e.currency,paid_at,period_end,tx_id) RETURNING * INTO old_receipt;
 UPDATE public.membership_billing_enrolments SET paid_through=greatest(paid_through,period_end),updated_at=now() WHERE id=e.id;
 RETURN NEXT old_receipt;
END $$;
REVOKE ALL ON FUNCTION public.record_membership_billing_invoice(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_membership_billing_invoice(uuid,jsonb) TO service_role;

CREATE FUNCTION public.record_membership_billing_refund(p_id uuid,p_invoice_id text,p_payment_intent_id text,p_charge_id text,p_total_cents integer,p_refunded_at timestamptz)
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE e public.membership_billing_enrolments%ROWTYPE; receipt public.membership_billing_invoices%ROWTYPE; delta integer; year_start integer;
BEGIN
 SELECT * INTO e FROM public.membership_billing_enrolments WHERE id=p_id FOR UPDATE;
 SELECT * INTO receipt FROM public.membership_billing_invoices WHERE stripe_invoice_id=p_invoice_id FOR UPDATE;
 IF e.id IS NULL OR receipt.enrolment_id IS DISTINCT FROM e.id OR receipt.beautician_id IS DISTINCT FROM e.beautician_id
  OR p_payment_intent_id IS NULL OR receipt.stripe_payment_intent_id IS DISTINCT FROM p_payment_intent_id OR p_charge_id IS NULL
  OR p_total_cents IS NULL OR p_total_cents<0 OR p_total_cents>receipt.amount_cents OR p_refunded_at IS NULL THEN RAISE EXCEPTION 'Membership refund mismatch'; END IF;
 delta:=greatest(0,p_total_cents-receipt.refunded_cents);
 IF delta=0 THEN RETURN 0; END IF;
 year_start:=extract(year FROM p_refunded_at AT TIME ZONE 'Europe/London')::integer;
 IF (p_refunded_at AT TIME ZONE 'Europe/London')::date<make_date(year_start,4,6) THEN year_start:=year_start-1; END IF;
 INSERT INTO public.transactions(beautician_id,amount_cents,type,status,stripe_payment_intent_id,stripe_charge_id,payment_method,description,tax_year,created_at)
 VALUES(e.beautician_id,-delta,'refund','completed',p_payment_intent_id,p_charge_id,'card_online',
  '[membership-refund:'||p_charge_id||'] Membership refund: '||e.plan_name,year_start::text||'-'||right((year_start+1)::text,2),p_refunded_at);
 UPDATE public.membership_billing_invoices SET refunded_cents=p_total_cents WHERE stripe_invoice_id=p_invoice_id;
 IF p_total_cents=receipt.amount_cents AND receipt.period_end>=e.paid_through THEN
  UPDATE public.membership_billing_enrolments SET paid_through=NULL WHERE id=e.id;
 END IF;
 RETURN delta;
END $$;
REVOKE ALL ON FUNCTION public.record_membership_billing_refund(uuid,text,text,text,integer,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.record_membership_billing_refund(uuid,text,text,text,integer,timestamptz) TO service_role;

-- Deleting the salon must not orphan subscriptions that can still charge.
CREATE FUNCTION public.membership_billing_deletion_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF EXISTS(SELECT 1 FROM public.membership_billing_enrolments WHERE beautician_id=OLD.id AND status NOT IN ('cancelled','expired')) THEN
  RAISE EXCEPTION 'Cancel customer memberships and close pending checkouts before deleting this account';
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.membership_billing_deletion_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER membership_billing_deletion_guard BEFORE DELETE ON public.beauticians FOR EACH ROW EXECUTE FUNCTION public.membership_billing_deletion_guard();
CREATE FUNCTION public.membership_billing_connect_guard() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NEW.stripe_account_id IS DISTINCT FROM OLD.stripe_account_id AND EXISTS(
  SELECT 1 FROM public.membership_billing_enrolments WHERE beautician_id=OLD.id AND status NOT IN ('cancelled','expired')) THEN
  RAISE EXCEPTION 'Cancel customer memberships before changing the Stripe payment account';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.membership_billing_connect_guard() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER membership_billing_connect_guard BEFORE UPDATE OF stripe_account_id ON public.beauticians FOR EACH ROW EXECUTE FUNCTION public.membership_billing_connect_guard();
NOTIFY pgrst,'reload schema';
COMMIT;
