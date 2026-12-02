-- Read-only founder aggregates. No client prose, health data, media or credentials are returned.
-- Auth is intentionally column-granted: no password, token or metadata access.
GRANT SELECT(id,email,created_at,last_sign_in_at,deleted_at) ON auth.users TO service_role;

CREATE FUNCTION public.founder_analytics_scope(p_include_internal boolean DEFAULT false,p_auth_id uuid DEFAULT NULL)
RETURNS TABLE(auth_id uuid,salon_id uuid,business_name text,owner_name text,email text,created_at timestamptz,
 profile_created_at timestamptz,last_sign_in_at timestamptz,account_type text,is_internal boolean,
 subscription_status text,plan text,onboarding_complete boolean,currency text,
 stripe_customer_id text,subscription_stripe_id text,configuration jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT u.id,b.id,b.business_name,NULLIF(concat_ws(' ',b.first_name,b.last_name),''),u.email::text,u.created_at,b.created_at,u.last_sign_in_at,
  CASE WHEN b.id IS NULL THEN 'unassigned' WHEN b.owner_access_approved IS TRUE THEN 'artist' ELSE 'pending' END,
  coalesce(l.kind='internal',false),b.subscription_status,b.subscription_plan,
  (b.onboarding_completed_at IS NOT NULL),upper(coalesce(nullif(trim(b.currency),''),'UNKNOWN')),
  b.stripe_customer_id,b.subscription_stripe_id,
  jsonb_build_object(
   'business',coalesce(length(trim(b.business_name))>0,false),
   'hours',EXISTS(SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(b.working_hours)='object' THEN b.working_hours ELSE '{}'::jsonb END) h
    WHERE h.key IN('mon','tue','wed','thu','fri','sat','sun') AND h.value->>'start' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
    AND h.value->>'end' ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' AND h.value->>'start'<h.value->>'end'),
   'bookable',EXISTS(SELECT 1 FROM public.treatments t WHERE t.beautician_id=b.id AND t.is_active AND t.booking_enabled AND t.price_cents>0 AND t.duration_minutes>0),
   'booking_link',coalesce(length(b.booking_slug)>0,false),
   'clients',EXISTS(SELECT 1 FROM public.clients c WHERE c.beautician_id=b.id AND c.deleted_at IS NULL),
   'stripe',coalesce(b.stripe_onboarding_complete AND b.stripe_account_id IS NOT NULL,false),
   'whatsapp',coalesce(b.whatsapp_connected AND (b.whatsapp_phone_id IS NOT NULL OR b.twilio_wa_sender IS NOT NULL),false),
   'whatsapp_attention',coalesce(b.whatsapp_pending_activation OR b.whatsapp_retry_exhausted,false),
   'instagram',coalesce(b.instagram_page_id IS NOT NULL AND b.instagram_page_token IS NOT NULL AND (b.instagram_token_expires_at IS NULL OR b.instagram_token_expires_at>now()),false),
   'instagram_attention',coalesce(b.instagram_page_id IS NOT NULL AND (b.instagram_page_token IS NULL OR b.instagram_token_expires_at<=now()),false),
   'email',EXISTS(SELECT 1 FROM public.email_connections c WHERE c.beautician_id=b.id AND c.status='connected'),
   'email_attention',EXISTS(SELECT 1 FROM public.email_connections c WHERE c.beautician_id=b.id AND c.status<>'connected'),
   'calendar',coalesce(b.google_calendar_connected,false),
   'reviews',EXISTS(SELECT 1 FROM public.google_review_connections c WHERE c.beautician_id=b.id AND c.location_name IS NOT NULL AND c.tokens IS NOT NULL),
   'sms',coalesce(b.sms_enabled,false),'automatic_replies',coalesce(b.auto_reply_enabled,false),
   'ai_permission',EXISTS(SELECT 1 FROM public.ai_data_permissions a WHERE a.beautician_id=b.id AND a.granted),
   'forms',EXISTS(SELECT 1 FROM public.consultation_forms f WHERE f.beautician_id=b.id))
 FROM auth.users u LEFT JOIN public.beauticians b ON b.auth_id=u.id
 LEFT JOIN public.founder_account_labels l ON l.auth_user_id=u.id
 WHERE u.deleted_at IS NULL AND (p_auth_id IS NULL OR u.id=p_auth_id)
  AND (p_include_internal OR l.kind IS DISTINCT FROM 'internal');
$$;
REVOKE ALL ON FUNCTION public.founder_analytics_scope(boolean,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.founder_analytics_scope(boolean,uuid) TO service_role;

CREATE FUNCTION public.founder_analytics_events(p_start timestamptz,p_end timestamptz,p_include_internal boolean DEFAULT false,p_auth_id uuid DEFAULT NULL)
RETURNS TABLE(beautician_id uuid,occurred_at timestamptz,key text,feature text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 WITH owners AS MATERIALIZED (SELECT salon_id FROM public.founder_analytics_scope(p_include_internal,p_auth_id) WHERE salon_id IS NOT NULL)
 SELECT e.beautician_id,e.created_at,'appointments_created'::text,'bookings'::text FROM public.appointments e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.starts_at,'appointments_completed'::text,'bookings'::text FROM public.appointments e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.starts_at>=p_start AND e.starts_at<p_end AND (status='completed')
 UNION ALL
 SELECT e.beautician_id,e.cancelled_at,'appointments_cancelled'::text,'bookings'::text FROM public.appointments e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.cancelled_at>=p_start AND e.cancelled_at<p_end AND (status='cancelled')
 UNION ALL
 SELECT e.beautician_id,e.created_at,'messages_received'::text,'messaging'::text FROM public.messages e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (direction='inbound' AND is_junk IS NOT TRUE)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'messages_sent'::text,'messaging'::text FROM public.messages e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (direction='outbound' AND send_status IN('sent','delivered','read'))
 UNION ALL
 SELECT e.beautician_id,e.created_at,'messages_failed'::text,'messaging'::text FROM public.messages e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (direction='outbound' AND send_status='failed')
 UNION ALL
 SELECT e.beautician_id,e.created_at,'messages_unconfirmed'::text,'messaging'::text FROM public.messages e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (direction='outbound' AND coalesce(send_status,'') NOT IN('sent','delivered','read','failed'))
 UNION ALL
 SELECT e.beautician_id,e.created_at,'ai_actions'::text,'ai'::text FROM public.ai_actions e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (details->>'heartbeat' IS NULL OR details->>'heartbeat'='false')
 UNION ALL
 SELECT e.beautician_id,e.created_at,'content_created'::text,'content'::text FROM public.content_posts e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (deleted_at IS NULL)
 UNION ALL
 SELECT e.beautician_id,e.posted_at,'content_published'::text,'content'::text FROM public.content_posts e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.posted_at>=p_start AND e.posted_at<p_end AND (status='posted' AND deleted_at IS NULL)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'content_runs'::text,'content'::text FROM public.content_team_runs e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'voice_training'::text,'voice'::text FROM public.voice_metrics e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'courses_created'::text,'training'::text FROM public.courses e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'course_enrolments'::text,'training'::text FROM public.course_enrollments e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.paid_at,'vouchers_paid'::text,'vouchers'::text FROM public.gift_voucher_orders e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.paid_at>=p_start AND e.paid_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.paid_at,'memberships_paid'::text,'memberships'::text FROM public.membership_billing_invoices e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.paid_at>=p_start AND e.paid_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.sent_at,'aftercare_sent'::text,'aftercare'::text FROM public.aftercare_card_deliveries e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.sent_at>=p_start AND e.sent_at<p_end AND (true)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'clients_added'::text,'clients'::text FROM public.clients e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (deleted_at IS NULL)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'knowledge_added'::text,'knowledge'::text FROM public.knowledge_entries e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (is_active)
 UNION ALL
 SELECT e.beautician_id,e.created_at,'salon_reservations'::text,'salon'::text FROM public.salon_reservations e JOIN owners o ON o.salon_id=e.beautician_id WHERE e.created_at>=p_start AND e.created_at<p_end AND (true)
$$;
REVOKE ALL ON FUNCTION public.founder_analytics_events(timestamptz,timestamptz,boolean,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.founder_analytics_events(timestamptz,timestamptz,boolean,uuid) TO service_role;

CREATE FUNCTION public.founder_analytics_snapshot(p_start timestamptz,p_end timestamptz,p_now timestamptz,p_include_internal boolean DEFAULT false,p_auth_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb; previous_start timestamptz:=p_start-(p_end-p_start);
BEGIN
 IF p_start IS NULL OR p_end IS NULL OR p_now IS NULL OR p_start>=p_end OR p_end>p_now OR p_end-p_start>interval '366 days' THEN RAISE EXCEPTION 'Invalid founder reporting interval'; END IF;
 WITH scope AS MATERIALIZED (SELECT * FROM public.founder_analytics_scope(p_include_internal,p_auth_id)),
 artists AS MATERIALIZED (SELECT * FROM scope WHERE account_type='artist' OR (p_auth_id IS NOT NULL AND salon_id IS NOT NULL)),
 events AS MATERIALIZED (SELECT e.* FROM public.founder_analytics_events(least(previous_start,p_end-interval '12 weeks'),p_end,p_include_internal,p_auth_id) e JOIN artists a ON a.salon_id=e.beautician_id),
 metrics AS (SELECT key,count(*) FILTER(WHERE occurred_at>=p_start)::bigint AS value,
   count(*) FILTER(WHERE occurred_at>=previous_start AND occurred_at<p_start)::bigint AS previous
   FROM events GROUP BY key),
 feature_totals AS (SELECT feature AS key,count(*)::bigint AS events,count(DISTINCT beautician_id)::bigint AS accounts FROM events WHERE occurred_at>=p_start GROUP BY feature),
 dates AS (SELECT day::date AS date FROM generate_series((p_start AT TIME ZONE 'UTC')::date,((p_end-interval '1 microsecond') AT TIME ZONE 'UTC')::date,interval '1 day') day),
 daily_events AS (SELECT (occurred_at AT TIME ZONE 'UTC')::date AS date,count(DISTINCT beautician_id)::bigint AS active_accounts,
   count(*) FILTER(WHERE key='appointments_created')::bigint AS appointments_created,count(*) FILTER(WHERE key='messages_sent')::bigint AS messages_sent,
   count(*) FILTER(WHERE key='ai_actions')::bigint AS ai_actions,count(*) FILTER(WHERE key='content_published')::bigint AS content_published
   FROM events WHERE occurred_at>=p_start GROUP BY 1),
 daily_signups AS (SELECT (created_at AT TIME ZONE 'UTC')::date AS date,count(*)::bigint AS signups FROM scope WHERE created_at>=p_start AND created_at<p_end GROUP BY 1),
 daily AS (SELECT d.date,coalesce(s.signups,0) AS signups,coalesce(e.active_accounts,0) AS active_accounts,coalesce(e.appointments_created,0) AS appointments_created,
   coalesce(e.messages_sent,0) AS messages_sent,coalesce(e.ai_actions,0) AS ai_actions,coalesce(e.content_published,0) AS content_published FROM dates d LEFT JOIN daily_events e USING(date) LEFT JOIN daily_signups s USING(date)),
 config AS (SELECT key,count(*) FILTER(WHERE value='true'::jsonb)::bigint AS count FROM artists CROSS JOIN LATERAL jsonb_each(configuration) GROUP BY key),
 cohort_members AS (SELECT salon_id,profile_created_at,date_trunc('week',profile_created_at AT TIME ZONE 'UTC')::date AS cohort FROM artists WHERE profile_created_at>=(date_trunc('week',p_end AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')-interval '11 weeks' AND profile_created_at<p_end),
 cohort_periods AS (SELECT c.cohort,w.period,count(*)::bigint AS accounts,
   count(*) FILTER(WHERE c.profile_created_at+(w.period+1)*interval '7 days'<=p_end)::bigint AS eligible,
   count(*) FILTER(WHERE c.profile_created_at+(w.period+1)*interval '7 days'<=p_end AND EXISTS(SELECT 1 FROM events e WHERE e.beautician_id=c.salon_id AND e.occurred_at>=c.profile_created_at+w.period*interval '7 days' AND e.occurred_at<c.profile_created_at+(w.period+1)*interval '7 days'))::bigint AS active
   FROM cohort_members c CROSS JOIN (VALUES(0),(1),(2),(4)) w(period) GROUP BY c.cohort,w.period),
 cohorts AS (SELECT cohort,max(accounts) AS accounts,jsonb_agg(jsonb_build_object('period',period,'eligible',eligible,'active',active,'percentage',CASE WHEN eligible>0 THEN round(active*100.0/eligible,1) END) ORDER BY period) AS periods FROM cohort_periods GROUP BY cohort),
 -- Keep parity with money-reporting.reconcileTransactions: reconcile complete history
 -- before date filtering, and never collapse signed refunds/dispute reversals.
 money_candidates AS MATERIALIZED (
  SELECT t.*,a.currency FROM public.transactions t JOIN artists a ON a.salon_id=t.beautician_id
  WHERE t.status='completed' AND t.type IN('payment','deposit','full_payment','payment_link','no_show_fee','late_cancel_fee','tip','product_sale','refund')
   AND t.amount_cents IS NOT NULL AND abs(t.amount_cents::numeric)<=9007199254740991 AND t.created_at<=p_now
   AND NOT (lower(t.type) IN('payment','full_payment','payment_link') AND coalesce(t.stripe_payment_intent_id,'')='' AND coalesce(t.payment_method,'')='')
 ), money_intents AS (
  SELECT beautician_id,stripe_payment_intent_id,count(DISTINCT amount_cents)>1 OR count(DISTINCT appointment_id)>1 AS conflict,
   (array_agg(id ORDER BY created_at,id))[1] AS retained_id FROM money_candidates
  WHERE type<>'refund' AND amount_cents>0 AND coalesce(stripe_payment_intent_id,'')<>'' GROUP BY beautician_id,stripe_payment_intent_id
 ), money_received AS (
  SELECT t.* FROM money_candidates t LEFT JOIN money_intents i ON i.beautician_id=t.beautician_id AND i.stripe_payment_intent_id=t.stripe_payment_intent_id
  WHERE t.type='refund' OR t.amount_cents<=0 OR coalesce(t.stripe_payment_intent_id,'')='' OR (i.conflict=false AND i.retained_id=t.id)
 ), money AS (
  SELECT currency,coalesce(sum(amount_cents) FILTER(WHERE amount_cents>0),0)::bigint AS recorded_income_cents,
   coalesce(sum(-amount_cents::bigint) FILTER(WHERE amount_cents<0),0)::bigint AS refund_cents
  FROM money_received WHERE created_at>=p_start AND created_at<p_end GROUP BY currency
 ),
 queues AS (
SELECT 'owner_review'::text AS key,'Messages awaiting review'::text AS label,count(*)::bigint AS count,min(q.created_at) AS oldest_at,'pending'::text AS status FROM public.outbound_sends q JOIN artists a ON a.salon_id=q.beautician_id WHERE status='pending'
 UNION ALL
SELECT 'aftercare_review'::text AS key,'Aftercare deliveries needing review'::text AS label,count(*)::bigint AS count,min(q.created_at) AS oldest_at,'needs_review'::text AS status FROM public.aftercare_card_deliveries q JOIN artists a ON a.salon_id=q.beautician_id WHERE state='needs_review'
 UNION ALL
SELECT 'aftercare_due'::text AS key,'Aftercare deliveries due'::text AS label,count(*)::bigint AS count,min(q.due_at) AS oldest_at,'pending'::text AS status FROM public.aftercare_card_deliveries q JOIN artists a ON a.salon_id=q.beautician_id WHERE state IN('pending','sending') AND due_at<=p_now AND expires_at>p_now
 UNION ALL
SELECT 'membership_review'::text AS key,'Membership payments awaiting reconciliation'::text AS label,count(*)::bigint AS count,min(q.checked_at) AS oldest_at,'needs_review'::text AS status FROM public.membership_billing_enrolments q JOIN artists a ON a.salon_id=q.beautician_id WHERE reconcile_pending
 UNION ALL
SELECT 'voucher_review'::text AS key,'Voucher payments needing attention'::text AS label,count(*)::bigint AS count,min(q.created_at) AS oldest_at,'needs_review'::text AS status FROM public.gift_voucher_orders q JOIN artists a ON a.salon_id=q.beautician_id WHERE attention_reason IS NOT NULL OR refund_fee_status='needs_review'
 UNION ALL
SELECT 'content_preparation'::text AS key,'Content preparation awaiting work'::text AS label,count(*)::bigint AS count,min(q.created_at) AS oldest_at,'pending'::text AS status FROM public.content_preparations q JOIN artists a ON a.salon_id=q.beautician_id WHERE status IN('queued','pending','processing')
 UNION ALL
SELECT 'content_review'::text AS key,'Content posts needing review'::text AS label,count(*)::bigint AS count,min(q.created_at) AS oldest_at,'needs_review'::text AS status FROM public.content_posts q JOIN artists a ON a.salon_id=q.beautician_id WHERE status IN('failed','needs_review') OR publish_uncertain_since IS NOT NULL
 UNION ALL
SELECT 'client_erasure'::text AS key,'Client erasure cases needing review'::text AS label,count(*)::bigint AS count,min(q.requested_at) AS oldest_at,'needs_review'::text AS status FROM public.client_erasure_jobs q JOIN artists a ON a.salon_id=q.beautician_id WHERE status='needs_review'
 UNION ALL
SELECT 'voucher_delivery','Voucher deliveries needing review',count(*)::bigint,min(q.created_at),'needs_review' FROM public.gift_voucher_deliveries q JOIN public.gift_voucher_orders v ON v.id=q.order_id JOIN artists a ON a.salon_id=v.beautician_id WHERE q.status='needs_review'
 ), jobs AS (SELECT job_name AS key,replace(job_name,'-',' ') AS label,
   CASE WHEN consecutive_failures>0 THEN 'failed' WHEN last_success_at IS NULL THEN 'not_confirmed' WHEN last_started_at>last_success_at THEN 'running_or_unconfirmed' ELSE 'last_run_succeeded' END AS status,
   last_started_at,last_success_at,consecutive_failures FROM public.job_runs WHERE p_auth_id IS NULL)
 SELECT jsonb_build_object(
  'accounts',jsonb_build_object('total',(SELECT count(*) FROM scope),'approved',(SELECT count(*) FROM scope WHERE account_type='artist'),
   'unassigned',(SELECT count(*) FROM scope WHERE account_type='unassigned'),'pending_approval',(SELECT count(*) FROM scope WHERE account_type='pending'),
   'new',(SELECT count(*) FROM scope WHERE created_at>=p_start AND created_at<p_end),'previous_new',(SELECT count(*) FROM scope WHERE created_at>=previous_start AND created_at<p_start),
   'recorded_active',(SELECT count(DISTINCT beautician_id) FROM events WHERE occurred_at>=p_start),'previous_recorded_active',(SELECT count(DISTINCT beautician_id) FROM events WHERE occurred_at>=previous_start AND occurred_at<p_start),
   'onboarded',(SELECT count(*) FROM artists WHERE onboarding_complete)),
  'excluded_internal',(SELECT count(*) FROM auth.users u JOIN public.founder_account_labels l ON l.auth_user_id=u.id WHERE u.deleted_at IS NULL AND l.kind='internal' AND (p_auth_id IS NULL OR u.id=p_auth_id)),
  'unlabelled',(SELECT count(*) FROM scope s WHERE NOT EXISTS(SELECT 1 FROM public.founder_account_labels l WHERE l.auth_user_id=s.auth_id)),
  'metrics',coalesce((SELECT jsonb_agg(to_jsonb(m) ORDER BY key) FROM metrics m),'[]'::jsonb),
  'features',coalesce((SELECT jsonb_agg(to_jsonb(f) ORDER BY key) FROM feature_totals f),'[]'::jsonb),
  'daily',coalesce((SELECT jsonb_agg(to_jsonb(d) ORDER BY date) FROM daily d),'[]'::jsonb),
  'configuration',coalesce((SELECT jsonb_object_agg(key,count) FROM config),'{}'::jsonb),'eligible_profiles',(SELECT count(*) FROM artists),
  'cohorts',coalesce((SELECT jsonb_agg(to_jsonb(c) ORDER BY cohort) FROM cohorts c),'[]'::jsonb),
  'salon_volume',coalesce((SELECT jsonb_agg(to_jsonb(m)||jsonb_build_object('net_cents',recorded_income_cents-refund_cents) ORDER BY currency) FROM money m),'[]'::jsonb),
  'queues',coalesce((SELECT jsonb_agg(to_jsonb(q) ORDER BY key) FROM queues q),'[]'::jsonb),
  'jobs',coalesce((SELECT jsonb_agg(to_jsonb(j) ORDER BY key) FROM jobs j),'[]'::jsonb),
  'billing_refs',coalesce((SELECT jsonb_agg(jsonb_build_object('auth_id',auth_id,'salon_id',salon_id,'customer_id',stripe_customer_id,'subscription_id',subscription_stripe_id) ORDER BY auth_id) FROM scope WHERE salon_id IS NOT NULL AND (stripe_customer_id IS NOT NULL OR subscription_stripe_id IS NOT NULL)),'[]'::jsonb),
  'activity',coalesce((SELECT jsonb_agg(jsonb_build_object('key',key,'count',count,'at',at) ORDER BY at DESC) FROM (SELECT key,count(*) AS count,max(occurred_at) AS at FROM events WHERE occurred_at>=p_start GROUP BY key) x),'[]'::jsonb)
 ) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.founder_analytics_snapshot(timestamptz,timestamptz,timestamptz,boolean,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.founder_analytics_snapshot(timestamptz,timestamptz,timestamptz,boolean,uuid) TO service_role;

-- Directory last activity uses per-source MAX for page owners, not lifetime event materialization.
CREATE FUNCTION public.founder_analytics_last_activity(p_salon_id uuid,p_now timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SECURITY INVOKER SET search_path='' AS $$
 SELECT max(at) FROM (
 SELECT max(e.created_at) AS at FROM public.appointments e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (true)
 UNION ALL
 SELECT max(e.starts_at) AS at FROM public.appointments e WHERE e.beautician_id=p_salon_id AND e.starts_at<p_now AND (status='completed')
 UNION ALL
 SELECT max(e.cancelled_at) AS at FROM public.appointments e WHERE e.beautician_id=p_salon_id AND e.cancelled_at<p_now AND (status='cancelled')
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.messages e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (direction='inbound' AND is_junk IS NOT TRUE)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.messages e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (direction='outbound' AND send_status IN('sent','delivered','read'))
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.messages e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (direction='outbound' AND send_status='failed')
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.messages e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (direction='outbound' AND coalesce(send_status,'') NOT IN('sent','delivered','read','failed'))
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.ai_actions e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (details->>'heartbeat' IS NULL OR details->>'heartbeat'='false')
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.content_posts e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (deleted_at IS NULL)
 UNION ALL
 SELECT max(e.posted_at) AS at FROM public.content_posts e WHERE e.beautician_id=p_salon_id AND e.posted_at<p_now AND (status='posted' AND deleted_at IS NULL)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.content_team_runs e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (true)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.voice_metrics e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (true)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.courses e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (true)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.course_enrollments e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (true)
 UNION ALL
 SELECT max(e.paid_at) AS at FROM public.gift_voucher_orders e WHERE e.beautician_id=p_salon_id AND e.paid_at<p_now AND (true)
 UNION ALL
 SELECT max(e.paid_at) AS at FROM public.membership_billing_invoices e WHERE e.beautician_id=p_salon_id AND e.paid_at<p_now AND (true)
 UNION ALL
 SELECT max(e.sent_at) AS at FROM public.aftercare_card_deliveries e WHERE e.beautician_id=p_salon_id AND e.sent_at<p_now AND (true)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.clients e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (deleted_at IS NULL)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.knowledge_entries e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (is_active)
 UNION ALL
 SELECT max(e.created_at) AS at FROM public.salon_reservations e WHERE e.beautician_id=p_salon_id AND e.created_at<p_now AND (true)
 ) sources WHERE p_salon_id IS NOT NULL;
$$;
REVOKE ALL ON FUNCTION public.founder_analytics_last_activity(uuid,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.founder_analytics_last_activity(uuid,timestamptz) TO service_role;

CREATE FUNCTION public.founder_analytics_accounts(p_start timestamptz,p_end timestamptz,p_now timestamptz,p_include_internal boolean DEFAULT false,p_search text DEFAULT '',p_status text DEFAULT 'all',p_page integer DEFAULT 1,p_limit integer DEFAULT 25,p_auth_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
 IF p_start IS NULL OR p_end IS NULL OR p_now IS NULL OR p_start>=p_end OR p_end>p_now OR p_end-p_start>interval '366 days' OR p_page<1 OR p_limit<1 OR p_limit>10000 OR length(p_search)>200
  OR p_status NOT IN('all','approved','pending','unassigned','active','inactive','trial','past_due') THEN RAISE EXCEPTION 'Invalid founder directory query'; END IF;
 WITH scope AS MATERIALIZED(SELECT * FROM public.founder_analytics_scope(p_include_internal,p_auth_id)),
 events AS MATERIALIZED(SELECT * FROM public.founder_analytics_events(p_start,p_end,p_include_internal,p_auth_id)),
 counts AS (SELECT beautician_id,
   count(*) FILTER(WHERE occurred_at>=p_start AND occurred_at<p_end AND key='appointments_created')::bigint AS bookings,
   count(*) FILTER(WHERE occurred_at>=p_start AND occurred_at<p_end AND key IN('messages_received','messages_sent','messages_failed','messages_unconfirmed'))::bigint AS messages,
   count(*) FILTER(WHERE occurred_at>=p_start AND occurred_at<p_end AND key='ai_actions')::bigint AS ai_actions,
   count(*) FILTER(WHERE occurred_at>=p_start AND occurred_at<p_end AND key='content_created')::bigint AS content_posts,
   count(*) FILTER(WHERE occurred_at>=p_start AND occurred_at<p_end)::bigint AS interval_events FROM events GROUP BY beautician_id),
 items AS (SELECT s.auth_id,s.salon_id,s.business_name,s.owner_name,s.email,s.created_at,s.last_sign_in_at,s.account_type,s.is_internal,s.subscription_status,s.plan,s.onboarding_complete,
  jsonb_build_object('bookings',coalesce(c.bookings,0),'messages',coalesce(c.messages,0),'ai_actions',coalesce(c.ai_actions,0),'content_posts',coalesce(c.content_posts,0),
   'clients',(SELECT count(*) FROM public.clients x WHERE x.beautician_id=s.salon_id AND x.deleted_at IS NULL)) AS counts
  FROM scope s LEFT JOIN counts c ON c.beautician_id=s.salon_id
  WHERE (coalesce(p_search,'')='' OR position(lower(p_search) in lower(coalesce(s.email,'')||' '||coalesce(s.business_name,'')||' '||coalesce(s.owner_name,'')))>0)
   AND (p_status='all' OR (p_status='approved' AND s.account_type='artist') OR (p_status='pending' AND s.account_type='pending') OR (p_status='unassigned' AND s.account_type='unassigned')
    OR (p_status='active' AND s.account_type='artist' AND coalesce(c.interval_events,0)>0) OR (p_status='inactive' AND s.account_type='artist' AND coalesce(c.interval_events,0)=0)
    OR (p_status='trial' AND s.subscription_status IN('trial','trialing')) OR (p_status='past_due' AND s.subscription_status='past_due'))),
 page AS(SELECT * FROM items ORDER BY created_at DESC NULLS LAST,auth_id LIMIT p_limit OFFSET (p_page::bigint-1)*p_limit)
 SELECT jsonb_build_object('items',coalesce((SELECT jsonb_agg(to_jsonb(p)||jsonb_build_object('last_recorded_activity_at',CASE WHEN p.salon_id IS NOT NULL THEN public.founder_analytics_last_activity(p.salon_id,p_now) END) ORDER BY created_at DESC NULLS LAST,auth_id) FROM page p),'[]'::jsonb),'total',(SELECT count(*) FROM items),'page',p_page,'limit',p_limit) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.founder_analytics_accounts(timestamptz,timestamptz,timestamptz,boolean,text,text,integer,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.founder_analytics_accounts(timestamptz,timestamptz,timestamptz,boolean,text,text,integer,integer,uuid) TO service_role;
