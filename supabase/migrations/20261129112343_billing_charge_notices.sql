BEGIN;
SET LOCAL lock_timeout='3s';

CREATE TABLE public.billing_notices (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 subscription_id text NOT NULL,
 notice_key text NOT NULL UNIQUE CHECK(length(notice_key)=64),
 kind text NOT NULL CHECK(kind IN ('trial_charge','renewal_charge','cancellation')),
 effective_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 -- Frozen delivery data keeps a provider-idempotent retry byte-for-byte stable.
 payload jsonb NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','skipped','needs_review')),
 first_attempt_at timestamptz,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts>=0),
 lease_token uuid,
 lease_until timestamptz,
 provider_id text,
 sent_at timestamptz,
 last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX billing_notices_due ON public.billing_notices(next_attempt_at) WHERE status IN ('pending','sending');
CREATE INDEX billing_notices_owner ON public.billing_notices(beautician_id);
ALTER TABLE public.billing_notices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.billing_notices FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.billing_notices TO service_role;

CREATE FUNCTION public.claim_billing_notice(p_id uuid,p_lease uuid) RETURNS SETOF public.billing_notices
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 -- Resend keeps its dedupe keys for 24 hours. An unknown outcome older than
 -- 23 hours needs review, never a fresh send that might duplicate the first.
 UPDATE public.billing_notices SET status='needs_review',lease_token=NULL,lease_until=NULL,
  last_error='Delivery outcome needs review',updated_at=now()
 WHERE id=p_id AND status IN ('pending','sending') AND first_attempt_at<now()-interval '23 hours'
  AND (lease_until IS NULL OR lease_until<now());
 UPDATE public.billing_notices SET status='skipped',lease_token=NULL,lease_until=NULL,
  last_error='Notice is no longer current',updated_at=now()
 WHERE id=p_id AND status IN ('pending','sending') AND expires_at<=now()
  AND (lease_until IS NULL OR lease_until<now());
 RETURN QUERY UPDATE public.billing_notices SET status='sending',lease_token=p_lease,
  lease_until=now()+interval '5 minutes',
  attempts=attempts+1,updated_at=now()
 WHERE id=p_id AND status IN ('pending','sending') AND next_attempt_at<=now() AND expires_at>now()
  AND (lease_until IS NULL OR lease_until<now()) RETURNING *;
END $$;
REVOKE ALL ON FUNCTION public.claim_billing_notice(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_billing_notice(uuid,uuid) TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
