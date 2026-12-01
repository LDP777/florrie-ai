BEGIN;

-- The appointment's paid-deposit flag can describe the SAME card receipt as a
-- legacy full_payment row. Match the actual booking payment intent so that
-- credit is deducted once, without ignoring separate cash/bank deposits.
CREATE OR REPLACE FUNCTION public.completion_receipt_credits(p_owner uuid,p_appointment uuid)
RETURNS TABLE(paid_deposit bigint,paid_balance bigint,booking_overlap bigint)
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path=public,pg_temp AS $$
  SELECT coalesce(sum(actual.amount_cents) FILTER (WHERE actual.type='deposit'),0)::bigint,
         coalesce(sum(actual.amount_cents) FILTER (WHERE actual.type<>'deposit'),0)::bigint,
         coalesce(sum(actual.amount_cents) FILTER (WHERE actual.type<>'deposit'
           AND actual.stripe_payment_intent_id=appt.stripe_payment_intent_id),0)::bigint
  FROM public.appointments appt
  LEFT JOIN LATERAL (
    SELECT DISTINCT ON (coalesce(t.stripe_payment_intent_id,t.id::text))
      t.type,t.amount_cents,t.stripe_payment_intent_id
    FROM public.transactions t
    WHERE t.appointment_id=appt.id AND t.beautician_id=p_owner AND t.status='completed'
      AND t.type IN ('deposit','payment','full_payment','payment_link') AND t.amount_cents>0
      AND (t.payment_method IS NOT NULL OR t.stripe_payment_intent_id IS NOT NULL)
      AND coalesce(t.payment_method,'') NOT IN ('completion_record','completion_unpaid')
    ORDER BY coalesce(t.stripe_payment_intent_id,t.id::text),t.created_at,t.id
  ) actual ON true
  WHERE appt.id=p_appointment AND appt.beautician_id=p_owner;
