BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.gift_vouchers
 ADD COLUMN type text NOT NULL DEFAULT 'amount' CHECK(type IN ('amount','treatment')),
 ADD COLUMN treatment_id uuid REFERENCES public.treatments(id) ON DELETE SET NULL,
 ADD COLUMN treatment_name text,
 ADD CONSTRAINT gift_voucher_valid_balance CHECK(amount_cents > 0 AND remaining_cents BETWEEN 0 AND amount_cents);
CREATE UNIQUE INDEX gift_vouchers_owner_code_unique ON public.gift_vouchers(beautician_id, upper(trim(code)));
CREATE INDEX gift_vouchers_treatment ON public.gift_vouchers(treatment_id) WHERE treatment_id IS NOT NULL;
-- Value changes use the server's locked operations. Owners can still read their vouchers.
REVOKE INSERT, UPDATE, DELETE ON public.gift_vouchers FROM authenticated, anon;
GRANT SELECT ON public.gift_vouchers TO authenticated;
GRANT ALL ON public.gift_vouchers TO service_role;
CREATE TABLE public.gift_voucher_redemptions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 voucher_id uuid NOT NULL REFERENCES public.gift_vouchers(id) ON DELETE CASCADE,
 appointment_id uuid REFERENCES public.appointments(id) ON DELETE SET NULL,
 request_id uuid NOT NULL,
 amount_cents integer NOT NULL CHECK(amount_cents > 0),
 restored_cents integer NOT NULL DEFAULT 0 CHECK(restored_cents BETWEEN 0 AND amount_cents),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(beautician_id,request_id)
);
CREATE INDEX gift_voucher_redemptions_voucher ON public.gift_voucher_redemptions(voucher_id);
CREATE UNIQUE INDEX gift_voucher_redemptions_appointment ON public.gift_voucher_redemptions(appointment_id) WHERE appointment_id IS NOT NULL;
ALTER TABLE public.gift_voucher_redemptions ENABLE ROW LEVEL SECURITY;
CREATE POLICY gift_voucher_redemptions_read_owner ON public.gift_voucher_redemptions FOR SELECT TO authenticated
 USING(beautician_id IN (SELECT id FROM public.beauticians WHERE auth_id=(SELECT auth.uid())));
REVOKE ALL ON public.gift_voucher_redemptions FROM PUBLIC,anon,authenticated;
GRANT SELECT ON public.gift_voucher_redemptions TO authenticated;
GRANT ALL ON public.gift_voucher_redemptions TO service_role;

CREATE FUNCTION public.redeem_gift_voucher(p_owner uuid,p_id uuid,p_amount integer,p_expected integer,p_request uuid)
RETURNS SETOF public.gift_vouchers LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v public.gift_vouchers%ROWTYPE; previous public.gift_voucher_redemptions%ROWTYPE;
BEGIN
 SELECT * INTO v FROM public.gift_vouchers WHERE id=p_id AND beautician_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Voucher unavailable'; END IF;
 SELECT * INTO previous FROM public.gift_voucher_redemptions WHERE beautician_id=p_owner AND request_id=p_request;
 IF FOUND THEN
   IF previous.voucher_id IS DISTINCT FROM p_id OR previous.amount_cents IS DISTINCT FROM p_amount THEN RAISE EXCEPTION 'Redemption changed'; END IF;
   RETURN NEXT v; RETURN;
 END IF;
 IF v.status <> 'active' OR v.expires_at <= now() OR p_amount IS NULL OR p_amount <= 0
    OR p_request IS NULL OR p_expected IS DISTINCT FROM v.remaining_cents OR p_amount > v.remaining_cents THEN RAISE EXCEPTION 'Voucher balance changed'; END IF;
 UPDATE public.gift_vouchers SET remaining_cents=remaining_cents-p_amount,
 status=CASE WHEN remaining_cents=p_amount THEN 'redeemed' ELSE 'active' END,
 redeemed_at=CASE WHEN remaining_cents=p_amount THEN now() ELSE NULL END WHERE id=v.id RETURNING * INTO v;
 INSERT INTO public.gift_voucher_redemptions(beautician_id,voucher_id,request_id,amount_cents) VALUES(p_owner,p_id,p_request,p_amount);
 RETURN NEXT v;
