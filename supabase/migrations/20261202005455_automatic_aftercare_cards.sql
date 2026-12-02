BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.aftercare_cards DROP CONSTRAINT aftercare_cards_auto_send_check;
ALTER TABLE public.aftercare_cards ADD COLUMN treatment_id uuid REFERENCES public.treatments(id) ON DELETE SET NULL;
ALTER TABLE public.aftercare_cards ADD COLUMN enabled_at timestamptz;
ALTER TABLE public.aftercare_cards ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX aftercare_one_active_card_per_treatment ON public.aftercare_cards(beautician_id,treatment_id) WHERE auto_send;

CREATE FUNCTION public.validate_aftercare_card() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NEW.treatment_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM public.treatments WHERE id=NEW.treatment_id AND beautician_id=NEW.beautician_id) THEN
  RAISE EXCEPTION 'Treatment does not belong to this artist';
 END IF;
 IF TG_OP='UPDATE' AND OLD.treatment_id IS NOT NULL AND NEW.treatment_id IS NULL THEN NEW.auto_send:=false; END IF;
 IF NEW.auto_send AND NEW.treatment_id IS NULL THEN RAISE EXCEPTION 'Choose a treatment before enabling aftercare'; END IF;
 IF NEW.auto_send AND (TG_OP='INSERT' OR NOT OLD.auto_send OR NEW.treatment_id IS DISTINCT FROM OLD.treatment_id) THEN
  NEW.enabled_at:=now();
  -- Enabling the new care card replaces the previous template for this
  -- treatment. Turning the card off later must not restart that old sender.
  UPDATE public.aftercare_messages SET is_active=false
   WHERE beautician_id=NEW.beautician_id AND treatment_id=NEW.treatment_id AND is_active;

 ELSIF TG_OP='UPDATE' THEN NEW.enabled_at:=OLD.enabled_at;
 ELSE NEW.enabled_at:=NULL; END IF;
 IF NOT NEW.auto_send THEN NEW.enabled_at:=NULL; END IF;
 NEW.updated_at:=now();
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.validate_aftercare_card() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER validate_aftercare_card BEFORE INSERT OR UPDATE ON public.aftercare_cards FOR EACH ROW EXECUTE FUNCTION public.validate_aftercare_card();
COMMENT ON TABLE public.aftercare_cards IS 'Artist-written care guidance. Automatic email requires an explicit treatment and opt-in; enabled_at prevents historical sends.';

CREATE TABLE public.aftercare_card_deliveries (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 card_id uuid NOT NULL REFERENCES public.aftercare_cards(id) ON DELETE CASCADE,
 appointment_id uuid NOT NULL REFERENCES public.appointments(id) ON DELETE CASCADE,
 client_id uuid NOT NULL REFERENCES public.clients(id) ON DELETE CASCADE,
 appointment_ends_at timestamptz NOT NULL,
 due_at timestamptz NOT NULL,
 expires_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','sent','skipped','needs_review')),
 payload jsonb,
 first_attempt_at timestamptz,
 next_attempt_at timestamptz NOT NULL DEFAULT now(),
 lease_token uuid,
 lease_until timestamptz,
 provider_id text,
 sent_at timestamptz,
 last_error text,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(card_id,appointment_id)
);
CREATE INDEX aftercare_card_deliveries_due ON public.aftercare_card_deliveries(next_attempt_at) WHERE state IN ('pending','sending');
CREATE INDEX aftercare_card_deliveries_owner ON public.aftercare_card_deliveries(beautician_id,created_at DESC);
CREATE INDEX aftercare_card_deliveries_client ON public.aftercare_card_deliveries(client_id);
CREATE INDEX aftercare_card_deliveries_appointment ON public.aftercare_card_deliveries(appointment_id);
ALTER TABLE public.aftercare_card_deliveries ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.aftercare_card_deliveries FROM PUBLIC,anon,authenticated;
GRANT ALL ON public.aftercare_card_deliveries TO service_role;

