BEGIN;

-- Installed app builds write receipt_url, but the original table only has
-- receipt_image_url. Support both until those builds are retired. Both hold
-- the same private storage reference, never a freshly signed URL.
ALTER TABLE public.expenses ADD COLUMN IF NOT EXISTS receipt_url text;
UPDATE public.expenses SET receipt_url=receipt_image_url
  WHERE receipt_url IS NULL AND receipt_image_url IS NOT NULL;

CREATE FUNCTION public.sync_expense_receipt_reference() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
BEGIN
  IF TG_OP='INSERT' THEN
    NEW.receipt_image_url := coalesce(NEW.receipt_image_url,NEW.receipt_url);
    NEW.receipt_url := coalesce(NEW.receipt_url,NEW.receipt_image_url);
  ELSIF NEW.receipt_image_url IS DISTINCT FROM OLD.receipt_image_url
    AND NEW.receipt_url IS NOT DISTINCT FROM OLD.receipt_url THEN
    NEW.receipt_url := NEW.receipt_image_url;
  ELSIF NEW.receipt_url IS DISTINCT FROM OLD.receipt_url
    AND NEW.receipt_image_url IS NOT DISTINCT FROM OLD.receipt_image_url THEN
    NEW.receipt_image_url := NEW.receipt_url;
  END IF;
  IF NEW.receipt_url IS DISTINCT FROM NEW.receipt_image_url THEN
    RAISE EXCEPTION 'Receipt references do not match' USING ERRCODE='22023';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.sync_expense_receipt_reference() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER sync_expense_receipt_reference BEFORE INSERT OR UPDATE OF receipt_url,receipt_image_url
  ON public.expenses FOR EACH ROW EXECUTE FUNCTION public.sync_expense_receipt_reference();

-- A cost keeps the artist's tax choice when it repeats. Existing schedules
-- retain their previous behaviour; future edits can explicitly opt out.
ALTER TABLE public.recurring_expenses ADD COLUMN tax_deductible boolean NOT NULL DEFAULT true;

NOTIFY pgrst,'reload schema';
COMMIT;
