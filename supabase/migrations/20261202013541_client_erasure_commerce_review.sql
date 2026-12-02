BEGIN;
SET LOCAL lock_timeout='5s';

CREATE INDEX membership_billing_erasure_email ON public.membership_billing_enrolments(beautician_id,lower(btrim(purchaser_email)));
CREATE INDEX gift_voucher_order_erasure_buyer ON public.gift_voucher_orders(beautician_id,lower(btrim(purchaser_email)));
CREATE INDEX gift_voucher_order_erasure_recipient ON public.gift_voucher_orders(beautician_id,lower(btrim(recipient_email)));

-- These purchases have no verified client_id. An email match is a reason for
-- identity review, never permission to attach, disclose or erase a contract.
-- The existing erasure RPC inserts its job before it anonymises the client.
CREATE FUNCTION public.flag_client_erasure_commerce_review() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE client_email text; matches jsonb;
BEGIN
 -- Match the erasure RPC's lock order, including for a direct service insert.
 PERFORM 1 FROM public.beauticians WHERE id=NEW.beautician_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Client not found' USING ERRCODE='P0002'; END IF;
 SELECT nullif(lower(btrim(email)),'') INTO client_email FROM public.clients
  WHERE id=NEW.client_id AND beautician_id=NEW.beautician_id FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Client not found' USING ERRCODE='P0002'; END IF;
 IF client_email IS NULL THEN RETURN NEW; END IF;

 SELECT coalesce(jsonb_agg(item ORDER BY item->>'type',item->>'id'),'[]'::jsonb) INTO matches
 FROM (
  SELECT jsonb_build_object('type','membership_billing','id',id,'reason','email_match_requires_identity_review') AS item
   FROM public.membership_billing_enrolments
   WHERE beautician_id=NEW.beautician_id AND lower(btrim(purchaser_email))=client_email
  UNION ALL
  SELECT jsonb_build_object('type','voucher_purchase','id',id,'reason','email_match_requires_identity_review') AS item
   FROM public.gift_voucher_orders WHERE beautician_id=NEW.beautician_id
    AND (lower(btrim(purchaser_email))=client_email OR lower(btrim(recipient_email))=client_email)
 ) candidates
 WHERE NOT coalesce(NEW.review_items,'[]'::jsonb) @> jsonb_build_array(item);
 NEW.review_items:=coalesce(NEW.review_items,'[]'::jsonb)||matches;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.flag_client_erasure_commerce_review() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER flag_client_erasure_commerce_review BEFORE INSERT ON public.client_erasure_jobs
 FOR EACH ROW EXECUTE FUNCTION public.flag_client_erasure_commerce_review();
COMMENT ON FUNCTION public.flag_client_erasure_commerce_review() IS 'Adds owner-scoped commerce IDs for manual identity review before client anonymisation; never copies names, emails or tokens, and never changes contracts.';
NOTIFY pgrst,'reload schema';
COMMIT;
