-- Drafts move only after Storage has verified the private copy. Published
-- assets stay available; no bucket-wide permission change breaks existing posts.
CREATE TABLE IF NOT EXISTS public.content_asset_migrations (
 beautician_id uuid NOT NULL REFERENCES public.beauticians(id) ON DELETE CASCADE,
 old_url text PRIMARY KEY,
 new_url text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 CHECK (old_url <> new_url)
);
ALTER TABLE public.content_asset_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.content_asset_migrations FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.content_asset_migrations TO service_role;
CREATE INDEX IF NOT EXISTS content_asset_migrations_owner ON public.content_asset_migrations(beautician_id);

-- Match encodeURIComponent on each object-path segment, including UTF-8 names.
CREATE OR REPLACE FUNCTION public.content_asset_encoded_key(value text)
RETURNS text LANGUAGE sql IMMUTABLE STRICT SECURITY INVOKER SET search_path = pg_catalog AS $$
 SELECT coalesce(string_agg(CASE WHEN n BETWEEN 65 AND 90 OR n BETWEEN 97 AND 122 OR n BETWEEN 48 AND 57
   OR n IN (33,39,40,41,42,45,46,47,95,126) THEN chr(n) ELSE '%'||upper(lpad(to_hex(n),2,'0')) END,'' ORDER BY i),'')
 FROM (SELECT i,get_byte(convert_to(value,'UTF8'),i) n FROM generate_series(0,octet_length(convert_to(value,'UTF8'))-1) i) bytes
$$;

