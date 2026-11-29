import {describe,it,expect} from 'vitest';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {materialHash} from '../../src/services/content-v2/state.js';
const migration=readFileSync(new URL('../../../supabase/migrations/20261129112721_content_draft_privacy.sql',import.meta.url),'utf8');
const cutover=readFileSync(new URL('../../../supabase/migrations/20261129121851_content_public_upload_cutover.sql',import.meta.url),'utf8');
const hashFunction=readFileSync(new URL('../../../supabase/migrations/20261123090000_content_v2.sql',import.meta.url),'utf8').match(/CREATE OR REPLACE FUNCTION public.content_v2_material_hash[\s\S]*?\$\$;/)[0];
const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
const key=`${owner}/content-v2/image.jpg`,old=`https://fictional.supabase.co/storage/v1/object/public/content-images/${key}`,next=old.replace('/public/content-images/','/authenticated/florrie-private/');
describe('real PostgreSQL private-draft migration',()=>{
 it('protects drafts and approval hashes, leaves published assets, and denies public uploads and foreign folders',async()=>{
  const db=new PGlite();
  try{
   await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA storage; CREATE TABLE beauticians(id uuid PRIMARY KEY);
    CREATE TABLE storage.objects(bucket_id text,name text,created_at timestamptz DEFAULT now());
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(name text) RETURNS text[] LANGUAGE sql AS $$ SELECT string_to_array(name,'/') $$;
    CREATE FUNCTION public.get_my_beautician_id() RETURNS uuid LANGUAGE sql AS $$ SELECT '${owner}'::uuid $$;
    CREATE POLICY "beautician writes her own storage folder" ON storage.objects FOR INSERT TO authenticated
      WITH CHECK(bucket_id IN ('content-images','florrie-private','logos') AND (storage.foldername(name))[1]=public.get_my_beautician_id()::text);
    GRANT USAGE ON SCHEMA storage TO authenticated; GRANT INSERT,SELECT,UPDATE ON storage.objects TO authenticated;
    CREATE TABLE content_posts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid,caption text,hashtags text[],image_url text,before_url text,after_url text,
    platform text,status text,media_kind text,media jsonb,alternatives jsonb,history jsonb,link_url text,format text,approved_hash text,material_hash text,
    external_post_id text,published_by_owner boolean,publish_claimed_at timestamptz,version integer DEFAULT 1,updated_at timestamptz);
    GRANT SELECT,INSERT,UPDATE,DELETE ON content_posts TO authenticated;
    ALTER TABLE content_posts ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own_posts ON content_posts TO authenticated USING(beautician_id=public.get_my_beautician_id()) WITH CHECK(beautician_id=public.get_my_beautician_id());
    INSERT INTO beauticians VALUES('${owner}'),('${other}');`);
   await db.exec(hashFunction);await db.exec(migration);await db.exec(migration);
   // Core mappings are safe to install before native update: the old upload
   // policy remains until the separately scheduled cutover migration runs.
   await db.exec('SET ROLE authenticated');
   await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['content-images',`${owner}/gallery/pre-cutover.jpg`]);
   await db.exec('RESET ROLE');
   await db.query('DELETE FROM storage.objects WHERE name=$1',[`${owner}/gallery/pre-cutover.jpg`]);
   await db.exec(cutover);await db.exec(cutover);
   await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['content-images',key]);
   const {rows:[draft]}=await db.query("INSERT INTO content_posts(beautician_id,caption,hashtags,image_url,platform,status,media,history) VALUES($1,'Owner-approved words',ARRAY['#salon'],$2,'instagram','scheduled',$3,$4) RETURNING *",[owner,old,{type:'photo',image_url:old},[{image_url:old,note:'Saved'}]]);
   await db.query('UPDATE content_posts SET material_hash=public.content_v2_material_hash(content_posts),approved_hash=public.content_v2_material_hash(content_posts)');
   expect((await db.query('SELECT * FROM content_draft_assets_to_protect()')).rows).toHaveLength(1);
   expect((await db.query('SELECT repoint_private_content_asset($1,$2,$3) AS ok',[owner,old,next])).rows[0].ok).toBe(true);
   const saved=(await db.query('SELECT * FROM content_posts WHERE id=$1',[draft.id])).rows[0];
   expect(saved.image_url).toBe(next);expect(saved.media.image_url).toBe(next);expect(saved.history[0].image_url).toBe(next);
   expect(saved.caption).toBe('Owner-approved words');expect(saved.status).toBe('scheduled');
   expect(saved.approved_hash).toBe(materialHash(saved));expect(saved.material_hash).toBe(saved.approved_hash);
   // Interrupted object retirement can find the same public object after references moved.
   expect((await db.query('SELECT * FROM content_draft_assets_to_protect()')).rows).toHaveLength(1);
   expect((await db.query('SELECT repoint_private_content_asset($1,$2,$3) AS ok',[owner,old,next])).rows[0].ok).toBe(true);
   // A stale insert/update after RPC commit cannot resurrect a source while
   // Storage.remove is pending, including nested media/history references.
   const restored=(await db.query('UPDATE content_posts SET image_url=$1,media=$2,history=$3 WHERE id=$4 RETURNING *',[old,{image_url:old},[{image_url:old}],draft.id])).rows[0];
   expect(restored.image_url).toBe(next);expect(restored.media.image_url).toBe(next);expect(restored.history[0].image_url).toBe(next);
   const fresh=(await db.query("INSERT INTO content_posts(beautician_id,image_url,status) VALUES($1,$2,'scheduled') RETURNING *",[owner,old])).rows[0];
   expect(fresh.image_url).toBe(next);
   // Rewriting the same image does not approve changed words.
   const edited=(await db.query('UPDATE content_posts SET caption=$1,image_url=$2 WHERE id=$3 RETURNING *',['Different treatment, different price.',old,draft.id])).rows[0];
   expect(edited.material_hash).toBe(materialHash(edited));expect(edited.approved_hash).not.toBe(edited.material_hash);
   // PGlite has one connection, so overlapping callers are queued. Exercise
   // both committed orders using the real SQL trigger, without claiming a
   // multi-session lock test that this embedded runtime cannot provide.
   const overlap=await Promise.all([
    db.query('SELECT repoint_private_content_asset($1,$2,$3) AS ok',[owner,old,next]),
    db.query('UPDATE content_posts SET image_url=$1,publish_claimed_at=now() WHERE id=$2 RETURNING image_url',[old,fresh.id]),
   ]);
   expect(overlap[0].rows[0].ok).toBe(true);expect(overlap[1].rows[0].image_url).toBe(next);
   // In the opposite order, a claimed/published public post prevents retirement.
   const publishingOld=old.replace('image.jpg','publishing.jpg'),publishingNext=next.replace('image.jpg','publishing.jpg');
   await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['content-images',key.replace('image.jpg','publishing.jpg')]);
   await db.query("INSERT INTO content_posts(beautician_id,image_url,status,publish_claimed_at) VALUES($1,$2,'scheduled',now())",[owner,publishingOld]);
   expect((await db.query('SELECT * FROM content_draft_assets_to_protect()')).rows).toHaveLength(1);
   expect((await db.query('SELECT repoint_private_content_asset($1,$2,$3) AS ok',[owner,publishingOld,publishingNext])).rows[0].ok).toBe(false);
   await db.query("UPDATE content_posts SET status='posted',external_post_id='provider-post',publish_claimed_at=NULL WHERE image_url=$1",[publishingOld]);
   expect((await db.query('SELECT repoint_private_content_asset($1,$2,$3) AS ok',[owner,publishingOld,publishingNext])).rows[0].ok).toBe(false);
   // Old owner/file.jpg assets also receive a safe private Content destination.
   const rootKey=`${owner}/legacy.jpg`,rootOld=old.replace(key,rootKey),rootNext=next.replace(key,`${owner}/gallery/legacy-public/legacy.jpg`);
   await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['content-images',rootKey]);
   await db.query("INSERT INTO content_posts(beautician_id,image_url,status) VALUES($1,$2,'draft')",[owner,rootOld]);
   expect((await db.query('SELECT repoint_private_content_asset($1,$2,$3) AS ok',[owner,rootOld,rootNext])).rows[0].ok).toBe(true);
   expect((await db.query('SELECT * FROM content_draft_assets_to_protect()')).rows.map(row=>row.object_name)).toContain(rootKey);
   const rootRestored=(await db.query("INSERT INTO content_posts(beautician_id,image_url,status) VALUES($1,$2,'draft') RETURNING image_url",[owner,rootOld])).rows[0];
   expect(rootRestored.image_url).toBe(rootNext);
   const spacedKey=`${owner}/gallery/Éllie photo.jpg`;
   const encodedKey=spacedKey.split('/').map(encodeURIComponent).join('/');
   expect((await db.query('SELECT content_asset_encoded_key($1) AS encoded',[spacedKey])).rows[0].encoded).toBe(encodedKey);
   const spacedOld=old.replace(key,encodedKey),spacedRaw=old.replace(key,spacedKey),spacedNext=next.replace(key,encodedKey);
   await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['content-images',spacedKey]);
   await db.query("INSERT INTO content_posts(beautician_id,image_url,status) VALUES($1,$2,'draft'),($1,$3,'draft')",[owner,spacedOld,spacedRaw]);
   expect((await db.query('SELECT * FROM content_draft_assets_to_protect()')).rows.map(row=>row.object_name)).toContain(spacedKey);
   expect((await db.query('SELECT repoint_private_content_asset($1,$2,$3,$4) AS ok',[owner,spacedOld,spacedNext,spacedKey])).rows[0].ok).toBe(true);
   const spacedRestored=(await db.query("INSERT INTO content_posts(beautician_id,image_url,status) VALUES($1,$2,'draft') RETURNING image_url",[owner,spacedRaw])).rows[0];
   expect(spacedRestored.image_url).toBe(spacedNext);
   // Embedded free-text links are not silently altered, and cannot be restored.
   await expect(db.query('UPDATE content_posts SET caption=$1 WHERE id=$2',[`See ${old}`,draft.id])).rejects.toMatchObject({code:'22023'});
   await expect(db.query('UPDATE content_posts SET caption=$1 WHERE id=$2',[old,draft.id])).rejects.toMatchObject({code:'22023'});
   await db.exec('SET ROLE authenticated');
   await db.query('UPDATE content_posts SET image_url=$1 WHERE id=$2',[old,draft.id]);
   expect((await db.query('SELECT image_url FROM content_posts WHERE id=$1',[draft.id])).rows[0].image_url).toBe(next);
   await expect(db.query('SELECT * FROM content_asset_migrations')).rejects.toMatchObject({code:'42501'});
   await expect(db.query('SELECT * FROM content_draft_assets_to_protect()')).rejects.toMatchObject({code:'42501'});
   await expect(db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['content-images',key])).rejects.toMatchObject({code:'42501'});
   await expect(db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['florrie-private',`${other}/gallery/private.jpg`])).rejects.toMatchObject({code:'42501'});
   await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['florrie-private',key]);
   await db.query('INSERT INTO storage.objects(bucket_id,name) VALUES($1,$2)',['logos',`${owner}/logo.png`]);
  } finally {await db.close();}
 },30000);
});
