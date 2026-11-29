BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.clients ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE public.beauticians ADD COLUMN IF NOT EXISTS client_erasure_version integer NOT NULL DEFAULT 0;
CREATE TABLE public.client_erasure_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 client_id uuid NOT NULL UNIQUE REFERENCES public.clients(id) ON DELETE CASCADE,
 auth_id uuid,
 status text NOT NULL DEFAULT 'pending_storage' CHECK(status IN ('pending_storage','needs_review','completed')),
 content_post_ids uuid[] NOT NULL DEFAULT '{}',
 asset_hashes text[] NOT NULL DEFAULT '{}',
 assets jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(assets)='array'),
 review_items jsonb NOT NULL DEFAULT '[]' CHECK(jsonb_typeof(review_items)='array'),
 storage_verified boolean NOT NULL DEFAULT false,
 lease_token uuid,
 lease_until timestamptz,
 requested_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz
);
ALTER TABLE public.client_erasure_jobs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_erasure_jobs FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.client_erasure_jobs TO service_role;
CREATE INDEX client_erasure_owner ON public.client_erasure_jobs(beautician_id);
CREATE INDEX client_erasure_pending ON public.client_erasure_jobs(requested_at) WHERE status='pending_storage';

-- Service-only helper: each UPDATE remains scoped to this salon and client.
-- Unknown optional columns are ignored; errors on existing columns roll back.
CREATE FUNCTION public.redact_client_erasure_columns(p_table regclass,p_owner uuid,p_client uuid,p_patch jsonb)
RETURNS void LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE assignments text; predicate text;
BEGIN
 SELECT string_agg(format('%I = (jsonb_populate_record(NULL::%s,$3)).%I',a.attname,p_table,a.attname),',')
 INTO assignments FROM pg_attribute a WHERE a.attrelid=p_table AND a.attnum>0 AND NOT a.attisdropped
 AND p_patch ? a.attname;
 IF assignments IS NULL THEN RETURN; END IF;
 predicate=CASE WHEN p_table='public.clients'::regclass THEN 'id=$2' ELSE 'client_id=$2' END;
 EXECUTE format('UPDATE %s SET %s WHERE beautician_id=$1 AND %s',p_table,assignments,predicate)
 USING p_owner,p_client,p_patch;
