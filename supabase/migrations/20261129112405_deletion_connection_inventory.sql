BEGIN;
SET LOCAL lock_timeout='3s';
SET LOCAL statement_timeout='30s';

-- One bounded encryption migration checkpoint. Counts and row cursors only;
-- credentials stay in their original protected tables throughout the rewrite.
CREATE TABLE public.default_encryption_migration_state (
  id text PRIMARY KEY CHECK(id='default-v2'),
  key_fingerprint text NOT NULL CHECK(key_fingerprint ~ '^[a-f0-9]{64}$'),
  progress jsonb NOT NULL DEFAULT '{}',
  updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.default_encryption_migration_state ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.default_encryption_migration_state FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.default_encryption_migration_state TO service_role;

-- Saving deletion intent closes access in the same transaction. Credentials
-- remain available only to the service worker until it seals its inventory.
-- The definer is required for auth.sessions; neither public role may invoke it.
CREATE OR REPLACE FUNCTION public.freeze_deleting_account() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,auth AS $$
BEGIN
  PERFORM 1 FROM public.beauticians WHERE id=NEW.beautician_id AND auth_id=NEW.auth_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deletion owner unavailable' USING ERRCODE='23514'; END IF;
  UPDATE public.beauticians SET owner_access_approved=false,auto_reply_enabled=false,booking_slug=NULL WHERE id=NEW.beautician_id;
  DELETE FROM auth.sessions WHERE user_id=NEW.auth_id;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.freeze_deleting_account() FROM PUBLIC,anon,authenticated;
DROP TRIGGER IF EXISTS freeze_deleting_account ON public.account_deletions;
CREATE TRIGGER freeze_deleting_account AFTER INSERT ON public.account_deletions
FOR EACH ROW EXECUTE FUNCTION public.freeze_deleting_account();

-- Serialize credential writes with the deletion intent's owner lock. An OAuth
-- callback or token refresh cannot arrive after the recovery snapshot and add
-- a token that the deletion worker has never seen.
CREATE OR REPLACE FUNCTION public.block_deleted_connection_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  PERFORM 1 FROM public.beauticians WHERE id=NEW.beautician_id FOR UPDATE;
  IF NOT FOUND OR EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=NEW.beautician_id) THEN
    RAISE EXCEPTION 'Account deletion has been requested' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.block_deleted_connection_write() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER block_deleted_connection_write BEFORE INSERT OR UPDATE ON public.email_connections
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_connection_write();
CREATE TRIGGER block_deleted_connection_write BEFORE INSERT OR UPDATE ON public.google_review_connections
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_connection_write();
CREATE TRIGGER block_deleted_connection_write BEFORE INSERT OR UPDATE ON public.whatsapp_connections
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_connection_write();
-- An in-flight public booking may have read the old slug before intent saved.
-- It cannot create a new client, appointment or training enrolment afterwards.
CREATE TRIGGER block_deleted_booking_insert BEFORE INSERT ON public.appointments
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_connection_write();
CREATE TRIGGER block_deleted_booking_insert BEFORE INSERT ON public.clients
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_connection_write();
CREATE TRIGGER block_deleted_booking_insert BEFORE INSERT ON public.course_enrollments
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_connection_write();

CREATE OR REPLACE FUNCTION public.block_deleted_profile_write() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF EXISTS(SELECT 1 FROM public.account_deletions WHERE beautician_id=OLD.id)
    AND NOT (NEW.owner_access_approved IS FALSE AND NEW.auto_reply_enabled IS FALSE AND NEW.booking_slug IS NULL
      AND (to_jsonb(NEW)-ARRAY['owner_access_approved','auto_reply_enabled','booking_slug','updated_at'])
        IS NOT DISTINCT FROM (to_jsonb(OLD)-ARRAY['owner_access_approved','auto_reply_enabled','booking_slug','updated_at'])) THEN
    RAISE EXCEPTION 'Account deletion has been requested' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.block_deleted_profile_write() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER block_deleted_profile_write BEFORE UPDATE ON public.beauticians
FOR EACH ROW EXECUTE FUNCTION public.block_deleted_profile_write();