END $$;
REVOKE ALL ON FUNCTION public.redeem_gift_voucher(uuid,uuid,integer,integer,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.redeem_gift_voucher(uuid,uuid,integer,integer,uuid) TO service_role;

CREATE FUNCTION public.create_voucher_booking(p_booking jsonb,p_total_cents integer)
RETURNS SETOF public.appointments LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE v public.gift_vouchers%ROWTYPE; result public.appointments%ROWTYPE; amount integer; columns_sql text;
BEGIN
 IF p_booking->'discount_meta'->>'type' IS DISTINCT FROM 'voucher' OR p_booking->>'package_redemption'='true' THEN RAISE EXCEPTION 'Voucher booking required'; END IF;
 IF EXISTS(SELECT 1 FROM jsonb_object_keys(p_booking) k WHERE k NOT IN (
 'beautician_id','client_id','treatment_id','starts_at','ends_at','duration_minutes','buffer_minutes','price_cents','deposit_cents','payment_type','client_notes','booked_via','payment_method','status','client_email','policy_snapshot','payment_expires_at','discount_meta','discount_cents','photo_consent','extra_treatment_ids')) THEN RAISE EXCEPTION 'Unsupported booking field'; END IF;
 amount := (p_booking->>'discount_cents')::integer;
 SELECT * INTO v FROM public.gift_vouchers WHERE id=(p_booking->'discount_meta'->>'voucher_id')::uuid AND beautician_id=(p_booking->>'beautician_id')::uuid FOR UPDATE;
 IF NOT FOUND OR v.status <> 'active' OR v.expires_at <= now() OR amount IS NULL OR amount <= 0 OR amount > v.remaining_cents
    OR p_total_cents IS NULL OR amount > p_total_cents OR p_booking->'discount_meta'->>'code' IS DISTINCT FROM v.code THEN RAISE EXCEPTION 'Voucher unavailable'; END IF;
 IF NOT EXISTS(SELECT 1 FROM public.clients WHERE id=(p_booking->>'client_id')::uuid AND beautician_id=v.beautician_id)
 OR NOT EXISTS(SELECT 1 FROM public.treatments WHERE id=(p_booking->>'treatment_id')::uuid AND beautician_id=v.beautician_id) THEN RAISE EXCEPTION 'Booking owner mismatch'; END IF;
 IF v.type='treatment' AND (v.treatment_id IS NULL OR NOT (v.treatment_id=(p_booking->>'treatment_id')::uuid OR coalesce(p_booking->'extra_treatment_ids','[]') ? v.treatment_id::text)) THEN RAISE EXCEPTION 'Voucher treatment not covered'; END IF;
 SELECT string_agg(format('%I',k),',') INTO columns_sql FROM jsonb_object_keys(p_booking) k;
 EXECUTE format('INSERT INTO public.appointments (%s) SELECT %s FROM jsonb_populate_record(NULL::public.appointments,$1) RETURNING *',columns_sql,columns_sql) INTO result USING p_booking;
 UPDATE public.gift_vouchers SET remaining_cents=remaining_cents-amount,
 status=CASE WHEN remaining_cents=amount THEN 'redeemed' ELSE 'active' END,
 redeemed_at=CASE WHEN remaining_cents=amount THEN now() ELSE NULL END WHERE id=v.id;
 INSERT INTO public.gift_voucher_redemptions(beautician_id,voucher_id,appointment_id,request_id,amount_cents) VALUES(v.beautician_id,v.id,result.id,result.id,amount);
 RETURN NEXT result;
END $$;
REVOKE ALL ON FUNCTION public.create_voucher_booking(jsonb,integer) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.create_voucher_booking(jsonb,integer) TO service_role;

-- Release credit for abandoned payment holds and free cancellations. For an
-- agreed late fee, retain no more voucher credit than that fee. Never re-open
-- a voucher the owner has cancelled, or extend its expiry.
CREATE FUNCTION public.restore_cancelled_booking_voucher()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path='' AS $$
DECLARE r public.gift_voucher_redemptions%ROWTYPE; restore integer; retain integer := 0; pol jsonb; pct numeric; paid integer; legacy integer; has_upfront boolean;
BEGIN
 IF TG_OP='UPDATE' THEN
   IF NEW.status NOT IN ('cancelled','cancelled_by_client','cancelled_by_beautician') OR OLD.status IN ('cancelled','cancelled_by_client','cancelled_by_beautician') THEN RETURN NEW; END IF;
 ELSE
   IF OLD.status <> 'pending' THEN RETURN OLD; END IF;
 END IF;
 SELECT * INTO r FROM public.gift_voucher_redemptions WHERE appointment_id=OLD.id AND beautician_id=OLD.beautician_id FOR UPDATE;
 IF NOT FOUND THEN IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF; END IF;
 IF TG_OP='UPDATE' AND OLD.status <> 'pending' AND coalesce(NEW.late_cancel_charged,false) THEN
   SELECT coalesce(OLD.policy_snapshot,b.booking_policy,'{}'::jsonb) INTO pol FROM public.beauticians b WHERE b.id=OLD.beautician_id;
   pct := CASE WHEN coalesce(pol->>'late_cancel_charge_percent','') ~ '^[0-9]+(\.[0-9]+)?$' THEN least(100,(pol->>'late_cancel_charge_percent')::numeric) ELSE 100 END;
   -- Count actual cash/card/transfer once, including refunds. Completion-only
   -- assumptions and tips cannot use up a client's voucher cancellation credit.
   SELECT coalesce(sum(amount),0)::integer, coalesce(bool_or(upfront),false) INTO paid,has_upfront FROM (
     SELECT max(t.amount_cents) AS amount, bool_or(t.type IN ('deposit','full_payment','payment_link')) AS upfront
     FROM public.transactions t WHERE t.appointment_id=OLD.id AND t.beautician_id=OLD.beautician_id AND t.status='completed'
      AND (t.type='deposit' OR (t.type IN ('payment','full_payment','payment_link') AND t.payment_method IS DISTINCT FROM 'completion_unpaid' AND (t.stripe_payment_intent_id IS NOT NULL OR t.payment_method IS NOT NULL)))
     GROUP BY coalesce(t.stripe_payment_intent_id,t.id::text)
     UNION ALL
     SELECT t.amount_cents,false FROM public.transactions t WHERE t.appointment_id=OLD.id AND t.beautician_id=OLD.beautician_id AND t.status='completed' AND t.type='refund'
   ) receipts;
   legacy := CASE WHEN coalesce(OLD.deposit_paid,false) AND OLD.deposit_status IS DISTINCT FROM 'refunded' THEN
     CASE WHEN OLD.payment_type='full' THEN greatest(0,OLD.price_cents-coalesce((OLD.discount_meta->>'treatment_discount_cents')::integer,OLD.discount_cents,0))
     ELSE coalesce(nullif(OLD.deposit_amount_cents,0),OLD.deposit_cents,0) END ELSE 0 END;
   IF NOT has_upfront THEN paid := paid+legacy; END IF;
   retain := least(r.amount_cents,greatest(0,round(greatest(0,OLD.price_cents)*pct/100)::integer - greatest(0,paid)));
 END IF;
 restore := greatest(0,r.amount_cents-r.restored_cents-retain);
 IF restore > 0 THEN
   UPDATE public.gift_vouchers SET remaining_cents=remaining_cents+restore,
    status=CASE WHEN status='redeemed' THEN 'active' ELSE status END, redeemed_at=NULL
    WHERE id=r.voucher_id AND beautician_id=r.beautician_id;
   UPDATE public.gift_voucher_redemptions SET restored_cents=restored_cents+restore WHERE id=r.id;
 END IF;
 IF TG_OP='UPDATE' THEN
   NEW.discount_meta := NEW.discount_meta || jsonb_build_object('voucher_restored_cents',r.restored_cents+restore);
   RETURN NEW;
 END IF;
 RETURN OLD;
END $$;
REVOKE ALL ON FUNCTION public.restore_cancelled_booking_voucher() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER restore_cancelled_booking_voucher BEFORE UPDATE OF status OR DELETE ON public.appointments FOR EACH ROW EXECUTE FUNCTION public.restore_cancelled_booking_voucher();
NOTIFY pgrst,'reload schema';
COMMIT;
