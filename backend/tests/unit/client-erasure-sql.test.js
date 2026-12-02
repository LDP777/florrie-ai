import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const owner='11111111-1111-4111-8111-111111111111', other='22222222-2222-4222-8222-222222222222';
const client='33333333-3333-4333-8333-333333333333', neighbor='44444444-4444-4444-8444-444444444444';
const appt='55555555-5555-4555-8555-555555555555', lease='66666666-6666-4666-8666-666666666666';
let db;
const linkedMigration=readFileSync(new URL('../../../supabase/migrations/20261130002546_client_erasure_linked_material.sql',import.meta.url),'utf8');
const migration=readFileSync(new URL('../../../supabase/migrations/20261129232649_client_erasure_derived_cleanup.sql',import.meta.url),'utf8');
const commerceMigration=readFileSync(new URL('../../../supabase/migrations/20261202013541_client_erasure_commerce_review.sql',import.meta.url),'utf8');
const evidenceMigration=readFileSync(new URL('../../../supabase/migrations/20261130002557_client_erasure_review_evidence.sql',import.meta.url),'utf8');
beforeAll(async()=>{
 db=new PGlite();
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA storage; CREATE TABLE storage.objects(bucket_id text,name text); CREATE TABLE storage.buckets(id text PRIMARY KEY,versioning_status text); INSERT INTO storage.buckets VALUES('florrie-private','DISABLED'),('content-images','DISABLED');
 CREATE TABLE beauticians(id uuid PRIMARY KEY,auth_id uuid,voice_profile jsonb,voice_profile_updated_at timestamptz);
 CREATE TABLE clients(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,
 first_name text NOT NULL,last_name text,email text,phone text,instagram_username text,date_of_birth date,tags text[],notes text,
 stripe_customer_id text,marketing_consent boolean,health_data_consent boolean,preferences jsonb,life_events jsonb,communication_patterns jsonb,archived_at timestamptz,messaging_autonomy text);
 CREATE TABLE appointments(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,starts_at timestamptz,status text,price_cents integer,client_notes text,beautician_notes text,client_email text,management_token uuid);
 CREATE TABLE transactions(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,amount_cents integer,description text,appointment_id uuid);
 CREATE TABLE money_receipt_confirmations(transaction_id uuid PRIMARY KEY,beautician_id uuid,original_transaction jsonb NOT NULL);
 CREATE TABLE reschedule_payment_operations(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,status text);
 CREATE TABLE deleted_appointments(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,row_snapshot jsonb);
 CREATE TABLE messages(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,content text,media_url text);
 CREATE TABLE consultations(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,medical_notes text,photos jsonb);
 CREATE TABLE patch_tests(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,reaction_notes text,photo_url text);
 CREATE TABLE content_posts(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,caption text,image_url text,before_url text,after_url text,media jsonb,history jsonb,last_revision jsonb,external_post_id text,posted_at timestamptz,publish_claimed_at timestamptz,platform text,consent_id uuid);
 CREATE TABLE course_enrollments(id uuid PRIMARY KEY,beautician_id uuid,email text,phone text);
 CREATE TABLE knowledge_entries(id uuid PRIMARY KEY,beautician_id uuid,title text,content text,is_active boolean,updated_at timestamptz);
 CREATE TABLE content_voice_rules(id uuid PRIMARY KEY,beautician_id uuid,source_post_id uuid,from_text text); CREATE TABLE completion_receipt_events(id uuid PRIMARY KEY,beautician_id uuid,appointment_id uuid,original_transaction jsonb);
 CREATE TABLE knowledge_suggestions(id uuid PRIMARY KEY,beautician_id uuid,source_message_id uuid REFERENCES messages(id) ON DELETE CASCADE,knowledge_entry_id uuid REFERENCES knowledge_entries(id));
 CREATE TABLE _backup_client_notes_20260803(id uuid,client_notes text);
 CREATE TABLE consultation_responses(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,answers jsonb,signature_data text,form_snapshot jsonb,booking_care jsonb,form_url text,token text NOT NULL,expires_at timestamptz,purged_at timestamptz);
 CREATE TABLE client_tag_assignments(id uuid PRIMARY KEY,client_id uuid,tag_id uuid);
 CREATE TABLE reviews(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,platform text,external_id text,comment text,response text,is_public boolean);
 CREATE TABLE review_post_permissions(post_id uuid REFERENCES content_posts(id) ON DELETE CASCADE,review_id uuid,beautician_id uuid);
 CREATE TABLE payment_links(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,description text,checkout_url text,expires_at timestamptz);
 CREATE TABLE loyalty_points(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,reason text);
 `);
 for(const table of ['client_intelligence','voice_metrics','outbound_sends','appointment_reminder_deliveries','booking_conversations','booking_suggestions','client_portal_tokens','form_submissions','photo_consents','rebook_reminders','follow_up_enrollments','waitlist','ai_actions'])
  await db.exec(`CREATE TABLE ${table}(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,private_text text)`);
 await db.exec('ALTER TABLE ai_actions ADD COLUMN message_id uuid REFERENCES messages(id); ALTER TABLE ai_actions ADD COLUMN appointment_id uuid;');
 await db.exec('GRANT USAGE ON SCHEMA public,storage TO anon,authenticated,service_role; GRANT ALL ON ALL TABLES IN SCHEMA public,storage TO service_role;');
 await db.exec(`
 CREATE TABLE referrals(id uuid PRIMARY KEY,beautician_id uuid,referrer_id uuid NOT NULL,referred_id uuid,referred_name text,referred_email text,referred_phone text,referrer_reward_cents integer);
 CREATE TABLE campaigns(id uuid PRIMARY KEY,beautician_id uuid,target_client_ids uuid[],message_template text);
 CREATE TABLE gift_vouchers(id uuid PRIMARY KEY,beautician_id uuid,redeemed_by uuid,purchaser_email text,purchaser_name text,recipient_email text,recipient_name text,message text,amount_cents integer);
 CREATE TABLE membership_subscriptions(id uuid PRIMARY KEY,beautician_id uuid,client_id uuid,status text);
 CREATE TABLE voice_notes(id uuid PRIMARY KEY,beautician_id uuid,ai_action_ids uuid[],transcript text);
 CREATE TABLE content_preparations(id uuid PRIMARY KEY,beautician_id uuid,request jsonb,details jsonb,post_ids uuid[]);
 CREATE TABLE content_team_runs(id uuid PRIMARY KEY,beautician_id uuid,source_snapshot jsonb,stages jsonb);
 CREATE TABLE membership_billing_enrolments(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id),purchaser_name text,purchaser_email text,management_token_hash text,status text);
 CREATE TABLE gift_voucher_orders(id uuid PRIMARY KEY,beautician_id uuid REFERENCES beauticians(id),purchaser_name text,purchaser_email text,recipient_name text,recipient_email text,token_hash text,status text);
 CREATE FUNCTION public.get_my_beautician_id() RETURNS uuid LANGUAGE sql SECURITY DEFINER AS 'SELECT NULL::uuid';
 GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
 `);
 await db.exec(migration);
 await db.exec(linkedMigration);
 await db.exec(evidenceMigration);
 await db.exec(commerceMigration);
},15000);
afterAll(async()=>{await db?.close();});
beforeEach(async()=>{
 await db.exec(`BEGIN;
 INSERT INTO beauticians VALUES('${owner}','${owner}','{"examples":[{"text":"private old source"}]}',now(),0),('${other}','${other}',NULL,NULL,0);
 INSERT INTO clients(id,beautician_id,first_name,email,phone,instagram_username,date_of_birth,tags,notes)
 VALUES('${client}','${owner}','Client','client@example.test','07700900001','private-ig','2000-01-01',ARRAY['private tag'],'private note'),('${neighbor}','${other}','Other','other@example.test',NULL,NULL,NULL,NULL,NULL);
 INSERT INTO appointments VALUES('${appt}','${owner}','${client}',now()-interval '1 day','completed',4500,'private note','medical detail','client@example.test',gen_random_uuid());
 INSERT INTO transactions VALUES('${appt}','${owner}','${client}',4500,'Client paid','${appt}');
 INSERT INTO messages VALUES('${client}','${owner}','${client}','private client words','${owner}/before-after/a.jpg'),('${neighbor}','${other}','${neighbor}','other words',NULL);
 INSERT INTO storage.objects VALUES('florrie-private','${owner}/before-after/a.jpg');
 INSERT INTO voice_metrics VALUES('${client}','${owner}','${client}','private draft'),('${neighbor}','${other}','${neighbor}','other draft');
 INSERT INTO outbound_sends VALUES('${client}','${owner}','${client}','pending reminder');
 INSERT INTO patch_tests VALUES('${client}','${owner}','${client}','private reaction',NULL);
 INSERT INTO consultations VALUES('${client}','${owner}','${client}','private health','["${owner}/before-after/a.jpg"]');
 INSERT INTO client_portal_tokens VALUES('${client}','${owner}','${client}','secret old portal');
 INSERT INTO consultation_responses VALUES('${client}','${owner}','${client}','{"health":"private"}','private signature','{"notes":"private"}','{"answer":"private"}','https://old-form','old-secret',now()+interval '1 day',NULL);
 INSERT INTO deleted_appointments VALUES('${appt}','${owner}','${client}','{"client_notes":"private history"}');
 INSERT INTO _backup_client_notes_20260803 VALUES('${appt}','private backup');
 INSERT INTO knowledge_entries VALUES('${client}','${owner}','private question','private learned answer',true,now()),('${neighbor}','${other}','other question','other answer',true,now());
 INSERT INTO ai_actions(id,beautician_id,client_id,message_id) VALUES('${appt}','${owner}',NULL,'${client}');
 INSERT INTO completion_receipt_events VALUES('${appt}','${owner}','${appt}','{"description":"private original name","amount_cents":4500}');
 INSERT INTO knowledge_suggestions VALUES('${client}','${owner}','${client}','${client}');
 `);
});
afterEach(async()=>{await db.exec('ROLLBACK');});
const begin=async(o=owner,c=client)=>(await db.query('SELECT to_jsonb(public.begin_client_erasure($1,$2)) AS job',[o,c])).rows[0].job;
async function savepoint(work){await db.exec('SAVEPOINT attempt');try{return await work();}finally{await db.exec('ROLLBACK TO SAVEPOINT attempt');}}

describe('client erasure transaction and boundaries',()=>{
 it('clears direct and derived client data, retains numeric history, and saves attachment recovery first',async()=>{
  const job=await begin();
  expect(job.status).toBe('pending_storage');expect(JSON.stringify(job.assets)).toContain('/before-after/a.jpg');
  const c=(await db.query('SELECT * FROM clients WHERE id=$1',[client])).rows[0];
  expect(c).toMatchObject({first_name:'Deleted client',email:null,phone:null,instagram_username:null,date_of_birth:null,tags:[],notes:null});expect(c.deleted_at).toBeTruthy();
  for(const table of ['messages','voice_metrics','outbound_sends','patch_tests','consultations','client_portal_tokens']) expect((await db.query(`SELECT count(*)::int AS n FROM ${table} WHERE client_id=$1`,[client])).rows[0].n).toBe(0);
  expect((await db.query('SELECT price_cents,client_notes,beautician_notes,client_email,management_token FROM appointments WHERE id=$1',[appt])).rows[0]).toEqual({price_cents:4500,client_notes:null,beautician_notes:null,client_email:null,management_token:null});
  expect((await db.query('SELECT amount_cents,description FROM transactions')).rows[0]).toEqual({amount_cents:4500,description:'Deleted client'});
  expect((await db.query('SELECT answers,signature_data,form_snapshot,booking_care FROM consultation_responses')).rows[0]).toEqual({answers:null,signature_data:null,form_snapshot:null,booking_care:null});
  expect((await db.query('SELECT token FROM consultation_responses')).rows[0].token).not.toBe('old-secret');
  expect((await db.query('SELECT row_snapshot FROM deleted_appointments')).rows[0].row_snapshot).toEqual({});
  expect((await db.query('SELECT * FROM _backup_client_notes_20260803')).rows).toEqual([]);
  expect((await db.query('SELECT content,is_active FROM knowledge_entries WHERE id=$1',[client])).rows[0]).toEqual({content:'',is_active:false});
  expect((await db.query('SELECT voice_profile,client_erasure_version FROM beauticians WHERE id=$1',[owner])).rows[0]).toEqual({voice_profile:null,client_erasure_version:1});
  expect((await db.query('SELECT content FROM messages WHERE id=$1',[neighbor])).rows[0].content).toBe('other words');
  expect((await db.query('SELECT content FROM knowledge_entries WHERE id=$1',[neighbor])).rows[0].content).toBe('other answer');
 });
 it('rejects a foreign client without changing either salon',async()=>{
  await expect(savepoint(()=>begin(other,client))).rejects.toMatchObject({code:'P0002'});
  expect((await db.query('SELECT first_name FROM clients WHERE id=$1',[client])).rows[0].first_name).toBe('Client');
 });
 it.each(['confirmed','pending'])('keeps all records intact while a future %s booking exists',async status=>{
  await db.query('UPDATE appointments SET starts_at=now()+interval \'1 day\',status=$1',[status]);
  await expect(savepoint(()=>begin())).rejects.toMatchObject({code:'23514'});
  expect((await db.query('SELECT count(*)::int AS n FROM client_erasure_jobs')).rows[0].n).toBe(0);
  expect((await db.query('SELECT content FROM messages WHERE id=$1',[client])).rows[0].content).toBe('private client words');
 });
 it('blocks unfinished refund operations before erasure',async()=>{
  await db.query('INSERT INTO reschedule_payment_operations VALUES($1,$2,$3,$4)',[appt,owner,client,'refund_pending']);
  await expect(savepoint(()=>begin())).rejects.toMatchObject({code:'23514'});
 });
 it('reuses the saved job and does not lose references on retry',async()=>{
  const job=await begin();expect(await begin()).toEqual(job);
  expect((await db.query('SELECT client_erasure_version FROM beauticians WHERE id=$1',[owner])).rows[0].client_erasure_version).toBe(1);
 });
 it('stops delayed AI writes, old message imports and new bookings against the erased client',async()=>{
  await begin();
  for(const table of ['messages','client_intelligence','outbound_sends','appointments'])
   await expect(savepoint(()=>db.query(`INSERT INTO ${table}(id,beautician_id,client_id) VALUES(gen_random_uuid(),$1,$2)`,[owner,client]))).rejects.toMatchObject({code:'23514'});
  await db.query('INSERT INTO messages(id,beautician_id,client_id,content) VALUES(gen_random_uuid(),$1,$2,$3)',[other,neighbor,'still works']);
 });
 it('does not confirm Storage deletion while an owned object remains',async()=>{
  const job=await begin();await db.query('SELECT claim_client_erasure($1,$2)',[job.id,lease]);
  const objects=[{bucket:'florrie-private',key:`${owner}/before-after/a.jpg`}];
  await expect(savepoint(()=>db.query('SELECT finish_client_erasure_storage($1,$2,$3,$4)',[job.id,lease,objects,[]]))).rejects.toThrow('not confirmed');
  expect((await db.query('SELECT status,assets FROM client_erasure_jobs')).rows[0]).toMatchObject({status:'pending_storage',assets:job.assets});
  await db.exec('DELETE FROM storage.objects');
  const done=(await db.query('SELECT to_jsonb(finish_client_erasure_storage($1,$2,$3,$4)) AS job',[job.id,lease,objects,[]])).rows[0].job;
  expect(done).toMatchObject({status:'completed',assets:[],storage_verified:true});
 });
 it('keeps provider and published material pending for an operator instead of claiming remote erasure',async()=>{
  await db.query('UPDATE clients SET stripe_customer_id=$1 WHERE id=$2',['cus_demo',client]);
  await db.query('INSERT INTO content_posts(id,beautician_id,client_id,platform,external_post_id) VALUES($1,$2,$3,$4,$5)',[client,owner,client,'instagram','published_demo']);
  const job=await begin();expect(job.review_items.map(i=>i.type)).toEqual(['provider_record','published_content']);
  await db.query('SELECT claim_client_erasure($1,$2)',[job.id,lease]);await db.exec('DELETE FROM storage.objects');
  const done=(await db.query('SELECT to_jsonb(finish_client_erasure_storage($1,$2,$3,$4)) AS job',[job.id,lease,[],[{type:'attachment',reference:'https://external.example/image.jpg'}]])).rows[0].job;
  expect(done.status).toBe('needs_review');expect(done.completed_at).toBeNull();expect(done.review_items).toHaveLength(3);
 });
 it('denies browser and anonymous access to cleanup functions and recovery data',async()=>{
  const job=await begin();
  for(const role of ['anon','authenticated']) {
   await expect(savepoint(async()=>{await db.exec(`SET LOCAL ROLE ${role}`);return db.query('SELECT begin_client_erasure($1,$2)',[owner,client]);})).rejects.toMatchObject({code:'42501'});
   await expect(savepoint(async()=>{await db.exec(`SET LOCAL ROLE ${role}`);return db.query('SELECT * FROM client_erasure_jobs WHERE id=$1',[job.id]);})).rejects.toMatchObject({code:'42501'});
  }
 });
});

it('redacts late copied PII while allowing payment/status amounts to update',async()=>{
 await begin();
 await db.query('UPDATE appointments SET price_cents=4600,status=$1,client_email=$2,client_notes=$3,management_token=gen_random_uuid() WHERE id=$4',['completed','restored@example.test','restored note',appt]);
 expect((await db.query('SELECT price_cents,client_email,client_notes,management_token FROM appointments WHERE id=$1',[appt])).rows[0]).toEqual({price_cents:4600,client_email:null,client_notes:null,management_token:null});
 await db.query('UPDATE clients SET first_name=$1,email=$2,deleted_at=NULL WHERE id=$3',['Restored','restored@example.test',client]);
 expect((await db.query('SELECT first_name,email,deleted_at FROM clients WHERE id=$1',[client])).rows[0]).toMatchObject({first_name:'Deleted client',email:null});
 expect((await db.query('SELECT deleted_at FROM clients WHERE id=$1',[client])).rows[0].deleted_at).toBeTruthy();
 await db.exec(`UPDATE consultation_responses SET answers='{"restored":"health"}',token='restored'; UPDATE transactions SET amount_cents=4600,description='restored name';`);
 expect((await db.query('SELECT answers,token FROM consultation_responses')).rows[0].answers).toBeNull();
 expect((await db.query('SELECT token FROM consultation_responses')).rows[0].token).not.toBe('restored');
 expect((await db.query('SELECT amount_cents,description FROM transactions')).rows[0]).toEqual({amount_cents:4600,description:'Deleted client'});
 expect((await db.query('SELECT original_transaction FROM completion_receipt_events')).rows[0].original_transaction).toEqual({description:'Deleted client',amount_cents:4500});
});
it('does not confuse a versioned bucket delete marker with erasure',async()=>{
 const job=await begin();await db.query('SELECT claim_client_erasure($1,$2)',[job.id,lease]);
 await db.exec("DELETE FROM storage.objects; UPDATE storage.buckets SET versioning_status='ENABLED'");
 await expect(savepoint(()=>db.query('SELECT finish_client_erasure_storage($1,$2,$3,$4)',[job.id,lease,[{bucket:'florrie-private',key:`${owner}/before-after/a.jpg`}],[]]))).rejects.toThrow('Versioned attachment');
 expect((await db.query('SELECT status FROM client_erasure_jobs')).rows[0].status).toBe('pending_storage');
});

it('removes a testimonial post and its learned wording linked only through a client review',async()=>{
 await db.query('INSERT INTO reviews(id,beautician_id,client_id,comment) VALUES($1,$2,$3,$4)',[client,owner,client,'private praise']);
 await db.query('INSERT INTO content_posts(id,beautician_id,caption,image_url) VALUES($1,$2,$3,$4)',[appt,owner,'private praise',`${owner}/gallery/review.jpg`]);
 await db.query('INSERT INTO review_post_permissions VALUES($1,$2,$3)',[appt,client,owner]);
 await db.query('INSERT INTO content_voice_rules VALUES($1,$2,$3,$4)',[appt,owner,appt,'private wording']);
 const job=await begin();
 expect(JSON.stringify(job.assets)).toContain('gallery/review.jpg');
 expect((await db.query('SELECT * FROM content_posts')).rows).toEqual([]);
 expect((await db.query('SELECT * FROM content_voice_rules')).rows).toEqual([]);
});

it('redacts financial descriptions copied without client_id and both original receipt snapshots',async()=>{
 await db.exec(`UPDATE transactions SET client_id=NULL; INSERT INTO money_receipt_confirmations VALUES('${appt}','${owner}','{"description":"private original name","amount_cents":4500}');`);
 await begin();
 expect((await db.query('SELECT description FROM transactions')).rows[0].description).toBe('Deleted client');
 expect((await db.query('SELECT original_transaction FROM money_receipt_confirmations')).rows[0].original_transaction).toEqual({description:'Deleted client',amount_cents:4500});
 await db.exec(`UPDATE transactions SET description='restored'; UPDATE money_receipt_confirmations SET original_transaction='{"description":"restored","amount_cents":4600}'; UPDATE completion_receipt_events SET original_transaction='{"description":"restored","amount_cents":4700}';`);
 expect((await db.query('SELECT description FROM transactions')).rows[0].description).toBe('Deleted client');
 expect((await db.query('SELECT original_transaction FROM money_receipt_confirmations')).rows[0].original_transaction).toEqual({description:'Deleted client',amount_cents:4600});
 expect((await db.query('SELECT original_transaction FROM completion_receipt_events')).rows[0].original_transaction).toEqual({description:'Deleted client',amount_cents:4700});
});
it('traces source-photo descendants and holds published ones for provider cleanup',async()=>{
 await db.query('INSERT INTO content_posts(id,beautician_id,client_id,image_url) VALUES($1,$2,$3,$4)',[client,owner,client,`${owner}/gallery/source.jpg`]);
 await db.query('INSERT INTO content_posts(id,beautician_id,media,external_post_id,platform) VALUES($1,$2,$3,$4,$5)',[appt,owner,{type:'photo',photo_id:client},'published-derived','instagram']);
 await db.query('INSERT INTO content_posts(id,beautician_id,history) VALUES($1,$2,$3)',[lease,owner,[{media:{layout:{photo_ids:[appt]}}}]]);
 const job=await begin();
 expect((await db.query('SELECT * FROM content_posts')).rows).toEqual([]);
 expect(job.content_post_ids.sort()).toEqual([client,appt,lease].sort());
 expect(job.review_items).toContainEqual({type:'published_content',id:appt,platform:'instagram',external_id:'published-derived'});
 await db.query('SELECT claim_client_erasure($1,$2)',[job.id,lease]);await db.exec('DELETE FROM storage.objects');
 await db.query('SELECT finish_client_erasure_storage($1,$2,$3,$4)',[job.id,lease,[],[]]);
 for(const material of [{photo_id:client},{layout:{photo_ids:[appt]}},{url:`${owner}/gallery/source.jpg`}])
  await expect(savepoint(()=>db.query('INSERT INTO content_posts(id,beautician_id,media) VALUES(gen_random_uuid(),$1,$2)',[owner,material]))).rejects.toMatchObject({code:'23514'});
});
it('allows unrelated posts to reuse captions and layout labels after a client erasure',async()=>{
 const path=`${owner}/gallery/private.jpg`;
 const history=[{caption:'Beautiful brows',media:{type:'image',layout:{kind:'split',before_url:path}},link_url:'https://salon.example/book'}];
 await db.query('INSERT INTO content_posts(id,beautician_id,client_id,history) VALUES($1,$2,$3,$4)',[client,owner,client,history]);
 const job=await begin();
 const refs=(await db.query('SELECT client_erasure_asset_references($1) AS ref',[history])).rows.map(r=>r.ref);
 expect(refs).toEqual([path]);
 expect(job.asset_hashes).toHaveLength(2); // The linked photo and existing message attachment.
 await db.query('INSERT INTO content_posts(id,beautician_id,caption,media,history) VALUES(gen_random_uuid(),$1,$2,$3,$4)',
  [owner,'Beautiful brows',{type:'image',layout:{kind:'split',before_url:`${owner}/gallery/new.jpg`}},[{caption:'Beautiful brows',media:{type:'image'}}]]);
 await expect(savepoint(()=>db.query('INSERT INTO content_posts(id,beautician_id,media) VALUES(gen_random_uuid(),$1,$2)',
  [owner,{type:'image',layout:{kind:'split',before_url:path}}]))).rejects.toMatchObject({code:'23514'});
});

it('redacts only the referred client and removes them from campaigns, including late writes',async()=>{
 await db.query('INSERT INTO referrals VALUES($1,$2,$3,$4,$5,$6,$7,100)',[appt,owner,neighbor,client,'Private','client@example.test','07700900001']);
 await db.query('INSERT INTO referrals VALUES($1,$2,$3,$4,$5,$6,$7,200)',[lease,owner,client,neighbor,'Other person','other@example.test','07700900002']);
 await db.query('INSERT INTO campaigns VALUES($1,$2,$3,$4)',[client,owner,[client,neighbor],'Mixed copy needs review']);
 const job=await begin();
 expect(job.review_items).toContainEqual({type:'campaign_copy',id:client});
 expect((await db.query('SELECT referred_name,referred_email,referred_phone,referrer_reward_cents FROM referrals WHERE id=$1',[appt])).rows[0]).toEqual({referred_name:null,referred_email:null,referred_phone:null,referrer_reward_cents:100});
 expect((await db.query('SELECT referred_name FROM referrals WHERE id=$1',[lease])).rows[0].referred_name).toBe('Other person');
 expect((await db.query('SELECT target_client_ids FROM campaigns')).rows[0].target_client_ids).toEqual([neighbor]);
 await db.query('UPDATE referrals SET referred_email=$1 WHERE id=$2',['restored@example.test',appt]);
 await db.query('UPDATE campaigns SET target_client_ids=$1',[[client,neighbor]]);
 expect((await db.query('SELECT referred_email FROM referrals WHERE id=$1',[appt])).rows[0].referred_email).toBeNull();
 expect((await db.query('SELECT target_client_ids FROM campaigns')).rows[0].target_client_ids).toEqual([neighbor]);
});
it('holds shared vouchers, unlinked referral identities and voice recordings for review without deleting someone else',async()=>{
 await db.query('INSERT INTO gift_vouchers VALUES($1,$2,$3,$4,$5,$6,$7,$8,2500)',[client,owner,client,'buyer@example.test','Another buyer','client@example.test','Client','Shared gift']);
 await db.query('INSERT INTO referrals VALUES($1,$2,$3,NULL,$4,$5,NULL,50)',[client,owner,neighbor,'Possible client','client@example.test']);
 await db.query('INSERT INTO voice_notes VALUES($1,$2,$3,$4)',[client,owner,[appt],'Recording with more than one client']);
 const job=await begin();
 expect(job.review_items).toEqual(expect.arrayContaining([{type:'gift_voucher_identity',id:client},{type:'referral_identity',id:client},{type:'voice_note',id:client}]));
 expect((await db.query('SELECT purchaser_name,amount_cents FROM gift_vouchers')).rows[0]).toEqual({purchaser_name:'Another buyer',amount_cents:2500});
});
it('blocks erasure while a membership can still bill',async()=>{
 await db.query('INSERT INTO membership_subscriptions VALUES($1,$2,$3,$4)',[client,owner,client,'active']);
 await expect(savepoint(()=>begin())).rejects.toThrow('Cancel the active membership');
 expect((await db.query('SELECT email FROM clients WHERE id=$1',[client])).rows[0].email).toBe('client@example.test');
});
it('removes exact Content source snapshots and stops a stale worker restoring them',async()=>{
 await db.query('INSERT INTO content_posts(id,beautician_id,client_id,image_url) VALUES($1,$2,$3,$4)',[client,owner,client,`${owner}/gallery/source.jpg`]);
 await db.query('INSERT INTO content_preparations VALUES($1,$2,$3,$4,$5)',[appt,owner,{photo_ids:[client]},{caption:'Private copied words'},[client]]);
 await db.query('INSERT INTO content_team_runs VALUES($1,$2,$3,$4)',[appt,owner,{sources:[{id:`photo:${client}`,text:'Private caption'}]},[{text:'Private derived words'}]]);
 await db.query('INSERT INTO content_team_runs VALUES($1,$2,$3,$4)',[neighbor,other,{sources:[{id:`photo:${client}`,text:'Other salon record'}]},[]]);
 const job=await begin();
 expect(job.source_reference_ids).toContain(client);
 expect((await db.query('SELECT * FROM content_preparations')).rows).toEqual([]);
 expect((await db.query('SELECT id FROM content_team_runs')).rows.map(r=>r.id)).toEqual([neighbor]);
 await expect(savepoint(()=>db.query('INSERT INTO content_team_runs VALUES($1,$2,$3,$4)',[lease,owner,{sources:[{id:`photo:${client}`,text:'Restored'}]},[]]))).rejects.toMatchObject({code:'23514'});
 await expect(savepoint(()=>db.query('INSERT INTO content_preparations VALUES($1,$2,$3,$4,$5)',[lease,owner,{review_id:client},{},[]]))).rejects.toMatchObject({code:'23514'});
});
it('tracks media in saved revisions and reels without treating an editor note as an attachment',async()=>{
 await db.exec('ALTER TABLE content_posts ADD COLUMN reel jsonb');
 const revision={media:{image_url:`${owner}/gallery/revision.jpg`},note:'An editor note'};
 const reel={frames:[{video_url:`${owner}/gallery/reel.mp4`}]};
 await db.query('INSERT INTO content_posts(id,beautician_id,client_id,last_revision,reel) VALUES($1,$2,$3,$4,$5)',[client,owner,client,revision,reel]);
 const job=await begin();
 expect(JSON.stringify(job.assets)).toContain('revision.jpg');expect(JSON.stringify(job.assets)).toContain('reel.mp4');
 const refs=(await db.query('SELECT client_erasure_asset_references($1) AS ref',[job.assets])).rows.map(r=>r.ref);
 expect(refs).toEqual(expect.arrayContaining([`${owner}/gallery/revision.jpg`,`${owner}/gallery/reel.mp4`]));
 await expect(savepoint(()=>db.query('INSERT INTO content_posts(id,beautician_id,last_revision) VALUES($1,$2,$3)',[lease,owner,revision]))).rejects.toMatchObject({code:'23514'});
});

it('protects legacy erased clients when the new source list was not populated',async()=>{
 const job=await begin();
 await db.query('UPDATE client_erasure_jobs SET source_reference_ids=$1,content_post_ids=$2 WHERE id=$3',[[],[appt],job.id]);
 for(const sourceId of [client,appt])
  await expect(savepoint(()=>db.query('INSERT INTO content_preparations VALUES($1,$2,$3,$4,$5)',[lease,owner,{photo_ids:[sourceId]},{},[]]))).rejects.toMatchObject({code:'23514'});
});

const commerceItem=(type,id)=>({type,id,reason:'email_match_requires_identity_review'});
async function commerce({o=owner,membershipEmail='client@example.test',buyerEmail='client@example.test',recipientEmail='other@example.test'}={}) {
 await db.query('INSERT INTO membership_billing_enrolments VALUES($1,$2,$3,$4,$5,$6)',[client,o,'Private purchaser',membershipEmail,'private-management-token-hash','active']);
 await db.query('INSERT INTO gift_voucher_orders VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[appt,o,'Private buyer',buyerEmail,'Private recipient',recipientEmail,'private-order-token-hash','paid']);
}
async function commerceSnapshot() {
 return {memberships:(await db.query('SELECT * FROM membership_billing_enrolments ORDER BY id')).rows,
  vouchers:(await db.query('SELECT * FROM gift_voucher_orders ORDER BY id')).rows};
}
async function finishStorage(job) {
 await db.query('SELECT claim_client_erasure($1,$2)',[job.id,lease]);
 await db.exec('DELETE FROM storage.objects');
 return (await db.query('SELECT to_jsonb(finish_client_erasure_storage($1,$2,$3,$4)) AS job',[job.id,lease,[],[]])).rows[0].job;
}

describe('unlinked commerce identity review during client erasure',()=>{
 it('captures normalized owner email matches before anonymisation, preserves contracts and holds completion for review',async()=>{
  await commerce({membershipEmail:' CLIENT@example.TEST ',buyerEmail:'CLIENT@EXAMPLE.TEST',recipientEmail:' client@example.test '});
  const before=await commerceSnapshot();
  await db.exec('SET LOCAL ROLE service_role');
  const job=await begin();
  expect(job.review_items).toEqual([commerceItem('membership_billing',client),commerceItem('voucher_purchase',appt)]);
  expect((await db.query('SELECT email FROM clients WHERE id=$1',[client])).rows[0].email).toBeNull();
  expect((await begin()).review_items).toEqual(job.review_items);
  expect(await commerceSnapshot()).toEqual(before);
  const done=await finishStorage(job);
  expect(done).toMatchObject({status:'needs_review',storage_verified:true,completed_at:null,completion_result:null});
  expect(done.review_items).toEqual(job.review_items);
  const output=JSON.stringify(done.review_items);
  for(const secret of ['@','Private','private-management-token','private-order-token','purchaser_email','recipient_email']) expect(output).not.toContain(secret);
 });
 it('finds a recipient match without treating the purchaser as the erased person',async()=>{
  await commerce({membershipEmail:'unrelated@example.test',buyerEmail:'payer@example.test',recipientEmail:'client@example.test'});
  const before=await commerceSnapshot();const job=await begin();
  expect(job.review_items).toEqual([commerceItem('voucher_purchase',appt)]);
  expect(await commerceSnapshot()).toEqual(before);
 });
 it('never imports another artist’s same-email contracts into the review',async()=>{
  await commerce({o:other,recipientEmail:'client@example.test'});
  const before=await commerceSnapshot();const job=await begin();
  expect(job.review_items).toEqual([]);expect((await finishStorage(job)).status).toBe('completed');
  expect(await commerceSnapshot()).toEqual(before);
 });
 it('rejects a direct mismatched owner/client job without revealing a matching purchase',async()=>{
  await commerce();
  await expect(savepoint(()=>db.query('INSERT INTO client_erasure_jobs(beautician_id,client_id) VALUES($1,$2)',[other,client]))).rejects.toMatchObject({code:'P0002'});
  expect((await db.query('SELECT * FROM client_erasure_jobs')).rows).toEqual([]);
 });
 it('flags shared-email ambiguity for each client while leaving the other client and purchases intact',async()=>{
  await commerce();
  await db.query('INSERT INTO clients(id,beautician_id,first_name,email) VALUES($1,$2,$3,$4)',[lease,owner,'Different person','client@example.test']);
  const before=await commerceSnapshot();const first=await begin();
  expect((await db.query('SELECT first_name,email,deleted_at FROM clients WHERE id=$1',[lease])).rows[0]).toEqual({first_name:'Different person',email:'client@example.test',deleted_at:null});
  const second=await begin(owner,lease);
  expect(second.id).not.toBe(first.id);expect(second.review_items).toEqual(first.review_items);
  expect(first.review_items).toHaveLength(2);expect(await commerceSnapshot()).toEqual(before);
 });
 it.each([null,'','   ','different@example.test'])('does not match a missing or different email (%j)',async email=>{
  await commerce();await db.query('UPDATE clients SET email=$1,first_name=$2 WHERE id=$3',[email,'Private purchaser',client]);
  const job=await begin();expect(job.review_items).toEqual([]);expect((await finishStorage(job)).status).toBe('completed');
 });
 it('keeps existing evidence review compatible with the new item types',async()=>{
  await commerce();const before=await commerceSnapshot();const job=await begin();await finishStorage(job);
  const inventory=(await db.query('SELECT client_erasure_review_inventory($1,$2) AS result',[owner,job.id])).rows[0].result;
  expect(inventory.items.map(r=>r.item)).toEqual(job.review_items);
  let result;
  for(const [index,item] of inventory.items.entries()) {
   result=(await db.query('SELECT confirm_client_erasure_review($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
    [owner,job.id,index,item.item_hash,'not_subject',`CASE-COMMERCE-${index}`,'test.operator',null,null])).rows[0].result;
  }
  expect(result).toMatchObject({status:'completed',completion_result:'erased',reviewed_items:2});
  expect((await db.query('SELECT item_type,action FROM client_erasure_review_evidence ORDER BY item_index')).rows).toEqual([
   {item_type:'membership_billing',action:'not_subject'},{item_type:'voucher_purchase',action:'not_subject'}]);
  expect(await commerceSnapshot()).toEqual(before);
 });
});
