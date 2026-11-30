BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

ALTER TABLE public.client_erasure_jobs
 ADD COLUMN completion_result text
 CHECK (completion_result IN ('erased','completed_with_retained_records'));
UPDATE public.client_erasure_jobs SET completion_result='erased' WHERE status='completed';
ALTER TABLE public.client_erasure_jobs
 ADD CONSTRAINT client_erasure_job_owner UNIQUE (id,beautician_id);

-- Service-only evidence contains a hash of the original item, not its raw
-- provider identifiers or attachment URLs. Account/job erasure may cascade it;
-- an operator cannot insert, overwrite or delete individual evidence directly.
CREATE TABLE public.client_erasure_review_evidence (
 request_id uuid NOT NULL,
 beautician_id uuid NOT NULL,
 item_index integer NOT NULL CHECK (item_index>=0),
 item_hash text NOT NULL CHECK (item_hash ~ '^[0-9a-f]{64}$'),
 item_type text NOT NULL CHECK (length(item_type) BETWEEN 1 AND 80),
 action text NOT NULL CHECK (action IN ('removed','not_subject','retained_with_lawful_basis')),
 evidence_reference text NOT NULL CHECK (evidence_reference ~ '^[A-Za-z0-9][A-Za-z0-9_.:/#-]{2,199}$'),
 operator_reference text NOT NULL CHECK (operator_reference ~ '^[A-Za-z0-9][A-Za-z0-9_.:/#-]{2,119}$'),
 lawful_basis text,
 review_due timestamptz,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (request_id,item_index),
 FOREIGN KEY (request_id,beautician_id) REFERENCES public.client_erasure_jobs(id,beautician_id) ON DELETE CASCADE,
 CHECK (
  (action='retained_with_lawful_basis' AND lawful_basis IS NOT NULL
   AND length(btrim(lawful_basis)) BETWEEN 10 AND 2000 AND review_due IS NOT NULL AND review_due>recorded_at)
  OR (action IN ('removed','not_subject') AND lawful_basis IS NULL AND review_due IS NULL)
 )
);
ALTER TABLE public.client_erasure_review_evidence ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.client_erasure_review_evidence FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT ON public.client_erasure_review_evidence TO service_role;
CREATE INDEX client_erasure_retention_reviews
 ON public.client_erasure_review_evidence(review_due)
 WHERE action='retained_with_lawful_basis';

CREATE FUNCTION public.reject_client_erasure_evidence_update()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
BEGIN
 RAISE EXCEPTION 'Client erasure evidence is immutable' USING ERRCODE='42501';
END $$;
REVOKE ALL ON FUNCTION public.reject_client_erasure_evidence_update() FROM PUBLIC,anon,authenticated,service_role;
CREATE TRIGGER client_erasure_evidence_immutable
 BEFORE UPDATE ON public.client_erasure_review_evidence
 FOR EACH ROW EXECUTE FUNCTION public.reject_client_erasure_evidence_update();

-- Context and zero-based position prevent reusing evidence for another job,
-- salon, duplicate item or a changed/reordered original item.
CREATE FUNCTION public.client_erasure_review_item_hash(p_owner uuid,p_request uuid,p_item_index integer,p_item jsonb)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path=pg_catalog,public AS $$
 SELECT encode(sha256(convert_to(jsonb_build_array(p_owner::text,p_request::text,p_item_index,p_item)::text,'UTF8')),'hex');
