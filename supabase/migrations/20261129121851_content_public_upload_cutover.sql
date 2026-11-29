-- APPLY ONLY after native build 889 (or a later compatible build) is installed
-- and verified. Keep this migration held during the compatibility release.
BEGIN;
SET LOCAL lock_timeout='3s';

-- Old clients cannot put a new draft in the public publishing bucket.
DROP POLICY IF EXISTS "beautician writes her own storage folder" ON storage.objects;
DROP POLICY IF EXISTS "beautician updates her own storage folder" ON storage.objects;
CREATE POLICY "beautician writes her own storage folder" ON storage.objects FOR INSERT TO authenticated
WITH CHECK (bucket_id IN ('florrie-private','logos') AND (storage.foldername(name))[1]=public.get_my_beautician_id()::text);
CREATE POLICY "beautician updates her own storage folder" ON storage.objects FOR UPDATE TO authenticated
USING (bucket_id IN ('florrie-private','logos') AND (storage.foldername(name))[1]=public.get_my_beautician_id()::text)
WITH CHECK (bucket_id IN ('florrie-private','logos') AND (storage.foldername(name))[1]=public.get_my_beautician_id()::text);
NOTIFY pgrst,'reload schema';
COMMIT;
