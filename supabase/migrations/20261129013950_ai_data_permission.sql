-- Explicit provider permission. No existing salon is opted in by migration.
CREATE TABLE IF NOT EXISTS public.ai_data_permissions (
  beautician_id uuid PRIMARY KEY REFERENCES public.beauticians(id) ON DELETE CASCADE,
  granted boolean NOT NULL,
  provider text NOT NULL CHECK (provider = 'Anthropic'),
  version text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL CHECK (source IN ('settings', 'onboarding', 'prompt')),
  auth_user_id uuid NOT NULL
);
CREATE TABLE IF NOT EXISTS public.ai_data_permission_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
  granted boolean NOT NULL,
  provider text NOT NULL,
  version text NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  source text NOT NULL,
  auth_user_id uuid NOT NULL
);
ALTER TABLE public.ai_data_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_data_permission_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ai_data_permissions, public.ai_data_permission_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ai_data_permissions, public.ai_data_permission_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.ai_data_permission_events_id_seq TO service_role;

CREATE OR REPLACE FUNCTION public.record_ai_data_permission(
  p_beautician_id uuid, p_auth_user_id uuid, p_granted boolean, p_version text, p_source text
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = public AS $$
DECLARE saved public.ai_data_permissions;
BEGIN
  IF p_granted IS NULL OR p_version IS NULL OR p_source IS NULL OR p_version <> 'anthropic-2026-11-29'
     OR p_source NOT IN ('settings', 'onboarding', 'prompt') THEN
    RAISE EXCEPTION 'Invalid AI permission decision';
  END IF;
  -- Serialize decisions for this salon and verify the authenticated owner.
  PERFORM 1 FROM public.beauticians WHERE id = p_beautician_id AND auth_id = p_auth_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AI permission owner mismatch'; END IF;
  INSERT INTO public.ai_data_permissions (beautician_id, granted, provider, version, source, auth_user_id)
  VALUES (p_beautician_id, p_granted, 'Anthropic', p_version, p_source, p_auth_user_id)
  ON CONFLICT (beautician_id) DO UPDATE SET granted = EXCLUDED.granted,
    provider = EXCLUDED.provider, version = EXCLUDED.version, source = EXCLUDED.source,
    auth_user_id = EXCLUDED.auth_user_id, decided_at = clock_timestamp()
  RETURNING * INTO saved;
  INSERT INTO public.ai_data_permission_events (beautician_id, granted, provider, version, source, auth_user_id, decided_at)
  VALUES (saved.beautician_id, saved.granted, saved.provider, saved.version, saved.source, saved.auth_user_id, saved.decided_at);
  RETURN to_jsonb(saved);
END; $$;
REVOKE ALL ON FUNCTION public.record_ai_data_permission(uuid, uuid, boolean, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_ai_data_permission(uuid, uuid, boolean, text, text) TO service_role;