$$;
REVOKE ALL ON FUNCTION public.client_erasure_review_item_hash(uuid,uuid,integer,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.client_erasure_review_item_hash(uuid,uuid,integer,jsonb) TO service_role;

CREATE FUNCTION public.client_erasure_review_inventory(p_owner uuid,p_request uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog,public AS $$
DECLARE job public.client_erasure_jobs; items jsonb; evidence jsonb;
BEGIN
 SELECT * INTO job FROM public.client_erasure_jobs WHERE id=p_request AND beautician_id=p_owner;
 IF NOT FOUND THEN RAISE EXCEPTION 'Erasure request not found' USING ERRCODE='P0002'; END IF;
 SELECT coalesce(jsonb_agg(jsonb_build_object(
  'item_index',x.ordinality-1,
  'item_hash',public.client_erasure_review_item_hash(p_owner,p_request,(x.ordinality-1)::integer,x.value),
  'item',x.value,
  'reviewed',coalesce(e.item_hash=public.client_erasure_review_item_hash(p_owner,p_request,(x.ordinality-1)::integer,x.value),false)
 ) ORDER BY x.ordinality),'[]'::jsonb)
 INTO items FROM jsonb_array_elements(job.review_items) WITH ORDINALITY x
 LEFT JOIN public.client_erasure_review_evidence e ON e.request_id=p_request AND e.beautician_id=p_owner AND e.item_index=x.ordinality-1;
 SELECT coalesce(jsonb_agg(to_jsonb(e)-'beautician_id'-'request_id' ORDER BY e.item_index),'[]'::jsonb)
 INTO evidence FROM public.client_erasure_review_evidence e WHERE e.request_id=p_request AND e.beautician_id=p_owner;
 RETURN jsonb_build_object('request_id',job.id,'beautician_id',job.beautician_id,'status',job.status,
  'storage_verified',job.storage_verified,'completion_result',job.completion_result,'items',items,'evidence',evidence);
END $$;
REVOKE ALL ON FUNCTION public.client_erasure_review_inventory(uuid,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.client_erasure_review_inventory(uuid,uuid) TO service_role;

-- SECURITY DEFINER is needed only to insert immutable evidence whose direct
-- write grants are withheld from service_role. No browser role may execute it.
-- The exact owner/job/original-item hash must match before any write occurs.
CREATE FUNCTION public.confirm_client_erasure_review(
 p_owner uuid,p_request uuid,p_item_index integer,p_item_hash text,p_action text,
 p_reference text,p_operator text,p_basis text DEFAULT NULL,p_review_due timestamptz DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,public AS $$
DECLARE job public.client_erasure_jobs; original jsonb; prior public.client_erasure_review_evidence;
 expected integer; covered integer; retained integer; next_review timestamptz; same_evidence boolean;
BEGIN
 IF p_owner IS NULL OR p_request IS NULL OR p_item_index IS NULL OR p_item_index<0
   OR p_item_hash IS NULL OR p_item_hash !~ '^[0-9a-f]{64}$'
   OR p_action IS NULL OR p_action NOT IN ('removed','not_subject','retained_with_lawful_basis')
   OR p_reference IS NULL OR p_reference !~ '^[A-Za-z0-9][A-Za-z0-9_.:/#-]{2,199}$'
   OR p_operator IS NULL OR p_operator !~ '^[A-Za-z0-9][A-Za-z0-9_.:/#-]{2,119}$'
 THEN RAISE EXCEPTION 'Valid request, item, evidence and operator references are required' USING ERRCODE='22023'; END IF;
 p_basis=nullif(btrim(p_basis),'');
 IF (p_action='retained_with_lawful_basis' AND
    (p_basis IS NULL OR length(p_basis) NOT BETWEEN 10 AND 2000 OR p_review_due IS NULL))
   OR (p_action<>'retained_with_lawful_basis' AND (p_basis IS NOT NULL OR p_review_due IS NOT NULL))
 THEN RAISE EXCEPTION 'Retained records require a lawful basis and review date; other actions must omit them' USING ERRCODE='22023'; END IF;

 SELECT * INTO job FROM public.client_erasure_jobs WHERE id=p_request AND beautician_id=p_owner FOR UPDATE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Erasure request not found' USING ERRCODE='P0002'; END IF;
 IF NOT job.storage_verified THEN RAISE EXCEPTION 'Storage cleanup must be verified before review' USING ERRCODE='23514'; END IF;
 SELECT * INTO prior FROM public.client_erasure_review_evidence WHERE request_id=p_request AND beautician_id=p_owner AND item_index=p_item_index;
 same_evidence=FOUND AND prior.item_hash=p_item_hash AND prior.action=p_action
   AND prior.evidence_reference=p_reference AND prior.operator_reference=p_operator
   AND prior.lawful_basis IS NOT DISTINCT FROM p_basis AND prior.review_due IS NOT DISTINCT FROM p_review_due;
 -- A lost response can be retried after final closure without rewriting proof.
 IF job.status='completed' THEN
  IF NOT same_evidence THEN RAISE EXCEPTION 'Erasure request is not available for review' USING ERRCODE='23514'; END IF;
  SELECT count(*)::integer,count(*) FILTER(WHERE action='retained_with_lawful_basis')::integer,
   min(review_due) FILTER(WHERE action='retained_with_lawful_basis')
   INTO expected,retained,next_review FROM public.client_erasure_review_evidence WHERE request_id=p_request AND beautician_id=p_owner;
  RETURN jsonb_build_object('request_id',p_request,'status',job.status,'completion_result',job.completion_result,
   'reviewed_items',expected,'total_items',expected,'retained_items',retained,'next_review_due',next_review);
 END IF;
 IF job.status<>'needs_review' THEN RAISE EXCEPTION 'Erasure request is not available for review' USING ERRCODE='23514'; END IF;
 expected=jsonb_array_length(job.review_items);
 IF p_item_index>=expected THEN RAISE EXCEPTION 'Review item does not match the original' USING ERRCODE='22023'; END IF;
 original=job.review_items->p_item_index;
 IF public.client_erasure_review_item_hash(p_owner,p_request,p_item_index,original)<>p_item_hash
 THEN RAISE EXCEPTION 'Review item does not match the original' USING ERRCODE='22023'; END IF;
 IF prior.request_id IS NOT NULL AND NOT same_evidence
 THEN RAISE EXCEPTION 'Conflicting review evidence cannot replace the saved record' USING ERRCODE='23514'; END IF;
 IF prior.request_id IS NULL THEN
  IF p_action='retained_with_lawful_basis' AND (NOT isfinite(p_review_due) OR p_review_due<=now())
  THEN RAISE EXCEPTION 'Retained records need a future finite review date' USING ERRCODE='22023'; END IF;
  INSERT INTO public.client_erasure_review_evidence(request_id,beautician_id,item_index,item_hash,item_type,action,
   evidence_reference,operator_reference,lawful_basis,review_due)
  VALUES(p_request,p_owner,p_item_index,p_item_hash,left(coalesce(nullif(original->>'type',''),'unknown'),80),
   p_action,p_reference,p_operator,p_basis,p_review_due);
 END IF;
 SELECT count(*)::integer,count(*) FILTER(WHERE e.action='retained_with_lawful_basis')::integer,
   min(e.review_due) FILTER(WHERE e.action='retained_with_lawful_basis')
 INTO covered,retained,next_review
 FROM jsonb_array_elements(job.review_items) WITH ORDINALITY x
 JOIN public.client_erasure_review_evidence e ON e.request_id=p_request AND e.beautician_id=p_owner
  AND e.item_index=x.ordinality-1
  AND e.item_hash=public.client_erasure_review_item_hash(p_owner,p_request,(x.ordinality-1)::integer,x.value);
 IF expected>0 AND covered=expected THEN
  UPDATE public.client_erasure_jobs SET status='completed',completed_at=now(),review_items='[]'::jsonb,
   completion_result=CASE WHEN retained>0 THEN 'completed_with_retained_records' ELSE 'erased' END,
   lease_token=NULL,lease_until=NULL
   WHERE id=p_request AND beautician_id=p_owner RETURNING * INTO job;
 END IF;
 RETURN jsonb_build_object('request_id',p_request,'status',job.status,'completion_result',job.completion_result,
  'reviewed_items',covered,'total_items',expected,'retained_items',retained,'next_review_due',next_review);
END $$;
REVOKE ALL ON FUNCTION public.confirm_client_erasure_review(uuid,uuid,integer,text,text,text,text,text,timestamptz) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_client_erasure_review(uuid,uuid,integer,text,text,text,text,text,timestamptz) TO service_role;

COMMIT;
