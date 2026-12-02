BEGIN;
SET LOCAL lock_timeout='5s';

-- Grants are explicit Auth identities. No email or editable metadata creates one.
CREATE TABLE public.founder_operators (
 auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.founder_account_labels (
 auth_user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('internal','customer')),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE public.founder_access_events (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 actor_auth_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
 session_id uuid NOT NULL,
 action text NOT NULL CHECK(action IN ('read','export')),
 endpoint text NOT NULL,
 subject_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK((action='read' AND endpoint IN ('access','dashboard','accounts','account'))
   OR (action='export' AND endpoint='accounts_export')),
 CHECK((endpoint='account')=(subject_id IS NOT NULL))
);
CREATE INDEX founder_access_events_actor ON public.founder_access_events(actor_auth_user_id,created_at DESC);
CREATE INDEX founder_access_events_created ON public.founder_access_events(created_at DESC);
ALTER TABLE public.founder_operators ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.founder_account_labels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.founder_access_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.founder_operators,public.founder_account_labels,public.founder_access_events FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.founder_operators,public.founder_account_labels TO service_role;
REVOKE ALL ON public.founder_access_events FROM service_role;
GRANT SELECT,INSERT,DELETE ON public.founder_access_events TO service_role;

-- SECURITY INVOKER needs only these Auth columns, never credentials or metadata.
GRANT USAGE ON SCHEMA auth TO service_role;
GRANT SELECT(id,user_id,not_after) ON auth.sessions TO service_role;
GRANT SELECT(id,banned_until,deleted_at) ON auth.users TO service_role;

CREATE FUNCTION public.authorize_founder_access(p_auth_user_id uuid,p_session_id uuid,p_action text,p_endpoint text,p_subject_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE event_id uuid;
BEGIN
 IF p_action IS NULL OR p_endpoint IS NULL
  OR NOT ((p_action='read' AND p_endpoint IN ('access','dashboard','accounts','account')) OR (p_action='export' AND p_endpoint='accounts_export'))
  OR ((p_endpoint='account') IS DISTINCT FROM (p_subject_id IS NOT NULL)) THEN
  RAISE EXCEPTION 'Invalid founder audit context' USING ERRCODE='22023';
 END IF;
 -- One statement makes the current grant/session check and audit inseparable.
 -- Account labels, salon approval, trials and onboarding never grant access.
 INSERT INTO public.founder_access_events(actor_auth_user_id,session_id,action,endpoint,subject_id)
 SELECT u.id,s.id,p_action,p_endpoint,p_subject_id
 FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id
 JOIN public.founder_operators o ON o.auth_user_id=u.id AND o.enabled=true
 WHERE u.id=p_auth_user_id AND s.id=p_session_id
  AND u.deleted_at IS NULL AND (u.banned_until IS NULL OR u.banned_until<=now())
  AND (s.not_after IS NULL OR s.not_after>now())
 RETURNING id INTO event_id;
 IF event_id IS NOT NULL THEN RETURN jsonb_build_object('status','authorized','audit_id',event_id); END IF;
 IF NOT EXISTS(SELECT 1 FROM auth.users u JOIN auth.sessions s ON s.user_id=u.id
  WHERE u.id=p_auth_user_id AND s.id=p_session_id AND u.deleted_at IS NULL
   AND (u.banned_until IS NULL OR u.banned_until<=now()) AND (s.not_after IS NULL OR s.not_after>now())) THEN
  RETURN jsonb_build_object('status','invalid_session');
 END IF;
 RETURN jsonb_build_object('status','forbidden');
END $$;
REVOKE ALL ON FUNCTION public.authorize_founder_access(uuid,uuid,text,text,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_founder_access(uuid,uuid,text,text,uuid) TO service_role;
CREATE FUNCTION public.purge_founder_access_events()
RETURNS integer LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE removed integer;
BEGIN
 DELETE FROM public.founder_access_events WHERE created_at<now()-interval '90 days';
 GET DIAGNOSTICS removed=ROW_COUNT;
 RETURN removed;
END $$;
REVOKE ALL ON FUNCTION public.purge_founder_access_events() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.purge_founder_access_events() TO service_role;
COMMENT ON TABLE public.founder_operators IS 'Explicit private founder grants; no grants are seeded by this migration.';
COMMENT ON TABLE public.founder_account_labels IS 'Explicit analytics classification only; never an access-control grant.';
COMMENT ON TABLE public.founder_access_events IS 'Minimal founder access audit retained for 90 days by privacy retention and erased on actor deletion; no URL query, body, email, IP, user agent or client details.';
NOTIFY pgrst,'reload schema';
COMMIT;
