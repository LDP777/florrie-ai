BEGIN;

-- No FK to Auth or the salon: a provider outage must survive their deletion.
-- Only the backend can read the encrypted token or reserve an exchange.
CREATE TABLE public.apple_consent_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_id uuid NOT NULL,
  session_id uuid NOT NULL,
  client_id text NOT NULL DEFAULT 'ai.florrie.app' CHECK (client_id='ai.florrie.app'),
  code_hash text NOT NULL UNIQUE CHECK (code_hash ~ '^[a-f0-9]{64}$'),
  subject_hash text NOT NULL CHECK (subject_hash ~ '^[a-f0-9]{64}$'),
  state text NOT NULL DEFAULT 'exchanging' CHECK (state IN ('exchanging','ready','failed','needs_review','revoked')),
  token_encrypted text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((state='ready') = (token_encrypted IS NOT NULL))
);
CREATE INDEX apple_consent_tokens_owner ON public.apple_consent_tokens(auth_id,state,created_at);
ALTER TABLE public.apple_consent_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.apple_consent_tokens FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.apple_consent_tokens TO service_role;
COMMENT ON TABLE public.apple_consent_tokens IS 'Encrypted Apple revocation recovery; retained through Auth removal, erased with completed account deletion.';

-- Both lookups use Auth-managed identity/session rows. raw_user_meta_data and
-- any subject supplied by the HTTP client have no authority here.
CREATE FUNCTION public.apple_consent_context(p_auth_id uuid,p_session_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,auth AS $$
DECLARE apple_subject text;
BEGIN
  IF NOT EXISTS(SELECT 1 FROM public.beauticians WHERE auth_id=p_auth_id AND owner_access_approved=true)
    OR EXISTS(SELECT 1 FROM public.account_deletions WHERE auth_id=p_auth_id)
    OR NOT EXISTS(SELECT 1 FROM auth.sessions s JOIN auth.users u ON u.id=s.user_id
      WHERE s.id=p_session_id AND s.user_id=p_auth_id
        AND (s.not_after IS NULL OR s.not_after>now())
        AND (u.banned_until IS NULL OR u.banned_until<=now())
        AND u.deleted_at IS NULL) THEN RETURN NULL; END IF;
  SELECT provider_id INTO apple_subject FROM auth.identities WHERE user_id=p_auth_id AND provider='apple';
  IF apple_subject IS NULL OR length(apple_subject) NOT BETWEEN 1 AND 256 THEN RETURN NULL; END IF;
  RETURN jsonb_build_object('subject',apple_subject);
END $$;
REVOKE ALL ON FUNCTION public.apple_consent_context(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apple_consent_context(uuid,uuid) TO service_role;

CREATE FUNCTION public.begin_apple_consent_exchange(p_auth_id uuid,p_session_id uuid,p_code_hash text,p_verified_subject text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,auth AS $$
DECLARE context jsonb; exchange_id uuid;
BEGIN
  -- freeze_deleting_account takes this same row lock. Once it has frozen the
  -- account, no late native callback can reserve a new provider operation.
  PERFORM 1 FROM public.beauticians WHERE auth_id=p_auth_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Apple session unavailable' USING ERRCODE='23514'; END IF;
  context := public.apple_consent_context(p_auth_id,p_session_id);
  IF context IS NULL OR context->>'subject' IS DISTINCT FROM p_verified_subject THEN
    RAISE EXCEPTION 'Apple session unavailable' USING ERRCODE='23514';
  END IF;
  INSERT INTO public.apple_consent_tokens(auth_id,session_id,code_hash,subject_hash)
    VALUES(p_auth_id,p_session_id,p_code_hash,encode(sha256(convert_to(context->>'subject','UTF8')),'hex'))
    RETURNING id INTO exchange_id;
  RETURN jsonb_build_object('id',exchange_id);
END $$;
REVOKE ALL ON FUNCTION public.begin_apple_consent_exchange(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_apple_consent_exchange(uuid,uuid,text,text) TO service_role;

CREATE FUNCTION public.finish_apple_consent_exchange(p_exchange_id uuid,p_auth_id uuid,p_code_hash text,p_token_encrypted text)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_token_encrypted IS NULL OR length(p_token_encrypted) NOT BETWEEN 32 AND 32768 THEN
    RAISE EXCEPTION 'Apple recovery unavailable' USING ERRCODE='23514';
  END IF;
  -- The provider call began under a checked owner/session. Preserve its result
  -- if sign-out or deletion has since removed that Auth row. Rebinding the
  -- reserved owner, code or client is not supported.
  UPDATE public.apple_consent_tokens SET token_encrypted=p_token_encrypted,state='ready',updated_at=now()
    WHERE id=p_exchange_id AND auth_id=p_auth_id AND code_hash=p_code_hash AND state='exchanging';
  IF NOT FOUND THEN RAISE EXCEPTION 'Apple exchange unavailable' USING ERRCODE='23514'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.finish_apple_consent_exchange(uuid,uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_apple_consent_exchange(uuid,uuid,text,text) TO service_role;

CREATE FUNCTION public.apple_consent_recovery(p_auth_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY INVOKER SET search_path=pg_catalog,public AS $$
  WITH owner_rows AS MATERIALIZED (SELECT * FROM public.apple_consent_tokens WHERE auth_id=p_auth_id)
  SELECT jsonb_build_object(
    'rows',COALESCE((SELECT jsonb_agg(to_jsonb(ready)) FROM
      (SELECT * FROM owner_rows WHERE state='ready' ORDER BY created_at,id LIMIT 25) ready),'[]'::jsonb),
    'unconfirmed',(SELECT jsonb_build_object('state',state,'created_at',created_at) FROM owner_rows
      WHERE state IN ('exchanging','failed','needs_review') ORDER BY created_at,id LIMIT 1),
    'hasRevoked',EXISTS(SELECT 1 FROM owner_rows WHERE state='revoked')
  );
$$;
REVOKE ALL ON FUNCTION public.apple_consent_recovery(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.apple_consent_recovery(uuid) TO service_role;

CREATE FUNCTION public.clear_completed_apple_consent() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.status='completed' THEN DELETE FROM public.apple_consent_tokens WHERE auth_id=NEW.auth_id; END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.clear_completed_apple_consent() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER clear_completed_apple_consent AFTER UPDATE OF status ON public.account_deletions
FOR EACH ROW WHEN (NEW.status='completed') EXECUTE FUNCTION public.clear_completed_apple_consent();

NOTIFY pgrst,'reload schema';
COMMIT;
