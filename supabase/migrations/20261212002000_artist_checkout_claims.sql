-- One unresolved purchase per artist across every subscription checkout route.
CREATE TABLE public.artist_checkout_claims (
  beautician_id uuid PRIMARY KEY REFERENCES public.beauticians(id) ON DELETE CASCADE,
  attempt_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('hosted','hosted_embedded','card','legacy')),
  price_id text NOT NULL,
  params jsonb NOT NULL,
  provider_id text,
  retirement jsonb,
  issuer_id uuid NOT NULL,
  issue_until timestamptz NOT NULL DEFAULT (now() + interval '30 seconds'),
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.artist_checkout_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.artist_checkout_claims FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.artist_checkout_claims TO service_role;

CREATE FUNCTION public.claim_artist_checkout(p_owner uuid, p_kind text, p_price text, p_params jsonb, p_request uuid)
RETURNS public.artist_checkout_claims LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  INSERT INTO public.artist_checkout_claims AS current_claim (beautician_id,kind,price_id,params,issuer_id)
  VALUES (p_owner,p_kind,p_price,p_params,p_request)
  ON CONFLICT (beautician_id) DO UPDATE SET
    (issuer_id, issue_until) = (
      SELECT CASE WHEN available THEN p_request ELSE current_claim.issuer_id END,
             CASE WHEN available THEN now() + interval '30 seconds' ELSE current_claim.issue_until END
      FROM (SELECT current_claim.provider_id IS NULL AND current_claim.issue_until <= now()
            AND current_claim.kind = p_kind AND current_claim.price_id = p_price AS available) lease
    )
  RETURNING current_claim.*;
$$;
REVOKE ALL ON FUNCTION public.claim_artist_checkout(uuid,text,text,jsonb,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.claim_artist_checkout(uuid,text,text,jsonb,uuid) TO service_role;