CREATE FUNCTION public.reserve_aftercare_card(p_card uuid,p_appointment uuid,p_due timestamptz) RETURNS SETOF public.aftercare_card_deliveries
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE c public.aftercare_cards; a public.appointments; finish_at timestamptz; zone text; v_owner uuid; v_client uuid;
BEGIN
 -- Read identifiers first; take locks in the same order as client erasure:
 -- owner, client, card, appointment. Recheck the identifiers under those locks.
 SELECT beautician_id INTO v_owner FROM public.aftercare_cards WHERE id=p_card;
 SELECT client_id INTO v_client FROM public.appointments WHERE id=p_appointment AND beautician_id=v_owner;
 SELECT coalesce(timezone,'Europe/London') INTO zone FROM public.beauticians
  WHERE id=v_owner AND owner_access_approved IS TRUE FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 PERFORM 1 FROM public.clients WHERE id=v_client AND beautician_id=v_owner AND deleted_at IS NULL AND blocked_at IS NULL FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO c FROM public.aftercare_cards WHERE id=p_card AND beautician_id=v_owner AND auto_send FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT * INTO a FROM public.appointments WHERE id=p_appointment AND beautician_id=c.beautician_id AND client_id=v_client AND status='completed' FOR SHARE;
 IF NOT FOUND OR (a.treatment_id IS DISTINCT FROM c.treatment_id AND NOT coalesce(a.extra_treatment_ids,'[]'::jsonb) @> to_jsonb(ARRAY[c.treatment_id::text])) THEN RETURN; END IF;
 finish_at:=(a.ends_at AT TIME ZONE 'UTC') AT TIME ZONE zone;
 IF c.enabled_at IS NULL OR finish_at<c.enabled_at OR finish_at>now()
 OR p_due IS DISTINCT FROM finish_at+make_interval(hours=>c.send_after_hours) OR p_due>now() OR p_due<now()-interval '3 days' THEN RETURN; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.clients WHERE id=a.client_id AND beautician_id=c.beautician_id AND deleted_at IS NULL AND blocked_at IS NULL) THEN RETURN; END IF;
 IF EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=c.beautician_id) THEN RETURN; END IF;
 RETURN QUERY INSERT INTO public.aftercare_card_deliveries(beautician_id,card_id,appointment_id,client_id,appointment_ends_at,due_at,expires_at)
 VALUES(c.beautician_id,c.id,a.id,a.client_id,a.ends_at,p_due,p_due+interval '3 days')
 ON CONFLICT(card_id,appointment_id) DO NOTHING RETURNING *;
END $$;
REVOKE ALL ON FUNCTION public.reserve_aftercare_card(uuid,uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_aftercare_card(uuid,uuid,timestamptz) TO service_role;

CREATE FUNCTION public.claim_aftercare_card(p_id uuid,p_lease uuid) RETURNS SETOF public.aftercare_card_deliveries
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 UPDATE public.aftercare_card_deliveries d SET state='skipped',payload=NULL,last_error='Client or artist is unavailable',lease_token=NULL,lease_until=NULL,updated_at=clock_timestamp()
 WHERE d.id=p_id AND d.state IN ('pending','sending') AND (
  NOT EXISTS(SELECT 1 FROM public.clients c WHERE c.id=d.client_id AND c.beautician_id=d.beautician_id AND c.deleted_at IS NULL AND c.blocked_at IS NULL)
  OR NOT EXISTS(SELECT 1 FROM public.beauticians b WHERE b.id=d.beautician_id AND b.owner_access_approved IS TRUE)
  OR EXISTS(SELECT 1 FROM public.account_deletions x WHERE x.beautician_id=d.beautician_id));
 UPDATE public.aftercare_card_deliveries SET state='needs_review',last_error='Email acceptance could not be confirmed',lease_token=NULL,lease_until=NULL,updated_at=now()
 WHERE id=p_id AND state IN ('pending','sending') AND first_attempt_at<=clock_timestamp()-interval '23 hours' AND (lease_until IS NULL OR lease_until<=clock_timestamp());
 UPDATE public.aftercare_card_deliveries SET state='skipped',last_error='Care message is no longer timely',updated_at=now()
 WHERE id=p_id AND state IN ('pending','sending') AND first_attempt_at IS NULL AND expires_at<=now();
 RETURN QUERY UPDATE public.aftercare_card_deliveries SET state='sending',lease_token=p_lease,lease_until=now()+interval '5 minutes',updated_at=now()
 WHERE id=p_id AND state IN ('pending','sending') AND next_attempt_at<=now() AND due_at<=now()
 AND (lease_until IS NULL OR lease_until<=clock_timestamp())
 AND NOT EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.beautician_id=aftercare_card_deliveries.beautician_id)
 RETURNING *;
