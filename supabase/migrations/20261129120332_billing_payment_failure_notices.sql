BEGIN;
SET LOCAL lock_timeout='3s';

ALTER TABLE public.billing_notices DROP CONSTRAINT billing_notices_kind_check;
ALTER TABLE public.billing_notices ADD CONSTRAINT billing_notices_kind_check
 CHECK(kind IN ('trial_charge','renewal_charge','cancellation','payment_failed'));
-- A separately invoiced usage charge can belong to a Stripe customer without
-- carrying a subscription reference. Its verified invoice ID lives in payload.
ALTER TABLE public.billing_notices ALTER COLUMN subscription_id DROP NOT NULL;
ALTER TABLE public.billing_notices ADD CONSTRAINT billing_notices_subscription_required
 CHECK(subscription_id IS NOT NULL OR kind='payment_failed');

NOTIFY pgrst,'reload schema';
COMMIT;