END $$;
REVOKE ALL ON FUNCTION public.redact_client_erasure_columns(regclass,uuid,uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.redact_client_erasure_columns(regclass,uuid,uuid,jsonb) TO service_role;

-- Match the media-field walker in client-erasure.js. Common captions, type
-- labels and layout names are not asset identities and must not be tombstoned.
CREATE FUNCTION public.client_erasure_asset_references(p_value jsonb)
RETURNS SETOF text LANGUAGE plpgsql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE child jsonb; candidate text;
BEGIN
 CASE jsonb_typeof(p_value)
  WHEN 'string' THEN
   candidate=p_value#>>'{}';
   IF candidate ~* '^(https?:|data:|blob:|[a-z0-9_-]+/)' THEN RETURN NEXT candidate; END IF;
  WHEN 'array' THEN
   FOR child IN SELECT value FROM jsonb_array_elements(p_value) LOOP
    RETURN QUERY SELECT * FROM public.client_erasure_asset_references(child);
   END LOOP;
  WHEN 'object' THEN
   FOR child IN SELECT value FROM jsonb_each(p_value) WHERE key=ANY(ARRAY[
    'url','path','image_url','before_url','after_url','before','after','media','photos','layout','alternatives','history'
   ]) LOOP
    RETURN QUERY SELECT * FROM public.client_erasure_asset_references(child);
   END LOOP;
  ELSE NULL;
 END CASE;
 RETURN;
END $$;
REVOKE ALL ON FUNCTION public.client_erasure_asset_references(jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.client_erasure_asset_references(jsonb) TO service_role;

CREATE FUNCTION public.begin_client_erasure(p_owner uuid,p_client uuid)
RETURNS public.client_erasure_jobs LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE c public.clients; job public.client_erasure_jobs; owner_auth uuid; refs jsonb='[]'; checks jsonb='[]'; items jsonb; t text; a record; post_ids uuid[]='{}';
BEGIN
 -- Consistent lock order with account deletion. A checked appointment cannot
 -- be replaced by an in-flight insert while this transaction clears the client.
 SELECT auth_id INTO owner_auth FROM public.beauticians WHERE id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Client not found' USING ERRCODE='P0002'; END IF;
 SELECT * INTO c FROM public.clients WHERE id=p_client AND beautician_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Client not found' USING ERRCODE='P0002'; END IF;
 SELECT * INTO job FROM public.client_erasure_jobs WHERE client_id=p_client AND beautician_id=p_owner;
 IF FOUND THEN RETURN job; END IF;
 IF EXISTS(SELECT 1 FROM public.appointments WHERE beautician_id=p_owner AND client_id=p_client
   AND starts_at>now() AND status::text IN ('confirmed','pending','booked','pending_deposit')) THEN
  RAISE EXCEPTION 'Cancel the upcoming appointment before erasing this client' USING ERRCODE='23514';
 END IF;
 IF to_regclass('public.reschedule_payment_operations') IS NOT NULL AND EXISTS(
   SELECT 1 FROM public.reschedule_payment_operations WHERE beautician_id=p_owner AND client_id=p_client
   AND status IN ('pending','refund_pending')) THEN
  RAISE EXCEPTION 'Settle the pending payment or refund before erasing this client' USING ERRCODE='23514';
 END IF;
 -- Content may refer through a consent or review rather than client_id.
 IF to_regclass('public.content_posts') IS NOT NULL THEN
  SELECT coalesce(array_agg(p.id),'{}'::uuid[]) INTO post_ids FROM public.content_posts p
   WHERE p.beautician_id=p_owner AND (p.client_id=p_client
    OR to_jsonb(p)->>'consent_id' IN (SELECT id::text FROM public.photo_consents WHERE beautician_id=p_owner AND client_id=p_client)
    OR p.id IN (SELECT rp.post_id FROM public.review_post_permissions rp JOIN public.reviews r ON r.id=rp.review_id AND r.beautician_id=rp.beautician_id
      WHERE rp.beautician_id=p_owner AND r.client_id=p_client));
 END IF;
 -- Follow gallery sources through generated posts, layouts and saved revisions.
 -- UNION deduplicates cycles; every edge stays within the same salon.
 IF cardinality(post_ids)>0 THEN
  WITH RECURSIVE related(id) AS (
   SELECT unnest(post_ids)
   UNION
   SELECT p.id FROM related r JOIN public.content_posts source ON source.id=r.id AND source.beautician_id=p_owner
    JOIN public.content_posts p ON p.beautician_id=p_owner AND (
     strpos(coalesce((to_jsonb(p)->'media')::text,'')||coalesce((to_jsonb(p)->'alternatives')::text,'')||coalesce((to_jsonb(p)->'history')::text,''),'"'||r.id::text||'"')>0
     OR (source.image_url IS NOT NULL AND p.image_url=source.image_url))
  ) SELECT array_agg(id) INTO post_ids FROM related;
  IF cardinality(post_ids)>5000 THEN RAISE EXCEPTION 'Content inventory needs operator review' USING ERRCODE='54000'; END IF;
 END IF;
 -- Save file references before clearing source rows. They are service-only and
 -- survive a Storage outage, then disappear after verified removal.
 FOR a IN SELECT * FROM (VALUES
  ('messages','media_url'),('consultations','photos'),('patch_tests','photo_url'),
  ('content_posts','image_url'),('content_posts','before_url'),('content_posts','after_url'),('content_posts','media'),
  ('content_posts','history'),('content_posts','alternatives')
 ) AS columns(table_name,column_name) LOOP
  IF to_regclass('public.'||a.table_name) IS NOT NULL THEN
   IF a.table_name='content_posts' THEN
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(t)->%L) FILTER (WHERE to_jsonb(t)->%L IS NOT NULL),''[]''::jsonb) FROM public.%I t WHERE beautician_id=$1 AND id=ANY($2)',a.column_name,a.column_name,a.table_name)
    INTO items USING p_owner,post_ids;
   ELSE
    EXECUTE format('SELECT coalesce(jsonb_agg(to_jsonb(t)->%L) FILTER (WHERE to_jsonb(t)->%L IS NOT NULL),''[]''::jsonb) FROM public.%I t WHERE beautician_id=$1 AND client_id=$2',a.column_name,a.column_name,a.table_name)
    INTO items USING p_owner,p_client;
   END IF;
   refs=refs||items;
  END IF;
 END LOOP;
 IF octet_length(refs::text)>524288 THEN RAISE EXCEPTION 'Attachment inventory needs operator review' USING ERRCODE='54000'; END IF;
 IF to_jsonb(c)->>'stripe_customer_id' IS NOT NULL THEN
  checks=checks||jsonb_build_array(jsonb_build_object('type','provider_record','provider','stripe','reference',to_jsonb(c)->>'stripe_customer_id'));
 END IF;
 IF to_regclass('public.content_posts') IS NOT NULL THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('type','published_content','id',id,'platform',platform,'external_id',external_post_id)),'[]') INTO items
   FROM public.content_posts WHERE beautician_id=p_owner AND id=ANY(post_ids)
   AND (external_post_id IS NOT NULL OR posted_at IS NOT NULL OR publish_claimed_at IS NOT NULL);
  checks=checks||items;
 END IF;
 IF to_regclass('public.course_enrollments') IS NOT NULL THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('type','training_record','id',id)),'[]') INTO items
   FROM public.course_enrollments WHERE beautician_id=p_owner
   AND ((nullif(c.email,'') IS NOT NULL AND lower(email)=lower(c.email)) OR (nullif(c.phone,'') IS NOT NULL AND phone=c.phone));
  checks=checks||items;
 END IF;
 INSERT INTO public.client_erasure_jobs(beautician_id,client_id,auth_id,assets,review_items,content_post_ids,asset_hashes)
 VALUES(p_owner,p_client,owner_auth,refs,checks,post_ids,
 ARRAY(SELECT DISTINCT encode(sha256(convert_to(v,'UTF8')),'hex') FROM public.client_erasure_asset_references(refs) v)) RETURNING * INTO job;

 -- An approved answer can contain the source client's words. Withdraw and
 -- clear those learned entries before deleting the source-message cascade.
 IF to_regclass('public.knowledge_suggestions') IS NOT NULL THEN
  UPDATE public.knowledge_entries SET is_active=false,title='Removed client material',content='',updated_at=now()
   WHERE beautician_id=p_owner AND id IN (SELECT s.knowledge_entry_id FROM public.knowledge_suggestions s
    JOIN public.messages m ON m.id=s.source_message_id AND m.beautician_id=s.beautician_id
    WHERE s.beautician_id=p_owner AND m.client_id=p_client);
 END IF;
 IF to_regclass('public._backup_client_notes_20260803') IS NOT NULL THEN
  DELETE FROM public._backup_client_notes_20260803 WHERE id IN (SELECT id FROM public.appointments WHERE beautician_id=p_owner AND client_id=p_client UNION SELECT id FROM public.deleted_appointments WHERE beautician_id=p_owner AND client_id=p_client);
 END IF;
 -- ai_actions has a restricting message FK; remove references before messages.
 IF to_regclass('public.ai_actions') IS NOT NULL THEN
  DELETE FROM public.ai_actions action_row WHERE beautician_id=p_owner AND (client_id=p_client
   OR to_jsonb(action_row)->>'message_id' IN (SELECT id::text FROM public.messages WHERE beautician_id=p_owner AND client_id=p_client)
   OR to_jsonb(action_row)->>'appointment_id' IN (SELECT id::text FROM public.appointments WHERE beautician_id=p_owner AND client_id=p_client));
 END IF;
 IF to_regclass('public.content_voice_rules') IS NOT NULL THEN
  DELETE FROM public.content_voice_rules WHERE beautician_id=p_owner AND source_post_id IN
   (SELECT id FROM public.content_posts WHERE beautician_id=p_owner AND id=ANY(post_ids));
 END IF;
 IF to_regclass('public.completion_receipt_events') IS NOT NULL THEN
  UPDATE public.completion_receipt_events SET original_transaction=(original_transaction-'description')||'{"description":"Deleted client"}'::jsonb
   WHERE beautician_id=p_owner AND appointment_id IN (SELECT id FROM public.appointments WHERE beautician_id=p_owner AND client_id=p_client);
 END IF;
 -- Retain money totals/IDs, not free-text names, health details or access links.
 PERFORM public.redact_client_erasure_columns('public.appointments',p_owner,p_client,
  '{"client_email":null,"client_notes":null,"beautician_notes":null,"cancellation_reason":null,"management_token":null,"stripe_payment_method_id":null}'::jsonb);
 UPDATE public.transactions SET description='Deleted client' WHERE beautician_id=p_owner AND
  (client_id=p_client OR appointment_id IN (SELECT id FROM public.appointments WHERE beautician_id=p_owner AND client_id=p_client));
 IF to_regclass('public.money_receipt_confirmations') IS NOT NULL THEN
  UPDATE public.money_receipt_confirmations SET original_transaction=(original_transaction-'description')||'{"description":"Deleted client"}'::jsonb
   WHERE beautician_id=p_owner AND transaction_id IN (SELECT id FROM public.transactions WHERE beautician_id=p_owner AND
    (client_id=p_client OR appointment_id IN (SELECT id FROM public.appointments WHERE beautician_id=p_owner AND client_id=p_client)));
 END IF;
 IF to_regclass('public.deleted_appointments') IS NOT NULL THEN
  UPDATE public.deleted_appointments SET row_snapshot='{}' WHERE beautician_id=p_owner AND client_id=p_client;
 END IF;
 IF to_regclass('public.consultation_responses') IS NOT NULL THEN
  PERFORM public.redact_client_erasure_columns('public.consultation_responses',p_owner,p_client,
   jsonb_build_object('answers',NULL,'signature_data',NULL,'form_snapshot',NULL,'booking_care',NULL,'form_url',NULL,'token',gen_random_uuid()::text,'expires_at',now(),'purged_at',now()));
 END IF;
 IF to_regclass('public.content_posts') IS NOT NULL THEN DELETE FROM public.content_posts WHERE beautician_id=p_owner AND id=ANY(post_ids); END IF;
 -- These rows are derived context, communication queues or treatment material.
 -- Keeping a client shell must not retain them through a never-fired FK cascade.
 FOREACH t IN ARRAY ARRAY['messages','client_intelligence','voice_metrics','outbound_sends','appointment_reminder_deliveries',
  'booking_conversations','booking_suggestions','client_portal_tokens','consultations','form_submissions','patch_tests',
  'photo_consents','rebook_reminders','follow_up_enrollments','waitlist','ai_actions'] LOOP
  IF to_regclass('public.'||t) IS NOT NULL THEN
   EXECUTE format('DELETE FROM public.%I WHERE beautician_id=$1 AND client_id=$2',t) USING p_owner,p_client;
  END IF;
 END LOOP;
 IF to_regclass('public.client_tag_assignments') IS NOT NULL THEN DELETE FROM public.client_tag_assignments WHERE client_id=p_client; END IF;
 IF to_regclass('public.reviews') IS NOT NULL THEN
  SELECT coalesce(jsonb_agg(jsonb_build_object('type','provider_review','platform',platform,'reference',external_id)),'[]') INTO items
   FROM public.reviews WHERE beautician_id=p_owner AND client_id=p_client AND external_id IS NOT NULL;
  UPDATE public.client_erasure_jobs SET review_items=review_items||items WHERE id=job.id;
  PERFORM public.redact_client_erasure_columns('public.reviews',p_owner,p_client,'{"comment":null,"response":null,"is_public":false}'::jsonb);
 END IF;
 -- Preserve financial records; invalidate unused payment links and their text.
 IF to_regclass('public.payment_links') IS NOT NULL THEN
  PERFORM public.redact_client_erasure_columns('public.payment_links',p_owner,p_client,jsonb_build_object('description','Deleted client','checkout_url',NULL,'expires_at',now()));
 END IF;
 IF to_regclass('public.loyalty_points') IS NOT NULL THEN
  PERFORM public.redact_client_erasure_columns('public.loyalty_points',p_owner,p_client,'{"reason":"Deleted client"}'::jsonb);
 END IF;
 -- Voice examples have no per-message provenance. Discard the derived profile
 -- and version its rebuild so a worker with pre-erasure history cannot restore it.
 UPDATE public.beauticians SET client_erasure_version=client_erasure_version+1 WHERE id=p_owner;
 IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='public.beauticians'::regclass AND attname='voice_profile' AND NOT attisdropped) THEN
  EXECUTE 'UPDATE public.beauticians SET voice_profile=NULL,voice_profile_updated_at=NULL WHERE id=$1' USING p_owner;
 END IF;
 PERFORM public.redact_client_erasure_columns('public.clients',p_owner,p_client,jsonb_build_object(
  'first_name','Deleted client','last_name',NULL,'email',NULL,'phone',NULL,'whatsapp_id',NULL,'instagram_id',NULL,'instagram_username',NULL,
  'notes',NULL,'preferences','{}'::jsonb,'life_events','{}'::jsonb,'communication_patterns','{}'::jsonb,'external_id',NULL,
  'stripe_customer_id',NULL,'date_of_birth',NULL,'tags','[]'::jsonb,'marketing_consent',false,'health_data_consent',false,
  'marketing_consent_at',NULL,'health_data_consent_at',NULL,'next_expected_visit',NULL,'messaging_autonomy','drafts',
  'deleted_at',now(),'archived_at',now(),'updated_at',now()));
 SELECT * INTO job FROM public.client_erasure_jobs WHERE id=job.id;
 RETURN job;