END $$;
REVOKE ALL ON FUNCTION public.claim_aftercare_card(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_aftercare_card(uuid,uuid) TO service_role;
-- Protect late inserts as well as the normal reserve RPC. UPDATE already
-- locks its existing delivery row; a concurrent erasure deletes it afterwards.
-- Avoid taking owner/client locks from that UPDATE trigger and inverting the
-- erasure lock order. begin_aftercare_card takes those locks before the UPDATE.
CREATE FUNCTION public.guard_aftercare_client_material() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF TG_OP='UPDATE' AND NEW.payload IS NULL AND NEW.state IN ('sent','skipped','needs_review')
  AND NEW.beautician_id=OLD.beautician_id AND NEW.client_id=OLD.client_id
  AND NEW.card_id=OLD.card_id AND NEW.appointment_id=OLD.appointment_id THEN RETURN NEW; END IF;
 IF TG_OP='INSERT' THEN
  PERFORM 1 FROM public.beauticians WHERE id=NEW.beautician_id AND owner_access_approved IS TRUE FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Artist is unavailable' USING ERRCODE='23514'; END IF;
  PERFORM 1 FROM public.clients WHERE id=NEW.client_id AND beautician_id=NEW.beautician_id AND deleted_at IS NULL AND blocked_at IS NULL FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Client data erasure or blocking has been requested' USING ERRCODE='23514'; END IF;
 ELSE
  IF NOT EXISTS(SELECT 1 FROM public.clients WHERE id=NEW.client_id AND beautician_id=NEW.beautician_id AND deleted_at IS NULL AND blocked_at IS NULL) THEN
   RAISE EXCEPTION 'Client data erasure or blocking has been requested' USING ERRCODE='23514';
  END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=NEW.beautician_id) THEN
  RAISE EXCEPTION 'Account deletion has been requested' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_aftercare_client_material() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER guard_aftercare_client_material BEFORE INSERT OR UPDATE ON public.aftercare_card_deliveries
 FOR EACH ROW EXECUTE FUNCTION public.guard_aftercare_client_material();

CREATE FUNCTION public.begin_aftercare_card(p_id uuid,p_lease uuid,p_payload jsonb)
RETURNS SETOF public.aftercare_card_deliveries
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE d public.aftercare_card_deliveries; c public.aftercare_cards; a public.appointments;
 v_owner uuid; v_client uuid; v_email text; v_zone text; v_now timestamptz; v_finish timestamptz; v_due timestamptz;
