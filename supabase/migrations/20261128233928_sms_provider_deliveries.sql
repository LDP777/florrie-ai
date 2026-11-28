BEGIN;
CREATE TABLE IF NOT EXISTS public.sms_provider_deliveries (
  id uuid PRIMARY KEY,
  beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
  provider_message_id text UNIQUE,
  recipient_hash text NOT NULL CHECK (length(recipient_hash) = 64),
  message_type text NOT NULL,
  state text NOT NULL CHECK (state IN ('sending','accepted','delivered','failed','unknown')),
  projected boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS sms_provider_deliveries_poll ON public.sms_provider_deliveries(checked_at, id) WHERE state IN ('sending','accepted');
CREATE INDEX IF NOT EXISTS sms_provider_deliveries_owner ON public.sms_provider_deliveries(beautician_id);
CREATE INDEX IF NOT EXISTS sms_provider_deliveries_retention ON public.sms_provider_deliveries(created_at);
ALTER TABLE public.sms_provider_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sms_provider_deliveries FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.sms_provider_deliveries TO service_role;
COMMENT ON TABLE public.sms_provider_deliveries IS 'Backend-only SMS receipts, retained for 14 days. No message bodies or raw phone numbers.';
NOTIFY pgrst, 'reload schema';
COMMIT;