CREATE OR REPLACE FUNCTION public.content_draft_assets_to_protect()
RETURNS TABLE(beautician_id uuid, object_name text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = pg_catalog, public, storage AS $$
 SELECT b.id, o.name FROM storage.objects o
 JOIN public.beauticians b ON b.id::text = split_part(o.name,'/',1)
 WHERE o.bucket_id='content-images'
 AND (split_part(o.name,'/',2) IN ('gallery','content-v2','content-assistant') OR array_length(string_to_array(o.name,'/'),1)=2)
 AND (EXISTS (SELECT 1 FROM public.content_posts p WHERE p.beautician_id=b.id
   AND (strpos(to_jsonb(p)::text, o.name)>0 OR strpos(to_jsonb(p)::text, public.content_asset_encoded_key(o.name))>0))
   OR EXISTS (SELECT 1 FROM public.content_asset_migrations m WHERE m.beautician_id=b.id
     AND (right(m.old_url,length('/public/content-images/'||o.name))='/public/content-images/'||o.name
       OR right(m.old_url,length('/public/content-images/'||public.content_asset_encoded_key(o.name)))='/public/content-images/'||public.content_asset_encoded_key(o.name))))
 AND NOT EXISTS (SELECT 1 FROM public.content_posts p WHERE p.beautician_id=b.id
   AND (strpos(to_jsonb(p)::text, '/public/content-images/' || o.name)>0
     OR strpos(to_jsonb(p)::text, '/public/content-images/' || public.content_asset_encoded_key(o.name))>0)
   AND (p.status='posted' OR p.external_post_id IS NOT NULL OR p.published_by_owner IS TRUE OR p.publish_claimed_at IS NOT NULL))
 ORDER BY o.created_at LIMIT 20
$$;

CREATE OR REPLACE FUNCTION public.content_replace_asset(value jsonb, old_url text, new_url text)
RETURNS jsonb LANGUAGE plpgsql IMMUTABLE SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE result jsonb;
BEGIN
 IF jsonb_typeof(value)='string' THEN
   RETURN CASE WHEN value=to_jsonb(old_url) THEN to_jsonb(new_url) ELSE value END;
 ELSIF jsonb_typeof(value)='array' THEN
   SELECT coalesce(jsonb_agg(public.content_replace_asset(x,old_url,new_url) ORDER BY ord),'[]'::jsonb) INTO result FROM jsonb_array_elements(value) WITH ORDINALITY t(x,ord);
 ELSIF jsonb_typeof(value)='object' THEN
   SELECT coalesce(jsonb_object_agg(k,public.content_replace_asset(v,old_url,new_url)),'{}'::jsonb) INTO result FROM jsonb_each(value) t(k,v);
 ELSE RETURN value;
 END IF;
 RETURN result;
END $$;

CREATE OR REPLACE FUNCTION public.content_canonicalize_private_assets()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog,public AS $$
DECLARE mapping record; replacement jsonb; original_hash text; changed boolean := false;
BEGIN
 original_hash=public.content_v2_material_hash(NEW);
 FOR mapping IN SELECT old_url,new_url FROM public.content_asset_migrations WHERE beautician_id=NEW.beautician_id ORDER BY old_url LOOP
   IF strpos(to_jsonb(NEW)::text,mapping.old_url)>0 THEN
     replacement=public.content_replace_asset(jsonb_build_object('image_url',NEW.image_url,'before_url',NEW.before_url,'after_url',NEW.after_url,
       'media',NEW.media,'alternatives',NEW.alternatives,'history',NEW.history),mapping.old_url,mapping.new_url);
     NEW=jsonb_populate_record(NEW,replacement);
     -- A URL embedded in free text cannot be rewritten without changing the
     -- owner's words. Refuse a stale write instead of reviving a retired URL.
     IF strpos(to_jsonb(NEW)::text,mapping.old_url)>0 THEN RAISE EXCEPTION 'Refresh this draft before saving its photo' USING ERRCODE='22023'; END IF;
     changed=true;
   END IF;
 END LOOP;
 IF changed THEN
   NEW.material_hash=public.content_v2_material_hash(NEW);
   IF NEW.approved_hash=original_hash THEN NEW.approved_hash=NEW.material_hash; END IF;
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS content_canonicalize_private_assets ON public.content_posts;
CREATE TRIGGER content_canonicalize_private_assets BEFORE INSERT OR UPDATE ON public.content_posts
FOR EACH ROW EXECUTE FUNCTION public.content_canonicalize_private_assets();

DROP FUNCTION IF EXISTS public.repoint_private_content_asset(uuid,text,text);
CREATE OR REPLACE FUNCTION public.repoint_private_content_asset(p_owner uuid,p_old text,p_new text,p_object_name text DEFAULT NULL)
RETURNS boolean LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog, public AS $$
DECLARE post public.content_posts; replacement jsonb; same_approval boolean; raw_old text; prefix text;
BEGIN
 prefix=substring(p_old from '^https://[^/]+/storage/v1/object/public/content-images/');
 p_object_name=coalesce(p_object_name,substr(p_old,length(prefix)+1));
 raw_old=prefix||p_object_name;
 IF p_old IS NULL OR p_new IS NULL OR p_old !~ '^https://[^/]+/storage/v1/object/public/content-images/'
 OR p_old<>prefix||public.content_asset_encoded_key(p_object_name)
 OR (p_new<>replace(p_old,'/object/public/content-images/','/object/authenticated/florrie-private/')
   AND NOT (p_old ~ ('/content-images/'||p_owner::text||'/[^/]+$')
     AND p_new=replace(p_old,'/object/public/content-images/'||p_owner::text||'/','/object/authenticated/florrie-private/'||p_owner::text||'/gallery/legacy-public/')))
 OR strpos(p_old,'/content-images/'||p_owner::text||'/')=0 THEN RAISE EXCEPTION 'Invalid asset mapping'; END IF;
 -- Lock the parent before the Content table, matching account-deletion FK
 -- order. This avoids a deletion holding the parent while waiting on us.
 PERFORM 1 FROM public.beauticians WHERE id=p_owner FOR KEY SHARE;
 IF NOT FOUND THEN RETURN false; END IF;
 -- DML takes its table lock before acquiring row locks, so every writer is
 -- either fully before this transaction or sees the durable mapping afterward.
 -- Only retirement serializes writes; the row trigger remains for stale tabs.
 LOCK TABLE public.content_posts IN SHARE ROW EXCLUSIVE MODE;
 FOR post IN SELECT * FROM public.content_posts WHERE beautician_id=p_owner AND (strpos(to_jsonb(content_posts)::text,p_old)>0 OR strpos(to_jsonb(content_posts)::text,raw_old)>0) ORDER BY id FOR UPDATE LOOP
   IF post.status='posted' OR post.external_post_id IS NOT NULL OR post.published_by_owner IS TRUE OR post.publish_claimed_at IS NOT NULL THEN RETURN false; END IF;
   replacement=to_jsonb(post)-ARRAY['image_url','before_url','after_url','media','alternatives','history'];
   IF strpos(replacement::text,p_old)>0 OR strpos(replacement::text,raw_old)>0 THEN RETURN false; END IF;
   replacement=public.content_replace_asset(public.content_replace_asset(to_jsonb(post),p_old,p_new),raw_old,p_new);
   IF strpos(replacement::text,p_old)>0 OR strpos(replacement::text,raw_old)>0 THEN RETURN false; END IF;
 END LOOP;
 IF EXISTS(SELECT 1 FROM public.content_asset_migrations WHERE old_url IN (p_old,raw_old) AND (beautician_id<>p_owner OR new_url<>p_new)) THEN RAISE EXCEPTION 'Asset mapping changed'; END IF;
 -- The mapping survives the RPC commit and Storage API removal. Every later
 -- insert/update is canonicalized before it can return a retired public URL.
 INSERT INTO public.content_asset_migrations(beautician_id,old_url,new_url) VALUES(p_owner,p_old,p_new),(p_owner,raw_old,p_new) ON CONFLICT(old_url) DO NOTHING;
 FOR post IN SELECT * FROM public.content_posts WHERE beautician_id=p_owner AND (strpos(to_jsonb(content_posts)::text,p_old)>0 OR strpos(to_jsonb(content_posts)::text,raw_old)>0) ORDER BY id FOR UPDATE LOOP
   replacement=public.content_replace_asset(public.content_replace_asset(to_jsonb(post),p_old,p_new),raw_old,p_new);
   same_approval=post.approved_hash IS NOT NULL AND post.approved_hash=public.content_v2_material_hash(post);
   UPDATE public.content_posts SET image_url=replacement->>'image_url',before_url=replacement->>'before_url',after_url=replacement->>'after_url',
     media=replacement->'media',alternatives=replacement->'alternatives',history=replacement->'history',updated_at=now(),version=coalesce(version,1)+1
     WHERE id=post.id AND beautician_id=p_owner;
   UPDATE public.content_posts SET material_hash=public.content_v2_material_hash(content_posts),
     approved_hash=CASE WHEN same_approval THEN public.content_v2_material_hash(content_posts) ELSE approved_hash END
     WHERE id=post.id AND beautician_id=p_owner;
 END LOOP;
 -- A reference in a non-media field must not be silently destroyed.
 RETURN NOT EXISTS(SELECT 1 FROM public.content_posts p WHERE p.beautician_id=p_owner AND (strpos(to_jsonb(p)::text,p_old)>0 OR strpos(to_jsonb(p)::text,raw_old)>0));
END $$;

REVOKE ALL ON FUNCTION public.content_draft_assets_to_protect() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.content_asset_encoded_key(text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.content_canonicalize_private_assets() FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.content_replace_asset(jsonb,text,text) FROM PUBLIC,anon,authenticated;
REVOKE ALL ON FUNCTION public.repoint_private_content_asset(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.content_draft_assets_to_protect() TO service_role;
GRANT EXECUTE ON FUNCTION public.content_replace_asset(jsonb,text,text) TO service_role;
GRANT EXECUTE ON FUNCTION public.content_asset_encoded_key(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.repoint_private_content_asset(uuid,text,text,text) TO service_role;
-- Public-upload restrictions are applied separately after the compatible
-- native build is installed: 20261129121851_content_public_upload_cutover.sql.
NOTIFY pgrst,'reload schema';
