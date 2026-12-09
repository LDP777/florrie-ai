-- Count distinct conversations, including historical ones, without reading
-- message bodies. Raw identifiers and free-form reasons never leave SQL.
CREATE OR REPLACE FUNCTION public.founder_reply_signals(
  p_start timestamptz, p_end timestamptz, p_now timestamptz, p_include_internal boolean DEFAULT false
) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path='' AS $$
DECLARE result jsonb;
BEGIN
  IF p_start IS NULL OR p_end IS NULL OR p_now IS NULL OR p_start >= p_end
     OR p_end > p_now OR p_end - p_start > interval '366 days' THEN
    RAISE EXCEPTION 'Invalid reporting interval';
  END IF;
  WITH artists AS (
    SELECT salon_id FROM public.founder_analytics_scope(coalesce(p_include_internal,false),null)
    WHERE account_type='artist'
  ), turns AS (
    SELECT m.beautician_id,m.client_id,m.channel,m.created_at,m.direction,m.authored_by,
      m.escalated,m.escalated_reason,m.send_status,m.ai_intent,m.digital_employee,
      lag(m.created_at) OVER thread AS previous_at,
      lag(m.direction='outbound' AND m.authored_by='ai' AND m.digital_employee='front_desk'
          AND coalesce(m.send_status,'sent') IN ('sent','delivered','read')) OVER thread AS after_reply
    FROM public.messages m JOIN artists a ON a.salon_id=m.beautician_id
    WHERE m.client_id IS NOT NULL AND m.is_junk IS NOT TRUE
      AND m.created_at >= p_start - (p_end-p_start) - interval '24 hours' AND m.created_at < p_end
      AND (m.direction='inbound' OR m.authored_by IN ('human','ai','ai_edited'))
    WINDOW thread AS (PARTITION BY m.beautician_id,m.client_id,m.channel ORDER BY m.created_at,m.id)
  ), signals AS (
    SELECT DISTINCT beautician_id,client_id,channel,created_at >= p_start AS current_period,signal
    FROM turns CROSS JOIN LATERAL unnest(ARRAY[
      CASE WHEN direction='inbound' AND escalated AND escalated_reason IN
        ('booking_link_stuck','appointment_change:manage_link_unavailable','appointment_change:booking_not_found','appointment_change:booking_unclear')
        THEN 'booking_link' END,
      CASE WHEN direction='inbound' AND escalated AND after_reply AND created_at <= previous_at + interval '24 hours'
        THEN CASE WHEN ai_intent IN ('booking_request','availability_check','booking_lookup','reschedule','cancellation')
          THEN 'booking_follow_up' ELSE 'other_follow_up' END END,
      CASE WHEN direction='outbound' AND authored_by='ai_edited' AND coalesce(send_status,'sent') IN ('sent','delivered','read')
        THEN 'artist_edit' END,
      CASE WHEN (direction='outbound' AND authored_by='ai' AND send_status IN ('failed','undelivered'))
         OR (direction='inbound' AND escalated_reason IN ('delivery_unverified','appointment_change:delivery_failed'))
        THEN 'delivery' END
    ]) AS codes(signal)
    WHERE created_at >= p_start - (p_end-p_start) AND signal IS NOT NULL
  ), totals AS (
    SELECT signal, count(*) FILTER (WHERE current_period) AS current_count,
      count(*) FILTER (WHERE NOT current_period) AS previous_count FROM signals GROUP BY signal
  )
  SELECT coalesce(jsonb_object_agg(signal,jsonb_build_object('current',current_count,'previous',previous_count)), '{}'::jsonb)
    INTO result FROM totals;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.founder_reply_signals(timestamptz,timestamptz,timestamptz,boolean) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.founder_reply_signals(timestamptz,timestamptz,timestamptz,boolean) TO service_role;