END $$;
REVOKE ALL ON FUNCTION public.begin_client_erasure(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.begin_client_erasure(uuid,uuid) TO service_role;

CREATE FUNCTION public.claim_client_erasure(p_id uuid,p_lease uuid)
RETURNS SETOF public.client_erasure_jobs LANGUAGE sql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 UPDATE public.client_erasure_jobs SET lease_token=p_lease,lease_until=now()+interval '10 minutes'
 WHERE id=p_id AND status='pending_storage' AND (lease_token IS NULL OR lease_until<now()) RETURNING *;
$$;
REVOKE ALL ON FUNCTION public.claim_client_erasure(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.claim_client_erasure(uuid,uuid) TO service_role;

CREATE FUNCTION public.finish_client_erasure_storage(p_id uuid,p_lease uuid,p_objects jsonb,p_review jsonb)
RETURNS public.client_erasure_jobs LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public,storage AS $$
DECLARE job public.client_erasure_jobs; versioned boolean;
BEGIN
 SELECT * INTO job FROM public.client_erasure_jobs WHERE id=p_id AND lease_token=p_lease AND status='pending_storage' FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Erasure claim unavailable' USING ERRCODE='23514'; END IF;
 IF jsonb_typeof(p_objects)<>'array' OR jsonb_typeof(p_review)<>'array' THEN RAISE EXCEPTION 'Invalid storage result'; END IF;
 -- A delete marker is not physical erasure when bucket versioning is on.
 -- Current production buckets are DISABLED; fail closed if that changes.
 IF EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='storage.buckets'::regclass AND attname='versioning_status' AND NOT attisdropped) THEN
  EXECUTE 'SELECT EXISTS(SELECT 1 FROM storage.buckets b JOIN jsonb_to_recordset($1) AS x(bucket text,key text) ON x.bucket=b.id WHERE upper(coalesce(b.versioning_status::text,''''))<>''DISABLED'')' INTO versioned USING p_objects;
  IF versioned THEN RAISE EXCEPTION 'Versioned attachment erasure needs operator review'; END IF;
 END IF;
 IF EXISTS(SELECT 1 FROM storage.objects o JOIN jsonb_to_recordset(p_objects) AS x(bucket text,key text)
   ON x.bucket=o.bucket_id AND x.key=o.name) THEN RAISE EXCEPTION 'Storage removal was not confirmed'; END IF;
 UPDATE public.client_erasure_jobs SET assets='[]',review_items=review_items||p_review,storage_verified=true,
  status=CASE WHEN jsonb_array_length(review_items||p_review)=0 THEN 'completed' ELSE 'needs_review' END,
  completed_at=CASE WHEN jsonb_array_length(review_items||p_review)=0 THEN now() ELSE NULL END,
  lease_token=NULL,lease_until=NULL WHERE id=p_id RETURNING * INTO job;
 RETURN job;
END $$;
REVOKE ALL ON FUNCTION public.finish_client_erasure_storage(uuid,uuid,jsonb,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.finish_client_erasure_storage(uuid,uuid,jsonb,jsonb) TO service_role;

CREATE FUNCTION public.reject_erased_client_material() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE erased timestamptz;
BEGIN
 IF NEW.client_id IS NULL THEN RETURN NEW; END IF;
 SELECT deleted_at INTO erased FROM public.clients WHERE id=NEW.client_id FOR UPDATE;
 IF erased IS NOT NULL THEN RAISE EXCEPTION 'Client data erasure has been requested' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reject_erased_client_material() FROM PUBLIC,anon,authenticated;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['messages','client_intelligence','voice_metrics','outbound_sends','appointment_reminder_deliveries',
  'booking_conversations','booking_suggestions','client_portal_tokens','consultations','form_submissions','patch_tests',
  'photo_consents','rebook_reminders','follow_up_enrollments','waitlist','ai_actions','content_posts'] LOOP
  IF to_regclass('public.'||t) IS NOT NULL THEN EXECUTE format('CREATE TRIGGER reject_erased_client_material BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.reject_erased_client_material()',t); END IF;
 END LOOP;
 CREATE TRIGGER reject_erased_client_booking BEFORE INSERT ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.reject_erased_client_material();
END $$;
-- Preserve legitimate financial updates but never restore copied personal data
-- from a worker which read the appointment before erasure committed.
CREATE FUNCTION public.redact_erased_client_record() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE erased timestamptz; patch jsonb;
BEGIN
 IF TG_TABLE_NAME='clients' THEN erased=OLD.deleted_at;
 ELSE
  SELECT c.deleted_at INTO erased FROM public.clients c WHERE c.beautician_id=NEW.beautician_id AND (
   c.id::text=to_jsonb(NEW)->>'client_id' OR c.id IN (SELECT a.client_id FROM public.appointments a
    WHERE a.beautician_id=NEW.beautician_id AND a.id::text=to_jsonb(NEW)->>'appointment_id')
   OR c.id IN (SELECT coalesce(tx.client_id,a.client_id) FROM public.transactions tx LEFT JOIN public.appointments a
    ON a.id=tx.appointment_id AND a.beautician_id=tx.beautician_id
    WHERE tx.beautician_id=NEW.beautician_id AND tx.id::text=to_jsonb(NEW)->>'transaction_id'))
   AND c.deleted_at IS NOT NULL LIMIT 1 FOR UPDATE;
 END IF;
 IF erased IS NULL THEN RETURN NEW; END IF;
 patch=CASE TG_TABLE_NAME
  WHEN 'appointments' THEN '{"client_email":null,"client_notes":null,"beautician_notes":null,"cancellation_reason":null,"management_token":null,"stripe_payment_method_id":null}'::jsonb
  WHEN 'transactions' THEN '{"description":"Deleted client"}'::jsonb
  WHEN 'completion_receipt_events' THEN jsonb_build_object('original_transaction',((to_jsonb(NEW)->'original_transaction')-'description')||'{"description":"Deleted client"}'::jsonb)
  WHEN 'money_receipt_confirmations' THEN jsonb_build_object('original_transaction',((to_jsonb(NEW)->'original_transaction')-'description')||'{"description":"Deleted client"}'::jsonb)
  WHEN 'loyalty_points' THEN '{"reason":"Deleted client"}'::jsonb
  WHEN 'deleted_appointments' THEN '{"row_snapshot":{}}'::jsonb
  WHEN 'payment_links' THEN jsonb_build_object('description','Deleted client','checkout_url',NULL,'expires_at',erased)
  WHEN 'reviews' THEN '{"comment":null,"response":null,"is_public":false}'::jsonb
  WHEN 'consultation_responses' THEN jsonb_build_object('answers',NULL,'signature_data',NULL,'form_snapshot',NULL,'booking_care',NULL,'form_url',NULL,'token',gen_random_uuid()::text,'expires_at',erased,'purged_at',erased)
  WHEN 'clients' THEN jsonb_build_object('first_name','Deleted client','last_name',NULL,'email',NULL,'phone',NULL,'whatsapp_id',NULL,'instagram_id',NULL,'instagram_username',NULL,'notes',NULL,'preferences','{}'::jsonb,'life_events','{}'::jsonb,'communication_patterns','{}'::jsonb,'external_id',NULL,'stripe_customer_id',NULL,'date_of_birth',NULL,'tags','[]'::jsonb,'marketing_consent',false,'health_data_consent',false,'marketing_consent_at',NULL,'health_data_consent_at',NULL,'next_expected_visit',NULL,'messaging_autonomy','drafts','deleted_at',erased,'archived_at',erased)
 END;
 NEW=jsonb_populate_record(NEW,patch);
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.redact_erased_client_record() FROM PUBLIC,anon,authenticated;
DO $$ DECLARE t text; BEGIN
 FOREACH t IN ARRAY ARRAY['appointments','transactions','deleted_appointments','payment_links','reviews','consultation_responses','completion_receipt_events','money_receipt_confirmations','loyalty_points'] LOOP
  IF to_regclass('public.'||t) IS NOT NULL THEN EXECUTE format('CREATE TRIGGER redact_erased_client_record BEFORE INSERT OR UPDATE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.redact_erased_client_record()',t); END IF;
 END LOOP;
 CREATE TRIGGER redact_erased_client_record BEFORE UPDATE ON public.clients FOR EACH ROW EXECUTE FUNCTION public.redact_erased_client_record();
END $$;
CREATE FUNCTION public.reject_erased_content_source() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE material jsonb;
BEGIN
 material=jsonb_build_array(to_jsonb(NEW)->'media',to_jsonb(NEW)->'history',to_jsonb(NEW)->'alternatives',
  to_jsonb(NEW)->'image_url',to_jsonb(NEW)->'before_url',to_jsonb(NEW)->'after_url');
 IF EXISTS(SELECT 1 FROM public.client_erasure_jobs j WHERE j.beautician_id=NEW.beautician_id AND
  (NEW.id=ANY(j.content_post_ids)
   OR EXISTS(SELECT 1 FROM unnest(j.content_post_ids) source_id WHERE strpos(material::text,'"'||source_id::text||'"')>0)
   OR EXISTS(SELECT 1 FROM public.client_erasure_asset_references(material) value
    WHERE encode(sha256(convert_to(value,'UTF8')),'hex')=ANY(j.asset_hashes)))) THEN
  RAISE EXCEPTION 'Content source was erased' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.reject_erased_content_source() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER reject_erased_content_source BEFORE INSERT OR UPDATE ON public.content_posts
FOR EACH ROW EXECUTE FUNCTION public.reject_erased_content_source();
NOTIFY pgrst,'reload schema';
COMMIT;