$$;
REVOKE ALL ON FUNCTION public.completion_receipt_credits(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.completion_receipt_credits(uuid,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.record_completion_receipt(p_owner uuid, p_appointment uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE
  appt public.appointments%ROWTYPE;
  tx public.transactions%ROWTYPE;
  old_tx public.transactions%ROWTYPE;
  owner_tz text;
  enabled boolean;
  due_cents bigint;
  paid_deposit bigint;
  paid_balance bigint;
  booking_overlap bigint;
  receipt_at timestamptz;
  receipt_day date;
  year_start integer;
BEGIN
  SELECT completion_receipts_enabled, coalesce(timezone,'Europe/London') INTO enabled, owner_tz
    FROM public.beauticians WHERE id=p_owner;
  IF enabled IS DISTINCT FROM true THEN RETURN NULL; END IF;
  SELECT * INTO appt FROM public.appointments WHERE id=p_appointment AND beautician_id=p_owner FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Appointment not found' USING ERRCODE='P0002'; END IF;
  IF appt.status <> 'completed' OR appt.starts_at IS NULL OR
     appt.starts_at > ((now() AT TIME ZONE owner_tz) AT TIME ZONE 'UTC') THEN RETURN NULL; END IF;
  SELECT * INTO tx FROM public.transactions WHERE appointment_id=appt.id
    AND payment_method IN ('completion_record','completion_unpaid') AND type='payment' FOR UPDATE;
  IF FOUND THEN RETURN to_jsonb(tx); END IF;

  -- Count each successful provider receipt once. Refunds stay separate; a
  -- refund must never cause the same payment to be generated again.
  IF EXISTS (SELECT 1 FROM public.transactions WHERE appointment_id=appt.id AND
    type IN ('deposit','payment','full_payment','payment_link') AND status='pending' AND stripe_payment_intent_id IS NOT NULL)
    THEN RETURN NULL; END IF;
  SELECT credits.paid_deposit,credits.paid_balance,credits.booking_overlap
    INTO paid_deposit,paid_balance,booking_overlap
    FROM public.completion_receipt_credits(p_owner,p_appointment) credits;
  due_cents := greatest(0, coalesce(appt.price_cents,0)
    + coalesce((SELECT sum(price_cents) FROM public.appointment_add_ons WHERE appointment_id=appt.id),0)
    - coalesce(appt.discount_cents,0)
    - greatest(paid_deposit,greatest(0,(CASE WHEN appt.deposit_paid THEN coalesce(appt.deposit_cents,0) ELSE 0 END)-booking_overlap))
    - paid_balance);
  IF appt.package_redemption IS TRUE THEN due_cents := 0; END IF;
  -- A full-payment booking without its provider receipt is for reconciliation,
  -- not an extra receipt on completion.
  IF appt.payment_type='full' AND paid_balance=0 THEN RETURN NULL; END IF;
  receipt_at := least(now(), (coalesce(appt.ends_at,appt.starts_at) AT TIME ZONE 'UTC') AT TIME ZONE owner_tz);
  receipt_day := (receipt_at AT TIME ZONE owner_tz)::date;
  year_start := extract(year FROM receipt_day)::integer - CASE WHEN to_char(receipt_day,'MM-DD')<'04-06' THEN 1 ELSE 0 END;

  -- Preserve the original record before converting it. Surplus legacy guesses
  -- are removed only after retaining their audit copy; actual receipts survive.
  FOR old_tx IN SELECT * FROM public.transactions WHERE appointment_id=appt.id AND beautician_id=p_owner
    AND type='payment' AND status='completed' AND payment_method IS NULL
    AND stripe_payment_intent_id IS NULL AND stripe_charge_id IS NULL AND accounting_synced IS NOT TRUE
    ORDER BY created_at,id FOR UPDATE
  LOOP
    INSERT INTO public.completion_receipt_events(beautician_id,appointment_id,transaction_id,action,original_transaction)
      VALUES(p_owner,appt.id,old_tx.id,CASE WHEN due_cents>0 AND tx.id IS NULL THEN 'confirmed_on_completion' ELSE 'superseded' END,to_jsonb(old_tx));
    IF due_cents>0 AND tx.id IS NULL THEN
      UPDATE public.transactions SET payment_method=CASE WHEN appt.completion_payment_unpaid THEN 'completion_unpaid' ELSE 'completion_record' END,
        status=CASE WHEN appt.completion_payment_unpaid THEN 'pending' ELSE 'completed' END,amount_cents=due_cents::integer,
        created_at=receipt_at,tax_year=year_start::text||'-'||right((year_start+1)::text,2)
        WHERE id=old_tx.id RETURNING * INTO tx;
    ELSE DELETE FROM public.transactions WHERE id=old_tx.id;
    END IF;
  END LOOP;
  IF due_cents>0 AND tx.id IS NULL THEN
    INSERT INTO public.transactions(beautician_id,appointment_id,client_id,amount_cents,type,status,payment_method,created_at,tax_year,description)
      VALUES(p_owner,appt.id,appt.client_id,due_cents::integer,'payment',CASE WHEN appt.completion_payment_unpaid THEN 'pending' ELSE 'completed' END,
        CASE WHEN appt.completion_payment_unpaid THEN 'completion_unpaid' ELSE 'completion_record' END,receipt_at,
        year_start::text||'-'||right((year_start+1)::text,2),'Recorded on completion') RETURNING * INTO tx;
    INSERT INTO public.completion_receipt_events(beautician_id,appointment_id,transaction_id,action)
      VALUES(p_owner,appt.id,tx.id,'recorded_on_completion');
  END IF;
  RETURN CASE WHEN tx.id IS NULL THEN NULL ELSE to_jsonb(tx) END;
END;
$$;

-- Repair only unexported completion entries that still match the old formula
-- exactly. Preserve the original amount, status and date in the audit trail.
-- Provider receipts and unpaid choices are unchanged; no payment is initiated.
DO $$
DECLARE
  candidate record;
  credits record;
  old_due bigint;
  new_due bigint;
BEGIN
  FOR candidate IN
    SELECT t.id AS transaction_id,t.beautician_id,t.appointment_id,t.amount_cents,
      to_jsonb(t) AS original_transaction,a.deposit_cents,
      (coalesce(a.price_cents,0)+coalesce((SELECT sum(x.price_cents) FROM public.appointment_add_ons x WHERE x.appointment_id=a.id),0)-coalesce(a.discount_cents,0)) AS visit_cents
    FROM public.transactions t
    JOIN public.appointments a ON a.id=t.appointment_id AND a.beautician_id=t.beautician_id
    JOIN public.beauticians b ON b.id=t.beautician_id
    WHERE b.completion_receipts_enabled AND a.status='completed' AND a.deposit_paid
      AND a.package_redemption IS NOT TRUE AND a.stripe_payment_intent_id IS NOT NULL
      AND t.type='payment' AND t.payment_method IN ('completion_record','completion_unpaid')
      AND ((t.payment_method='completion_record' AND t.status='completed') OR (t.payment_method='completion_unpaid' AND t.status='pending'))
      AND t.accounting_synced IS NOT TRUE AND t.stripe_payment_intent_id IS NULL AND t.stripe_charge_id IS NULL
    FOR UPDATE OF a,t
  LOOP
    SELECT * INTO credits FROM public.completion_receipt_credits(candidate.beautician_id,candidate.appointment_id);
    old_due := greatest(0,candidate.visit_cents-greatest(credits.paid_deposit,coalesce(candidate.deposit_cents,0))-credits.paid_balance);
    new_due := greatest(0,candidate.visit_cents-greatest(credits.paid_deposit,greatest(0,coalesce(candidate.deposit_cents,0)-credits.booking_overlap))-credits.paid_balance);
    IF credits.booking_overlap>0 AND candidate.amount_cents=old_due AND new_due>old_due THEN
      INSERT INTO public.completion_receipt_events(beautician_id,appointment_id,transaction_id,action,original_transaction)
        VALUES(candidate.beautician_id,candidate.appointment_id,candidate.transaction_id,'deposit_overlap_corrected',candidate.original_transaction);
      UPDATE public.transactions SET amount_cents=new_due::integer WHERE id=candidate.transaction_id;
    END IF;
  END LOOP;
END;
$$;
NOTIFY pgrst,'reload schema';
COMMIT;
