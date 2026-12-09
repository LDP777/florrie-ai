-- Aggregate confirmed replacement choices only. No message, person, booking,
-- price or link is stored. Removing a treatment also removes its counts.
CREATE TABLE public.treatment_switch_counts (
  beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
  original_id uuid NOT NULL REFERENCES public.treatments(id) ON DELETE CASCADE,
  replacement_id uuid NOT NULL REFERENCES public.treatments(id) ON DELETE CASCADE,
  selections integer NOT NULL CHECK (selections > 0),
  PRIMARY KEY (beautician_id, original_id, replacement_id),
  CHECK (original_id <> replacement_id)
);
ALTER TABLE public.treatment_switch_counts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.treatment_switch_counts FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.treatment_switch_counts TO service_role;

CREATE FUNCTION public.count_treatment_switch(p_salon uuid, p_original uuid, p_replacement uuid)
RETURNS void LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path='' AS $$
  INSERT INTO public.treatment_switch_counts AS counts (beautician_id, original_id, replacement_id, selections)
  SELECT p_salon, p_original, p_replacement, 1
  WHERE p_original <> p_replacement
    AND EXISTS (SELECT 1 FROM public.treatments WHERE id=p_original AND beautician_id=p_salon)
    AND EXISTS (SELECT 1 FROM public.treatments WHERE id=p_replacement AND beautician_id=p_salon)
  ON CONFLICT (beautician_id, original_id, replacement_id)
  DO UPDATE SET selections=counts.selections+1;
$$;
REVOKE ALL ON FUNCTION public.count_treatment_switch(uuid,uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.count_treatment_switch(uuid,uuid,uuid) TO service_role;