CREATE OR REPLACE FUNCTION public.account_deletion_connection_inventory(p_deletion_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,auth AS $$
DECLARE request public.account_deletions; profile public.beauticians;
BEGIN
  SELECT * INTO STRICT request FROM public.account_deletions WHERE id=p_deletion_id;
  SELECT * INTO profile FROM public.beauticians WHERE id=request.beautician_id AND auth_id=request.auth_id FOR UPDATE;
  IF NOT FOUND OR request.snapshot_encrypted IS NULL OR request.status='completed' THEN
    RAISE EXCEPTION 'Deletion inventory unavailable';
  END IF;
  -- Also close access for an interrupted request saved before this migration.
  UPDATE public.beauticians SET owner_access_approved=false,auto_reply_enabled=false,booking_slug=NULL
    WHERE id=request.beautician_id RETURNING * INTO profile;
  DELETE FROM auth.sessions WHERE user_id=request.auth_id;
  RETURN jsonb_build_object('profile',to_jsonb(profile),'connections',jsonb_build_object(
    'email',(SELECT jsonb_build_object('provider',provider,'credentials',credentials,'status',status) FROM public.email_connections WHERE beautician_id=request.beautician_id),
    'google_reviews',(SELECT jsonb_build_object('tokens',tokens,'location_name',location_name) FROM public.google_review_connections WHERE beautician_id=request.beautician_id),
    'whatsapp',(SELECT jsonb_build_object('mode',mode,'phone_id',phone_id,'waba_id',waba_id,'credentials',credentials,'business_app',business_app) FROM public.whatsapp_connections WHERE beautician_id=request.beautician_id)
  ));
END $$;
REVOKE ALL ON FUNCTION public.account_deletion_connection_inventory(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.account_deletion_connection_inventory(uuid) TO service_role;

-- A retired inbox address must never be assigned to a different salon, but it
-- need not remain as plaintext after the salon has asked for deletion.
ALTER TABLE public.salon_mailboxes ALTER COLUMN address DROP NOT NULL;
ALTER TABLE public.salon_mailboxes ADD COLUMN retired_address_hash text UNIQUE
  CHECK(retired_address_hash IS NULL OR retired_address_hash ~ '^[a-f0-9]{64}$');
ALTER TABLE public.salon_mailboxes ADD CONSTRAINT retired_mailbox_no_owner
  CHECK((address IS NOT NULL AND retired_address_hash IS NULL) OR
    (address IS NULL AND retired_address_hash IS NOT NULL AND beautician_id IS NULL AND status='paused'));
CREATE OR REPLACE FUNCTION public.reserve_retired_mailbox_address() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  IF NEW.address IS NOT NULL AND EXISTS(SELECT 1 FROM public.salon_mailboxes
    WHERE retired_address_hash=encode(sha256(convert_to(lower(NEW.address),'UTF8')),'hex')) THEN
    RAISE EXCEPTION 'This mailbox address is reserved' USING ERRCODE='23505';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reserve_retired_mailbox_address() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER reserve_retired_mailbox_address BEFORE INSERT OR UPDATE OF address ON public.salon_mailboxes
FOR EACH ROW EXECUTE FUNCTION public.reserve_retired_mailbox_address();

CREATE OR REPLACE FUNCTION public.redact_retired_mailbox_recipients() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
  NEW.recipients=ARRAY(SELECT recipient FROM unnest(NEW.recipients) recipient
    WHERE NOT EXISTS(SELECT 1 FROM public.salon_mailboxes WHERE
      retired_address_hash=encode(sha256(convert_to(lower(recipient),'UTF8')),'hex')));
  IF cardinality(NEW.recipients)=0 THEN
    NEW.status='ignored'; NEW.lease_token=NULL; NEW.lease_until=NULL; NEW.error_code='no_active_recipient';
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.redact_retired_mailbox_recipients() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER redact_retired_mailbox_recipients BEFORE INSERT OR UPDATE OF recipients ON public.salon_email_events
FOR EACH ROW EXECUTE FUNCTION public.redact_retired_mailbox_recipients();

CREATE OR REPLACE FUNCTION public.erase_deletion_business(p_deletion_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE request public.account_deletions; retired_address text;
BEGIN
  SELECT * INTO STRICT request FROM public.account_deletions WHERE id=p_deletion_id FOR UPDATE;
  IF request.status='completed' THEN RETURN; END IF;
  IF request.snapshot_encrypted IS NULL OR request.completed_steps->>'inventory_v2' IS DISTINCT FROM 'true' THEN
    RAISE EXCEPTION 'Missing sealed connection inventory';
  END IF;
  -- Do not discard an unresolved customer refund. Its existing recovery worker
  -- must resolve it before erasure; terminal operations need no extra copy.
  IF EXISTS(SELECT 1 FROM public.reschedule_payment_operations WHERE beautician_id=request.beautician_id AND status IN ('pending','refund_pending')) THEN
    RAISE EXCEPTION 'reschedule_payment_recovery_pending';
  END IF;
  DELETE FROM public.reschedule_payment_operations WHERE beautician_id=request.beautician_id;
  UPDATE public.stripe_events SET beautician_id=NULL,data='{"account_deleted":true}'::jsonb,processed_at=coalesce(processed_at,now())
    WHERE beautician_id=request.beautician_id OR public.deleted_account_event_owner(data)=request.id;
  -- This repair backup uses appointment IDs, despite its historical name.
  IF to_regclass('public._backup_client_notes_20260803') IS NOT NULL THEN
    DELETE FROM public._backup_client_notes_20260803 WHERE id IN
      (SELECT id FROM public.appointments WHERE beautician_id=request.beautician_id);
  END IF;
  SELECT address INTO retired_address FROM public.salon_mailboxes WHERE beautician_id=request.beautician_id FOR UPDATE;
  IF retired_address IS NOT NULL THEN
    UPDATE public.salon_mailboxes SET retired_address_hash=encode(sha256(convert_to(lower(address),'UTF8')),'hex'),
      address=NULL,beautician_id=NULL,status='paused',last_received_at=NULL WHERE beautician_id=request.beautician_id;
    -- Updating the array invokes the redaction trigger, preserving any other
    -- salon recipient in a multi-address event.
    UPDATE public.salon_email_events SET recipients=recipients WHERE retired_address=ANY(recipients);
  END IF;
  DELETE FROM public.deleted_appointments WHERE beautician_id=request.beautician_id;
  DELETE FROM public.beauticians WHERE id=request.beautician_id AND auth_id=request.auth_id;
  DELETE FROM public.deleted_appointments WHERE beautician_id=request.beautician_id;
END $$;
REVOKE ALL ON FUNCTION public.erase_deletion_business(uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.erase_deletion_business(uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.confirm_deletion_provider(p_deletion_id uuid,p_provider text,p_reference text)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
BEGIN
  IF p_provider NOT IN ('google','google_reviews','email_google','email_microsoft','instagram','whatsapp','accounting','stripe_connect','apple','other_identity','sms')
    OR length(trim(p_reference)) NOT BETWEEN 3 AND 200 THEN RAISE EXCEPTION 'Provider and evidence reference are required'; END IF;
  UPDATE public.account_deletions SET manual_confirmations=jsonb_set(manual_confirmations,ARRAY[p_provider],jsonb_build_object('reference',trim(p_reference),'confirmed_at',now())),status='pending',updated_at=now()
    WHERE id=p_deletion_id AND status <> 'completed';
  IF NOT FOUND THEN RAISE EXCEPTION 'Incomplete deletion request not found'; END IF;
END $$;
REVOKE ALL ON FUNCTION public.confirm_deletion_provider(uuid,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_deletion_provider(uuid,text,text) TO service_role;

-- These secrets have no valid use after the expiry already chosen by the
-- connection flow. Keep the audit row, but remove the PKCE verifier / nonce.
CREATE OR REPLACE FUNCTION public.clear_expired_connection_secrets()
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE mail_count integer; google_count integer;
BEGIN
  UPDATE public.email_connection_sessions SET verifier='',status=CASE WHEN status IN ('pending','processing') THEN 'failed' ELSE status END
    WHERE id IN (SELECT id FROM public.email_connection_sessions WHERE expires_at<=now() AND verifier<>'' ORDER BY expires_at LIMIT 500 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS mail_count=ROW_COUNT;
  UPDATE public.google_review_connections SET oauth_nonce=NULL,oauth_expires_at=NULL
    WHERE beautician_id IN (SELECT beautician_id FROM public.google_review_connections g WHERE oauth_expires_at<=now() AND oauth_nonce IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM public.account_deletions d WHERE d.beautician_id=g.beautician_id)
      ORDER BY oauth_expires_at LIMIT 500 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS google_count=ROW_COUNT;
  RETURN jsonb_build_object('email_verifiers',mail_count,'google_nonces',google_count);
END $$;
REVOKE ALL ON FUNCTION public.clear_expired_connection_secrets() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.clear_expired_connection_secrets() TO service_role;
NOTIFY pgrst,'reload schema';
COMMIT;
