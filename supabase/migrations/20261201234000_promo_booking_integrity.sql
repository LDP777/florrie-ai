BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.promo_codes ADD CONSTRAINT promo_percentage_valid CHECK(discount_type <> 'percentage' OR discount_value <= 100), ADD CONSTRAINT promo_dates_valid CHECK(valid_until>valid_from);
CREATE FUNCTION public.create_promo_booking(p_booking jsonb,p_total_cents integer)
RETURNS SETOF public.appointments LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE promo public.promo_codes%ROWTYPE; result public.appointments%ROWTYPE; amount integer; columns_sql text;
BEGIN
 IF p_booking->'discount_meta'->>'type' IS DISTINCT FROM 'promo' OR p_booking->>'package_redemption'='true' THEN RAISE EXCEPTION 'Promo booking required'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_booking) k WHERE k NOT IN (
 'beautician_id','client_id','treatment_id','starts_at','ends_at','duration_minutes','buffer_minutes','price_cents','deposit_cents','payment_type','client_notes','booked_via','payment_method','status','client_email','policy_snapshot','payment_expires_at','discount_meta','discount_cents','photo_consent','extra_treatment_ids')) THEN RAISE EXCEPTION 'Unsupported booking field'; END IF;
 SELECT * INTO promo FROM public.promo_codes WHERE id=(p_booking->'discount_meta'->>'promo_id')::uuid AND beautician_id=(p_booking->>'beautician_id')::uuid FOR UPDATE;
 IF NOT FOUND OR NOT promo.is_active OR promo.valid_from>now() OR promo.valid_until<now() OR (promo.max_uses IS NOT NULL AND promo.current_uses>=promo.max_uses) OR p_total_cents IS NULL OR p_total_cents<0 THEN RAISE EXCEPTION 'Promo unavailable'; END IF;
 amount := CASE WHEN promo.discount_type='percentage' THEN round(p_total_cents::numeric*promo.discount_value/100)::integer ELSE least(p_total_cents,promo.discount_value) END;
 IF (p_booking->>'discount_cents')::integer IS DISTINCT FROM amount OR p_booking->'discount_meta'->>'code' IS DISTINCT FROM promo.code THEN RAISE EXCEPTION 'Promo changed'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.clients WHERE id=(p_booking->>'client_id')::uuid AND beautician_id=promo.beautician_id)
 OR NOT EXISTS(SELECT 1 FROM public.treatments WHERE id=(p_booking->>'treatment_id')::uuid AND beautician_id=promo.beautician_id) THEN RAISE EXCEPTION 'Booking owner mismatch'; END IF;
 SELECT string_agg(format('%I',k),',') INTO columns_sql FROM jsonb_object_keys(p_booking) k;
 EXECUTE format('INSERT INTO public.appointments (%s) SELECT %s FROM jsonb_populate_record(NULL::public.appointments,$1) RETURNING *',columns_sql,columns_sql) INTO result USING p_booking;
 UPDATE public.promo_codes SET current_uses=current_uses+1 WHERE id=promo.id;
 RETURN NEXT result;
END $$;
REVOKE ALL ON FUNCTION public.create_promo_booking(jsonb,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_promo_booking(jsonb,integer) TO service_role;
-- A payment hold that never became a booking must not spend a limited code.
CREATE FUNCTION public.release_abandoned_booking_promo()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
BEGIN
 IF OLD.status='pending' AND OLD.discount_meta->>'type'='promo' THEN
  IF TG_OP='DELETE' OR NEW.status IN ('cancelled','cancelled_by_client','cancelled_by_beautician') THEN
   UPDATE public.promo_codes SET current_uses=greatest(0,current_uses-1) WHERE id=(OLD.discount_meta->>'promo_id')::uuid AND beautician_id=OLD.beautician_id;
   IF TG_OP='UPDATE' THEN NEW.discount_meta := NEW.discount_meta || '{"promo_released":true}'::jsonb; END IF;
  END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END $$;
REVOKE ALL ON FUNCTION public.release_abandoned_booking_promo() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER release_abandoned_booking_promo BEFORE UPDATE OF status OR DELETE ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.release_abandoned_booking_promo();
NOTIFY pgrst,'reload schema';
COMMIT;