BEGIN
 SELECT beautician_id,client_id INTO v_owner,v_client FROM public.aftercare_card_deliveries WHERE id=p_id;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT coalesce(timezone,'Europe/London') INTO v_zone FROM public.beauticians WHERE id=v_owner AND owner_access_approved IS TRUE FOR SHARE;
 IF NOT FOUND THEN RETURN; END IF;
 SELECT email INTO v_email FROM public.clients WHERE id=v_client AND beautician_id=v_owner AND deleted_at IS NULL AND blocked_at IS NULL FOR SHARE;
 IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=v_owner) THEN RETURN; END IF;
 SELECT * INTO c FROM public.aftercare_cards WHERE id=(SELECT card_id FROM public.aftercare_card_deliveries WHERE id=p_id) FOR SHARE;
 SELECT * INTO a FROM public.appointments WHERE id=(SELECT appointment_id FROM public.aftercare_card_deliveries WHERE id=p_id) FOR SHARE;
 SELECT * INTO d FROM public.aftercare_card_deliveries WHERE id=p_id AND beautician_id=v_owner AND client_id=v_client
  AND state='sending' AND lease_token=p_lease FOR UPDATE;
 IF NOT FOUND THEN RETURN; END IF;
 -- clock_timestamp is read after any lock wait, not at transaction start.
 v_now:=clock_timestamp();
 IF d.first_attempt_at IS NOT NULL AND d.first_attempt_at+interval '23 hours'<=v_now+interval '30 seconds' THEN
  UPDATE public.aftercare_card_deliveries SET state='needs_review',last_error='Email acceptance could not be confirmed',lease_token=NULL,lease_until=NULL,updated_at=v_now WHERE id=d.id;
  RETURN;
 END IF;
 IF d.lease_until IS NULL OR d.lease_until<=v_now+interval '30 seconds' THEN RETURN; END IF;
 v_finish:=(a.ends_at AT TIME ZONE 'UTC') AT TIME ZONE v_zone;
 v_due:=v_finish+make_interval(hours=>c.send_after_hours);
 IF c.id IS NULL OR a.id IS NULL OR NOT c.auto_send OR c.treatment_id IS NULL OR c.enabled_at IS NULL
  OR c.beautician_id<>v_owner OR a.beautician_id<>v_owner OR a.client_id<>v_client OR a.status<>'completed'
  OR a.ends_at IS DISTINCT FROM d.appointment_ends_at OR v_finish<c.enabled_at OR v_finish>v_now
  OR v_due IS NULL OR v_due>v_now OR v_due<v_now-interval '3 days' OR c.send_after_hours NOT BETWEEN 0 AND 168
  OR (a.treatment_id IS DISTINCT FROM c.treatment_id AND NOT coalesce(a.extra_treatment_ids,'[]'::jsonb) @> to_jsonb(ARRAY[c.treatment_id::text]))
  OR (d.first_attempt_at IS NULL AND d.expires_at<=v_now) THEN
  UPDATE public.aftercare_card_deliveries SET state='skipped',payload=NULL,last_error='Visit or care settings changed',lease_token=NULL,lease_until=NULL,updated_at=v_now WHERE id=d.id;
  RETURN;
 END IF;
 IF v_email IS NULL OR (coalesce(d.payload,p_payload)->>'to') IS DISTINCT FROM v_email
  OR (d.first_attempt_at IS NOT NULL AND d.payload IS NULL) THEN
  UPDATE public.aftercare_card_deliveries SET state='needs_review',last_error='Client email changed before sending',lease_token=NULL,lease_until=NULL,updated_at=v_now WHERE id=d.id;
  RETURN;
 END IF;
 RETURN QUERY UPDATE public.aftercare_card_deliveries SET payload=coalesce(d.payload,p_payload),
  first_attempt_at=coalesce(d.first_attempt_at,v_now),updated_at=v_now WHERE id=d.id RETURNING *;
END $$;
REVOKE ALL ON FUNCTION public.begin_aftercare_card(uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_aftercare_card(uuid,uuid,jsonb) TO service_role;

CREATE FUNCTION public.remove_erased_client_aftercare() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 IF NEW.deleted_at IS NOT NULL THEN DELETE FROM public.aftercare_card_deliveries WHERE client_id=NEW.id AND beautician_id=NEW.beautician_id; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.remove_erased_client_aftercare() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER remove_erased_client_aftercare AFTER UPDATE OF deleted_at ON public.clients FOR EACH ROW EXECUTE FUNCTION public.remove_erased_client_aftercare();
CREATE FUNCTION public.freeze_deleting_owner_aftercare() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
BEGIN
 UPDATE public.aftercare_cards SET auto_send=false WHERE beautician_id=NEW.beautician_id AND auto_send;
 UPDATE public.aftercare_card_deliveries SET state='skipped',payload=NULL,lease_token=NULL,lease_until=NULL,last_error='Account deletion requested'
 WHERE beautician_id=NEW.beautician_id AND state IN ('pending','sending');
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.freeze_deleting_owner_aftercare() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER freeze_deleting_owner_aftercare AFTER INSERT ON public.account_deletions FOR EACH ROW EXECUTE FUNCTION public.freeze_deleting_owner_aftercare();
NOTIFY pgrst,'reload schema';
COMMIT;
