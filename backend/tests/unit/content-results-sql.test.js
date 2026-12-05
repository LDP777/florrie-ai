import {beforeAll,afterAll,beforeEach,afterEach,describe,it,expect} from 'vitest';
import {bookingSchema} from '../../src/lib/schemas.js';
import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
const sql=readFileSync(new URL('../../../supabase/migrations/20260927_reviews_content_connections.sql',import.meta.url),'utf8');
const owner='11111111-1111-4111-8111-111111111111',other='22222222-2222-4222-8222-222222222222';
let db,post,review,appointment,campaign;
beforeAll(async()=>{
 db=new PGlite();
 await db.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
 CREATE TABLE beauticians(id uuid PRIMARY KEY DEFAULT gen_random_uuid());
 CREATE TABLE content_posts(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id),caption text,platform text,post_type text,status text);
 CREATE TABLE appointments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id),status text,price_cents integer,created_at timestamptz DEFAULT now());
 CREATE TABLE reviews(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id),comment text,is_public boolean,platform text);`);
 await db.exec(sql);await db.exec(sql);
 await db.exec(`alter table beauticians add booking_slug text unique;
 alter table appointments add client_id uuid, add starts_at timestamptz, add stripe_payment_intent_id text;
 alter table content_posts add deleted_at timestamptz;
 create table clients(id uuid primary key,beautician_id uuid,email text,instagram_id text,blocked_at timestamptz,archived_at timestamptz,deleted_at timestamptz);
 create table messages(id uuid primary key);
 create table transactions(appointment_id uuid,client_id uuid,beautician_id uuid,stripe_payment_intent_id text,amount_cents int,type text,status text,created_at timestamptz default now());`);
 await db.exec(readFileSync(new URL('../../../supabase/migrations/20261205014903_connected_salon.sql',import.meta.url),'utf8'));
 await db.exec(readFileSync(new URL('../../../supabase/migrations/20261205142326_keep_card_receipt_history.sql',import.meta.url),'utf8'));
 await db.exec(`create table stripe_events(type text,beautician_id uuid,data jsonb);
 create table deleted_appointments(id uuid primary key,beautician_id uuid,client_id uuid,starts_at timestamptz,stripe_payment_intent_id text);`);
 await db.exec(readFileSync(new URL('../../../supabase/migrations/20261205142705_identify_receipts_for_deleted_bookings.sql',import.meta.url),'utf8'));
},20000);
afterAll(()=>db.close());
beforeEach(async()=>{
 await db.exec('BEGIN');await db.query('INSERT INTO beauticians(id) VALUES($1),($2)',[owner,other]);
 post=(await db.query("INSERT INTO content_posts(beautician_id,caption,platform,post_type,status) VALUES($1,'Fictional post','instagram','general','draft') RETURNING id",[owner])).rows[0].id;
 review=(await db.query("INSERT INTO reviews(beautician_id,comment,is_public,platform) VALUES($1,'A fictional kind review',true,'florrie') RETURNING id",[owner])).rows[0].id;
 appointment=(await db.query("INSERT INTO appointments(beautician_id,status,price_cents) VALUES($1,'pending',3000) RETURNING id",[owner])).rows[0].id;
 campaign=(await db.query('INSERT INTO content_campaigns(beautician_id,post_id) VALUES($1,$2) RETURNING *',[owner,post])).rows[0];
});
afterEach(()=>db.exec('ROLLBACK'));
const record=(o=owner,t=campaign.token)=>db.query('SELECT record_content_booking($1,$2,$3) ok',[o,appointment,t]);
const results=(o=owner)=>db.query('SELECT * FROM content_booking_results($1)',[o]);
describe('Actual PostgreSQL content storage',()=>{
 it('has no public or direct authenticated table/RPC access',async()=>{
  const r=await db.query("SELECT relname,relrowsecurity,has_table_privilege('anon',oid,'SELECT') anon,has_table_privilege('authenticated',oid,'SELECT,INSERT,UPDATE,DELETE') authenticated FROM pg_class WHERE relname IN ('google_review_connections','content_campaigns','content_booking_sources','review_post_permissions')");expect(r.rows).toHaveLength(4);expect(r.rows.every(v=>v.relrowsecurity&&!v.anon&&!v.authenticated)).toBe(true);
  const f=await db.query("SELECT has_function_privilege('anon','record_content_booking(uuid,uuid,text)','EXECUTE') anon,has_function_privilege('authenticated','create_review_post(uuid,uuid,text)','EXECUTE') authenticated");expect(f.rows[0]).toEqual({anon:false,authenticated:false});
 });
 it('rejects another salon and unknown tokens without recording a booking',async()=>{expect((await record(other)).rows[0].ok).toBe(false);expect((await record(owner,'wrong')).rows[0].ok).toBe(false);expect((await results(other)).rows).toEqual([]);expect(Number((await results()).rows[0].pending)).toBe(0);});
 it('counts a booking once, then derives current paid/held/cancelled status',async()=>{expect((await record()).rows[0].ok).toBe(true);expect((await record()).rows[0].ok).toBe(false);let r=(await results()).rows[0];expect([Number(r.pending),Number(r.confirmed),Number(r.booking_value_cents)]).toEqual([1,0,0]);await db.query("UPDATE appointments SET status='confirmed' WHERE id=$1",[appointment]);r=(await results()).rows[0];expect([Number(r.pending),Number(r.confirmed),Number(r.booking_value_cents)]).toEqual([0,1,3000]);await db.query("UPDATE appointments SET status='cancelled_by_client' WHERE id=$1",[appointment]);r=(await results()).rows[0];expect([Number(r.cancelled),Number(r.confirmed),Number(r.booking_value_cents)]).toEqual([1,0,0]);});
 it('keeps historical results after a post is deleted, but stops new attribution',async()=>{await record();await db.query('DELETE FROM content_posts WHERE id=$1',[post]);expect((await record()).rows[0].ok).toBe(false);expect(Number((await results()).rows[0].pending)).toBe(1);});
 it('does not count appointments older than 90 days',async()=>{await record();await db.query("UPDATE appointments SET created_at=now()-interval '91 days' WHERE id=$1",[appointment]);expect(Number((await results()).rows[0].pending)).toBe(0);});
 it('creates exactly one unpublished draft and permission record on retry',async()=>{const create=()=>db.query('SELECT * FROM create_review_post($1,$2,$3)',[owner,review,'A fictional kind review']);const a=(await create()).rows[0],b=(await create()).rows[0];expect(a.id).toBe(b.id);expect(a.status).toBe('draft');expect(a.caption).toBe('“A fictional kind review”\n\nThank you for sharing your experience.');expect((await db.query('SELECT * FROM review_post_permissions')).rows).toHaveLength(1);});
 it.each(['private','google','changed','other'])('rejects %s feedback before saving a testimonial',async kind=>{if(kind==='private')await db.query('UPDATE reviews SET is_public=false WHERE id=$1',[review]);if(kind==='google')await db.query("UPDATE reviews SET platform='google' WHERE id=$1",[review]);await expect(db.query('SELECT * FROM create_review_post($1,$2,$3)',[kind==='other'?other:owner,review,kind==='changed'?'Altered review':'A fictional kind review'])).rejects.toThrow();});
 it('retains the permission record when its source is removed, so publishing can refuse it',async()=>{const p=(await db.query('SELECT * FROM create_review_post($1,$2,$3)',[owner,review,'A fictional kind review'])).rows[0];await db.query('DELETE FROM reviews WHERE id=$1',[review]);expect((await db.query('SELECT review_id FROM review_post_permissions WHERE post_id=$1',[p.id])).rows[0].review_id).toBeNull();});
});

describe('Connected salon checks',()=>{
 const thread='33333333-3333-4333-8333-333333333333',client='44444444-4444-4444-8444-444444444444';
 const claim=async(slug='studio',email='client@example.test')=>(await db.query("select request_salon_profile_link($1,'digest',$2) ok",[slug,email])).rows[0].ok;
 beforeEach(async()=>{
   await db.query("update beauticians set booking_slug=case when id=$1 then 'studio' else 'other' end",[owner]);
   await db.query("insert into clients(id,beautician_id,instagram_id,email) values($1,$3,'social',null),($2,$3,null,'Client@example.test')",[thread,client,owner]);
   await db.query("insert into salon_profile_links(beautician_id,thread_id,invite_hash,expires_at) values($1,$2,'digest',now()+interval '1 day')",[owner,thread]);
 });
 it('requires the right salon, verified address and a single claim, then a separate owner decision',async()=>{
   expect(await claim('other')).toBe(false);
   expect(await claim('studio','wrong@example.test')).toBe(false);
   expect(await claim()).toBe(true);
   expect(await claim()).toBe(false);
   expect((await db.query('select client_id,invite_hash,approved_at from salon_profile_links')).rows).toEqual([{client_id:client,invite_hash:null,approved_at:null}]);
   await db.exec("update salon_profile_links set approved_at=now(); update clients set email='different@example.test' where instagram_id is null");
   expect((await db.query('select * from salon_profile_links')).rows).toEqual([]);
 });
 it('refuses duplicate addresses, expired invitations and cross-salon matching',async()=>{
   await db.query("insert into clients(id,beautician_id,email) values(gen_random_uuid(),$1,'client@example.test')",[owner]);
   expect(await claim()).toBe(false);
   await db.query("update clients set beautician_id=$1 where instagram_id is null",[other]);
   expect(await claim()).toBe(false);
   await db.query("update clients set beautician_id=$1 where id=$2",[owner,client]);
   await db.exec("update salon_profile_links set expires_at=now()-interval '1 hour'");
   expect(await claim()).toBe(false);
 });
 it('keeps older unmatched receipts in Ledger, isolates salons, masks references and keeps Today recent',async()=>{
   await db.query(`insert into transactions values
     (null,null,$1,'pi_old_12345678',1700,'deposit','completed',now()-interval '31 days'),
     (null,null,$1,'pi_old_12345678',1700,'deposit','completed',now()-interval '31 days'),
     (null,null,$1,'pi_new_12345678',2100,'full_payment','completed',now()),
     (null,null,$2,'pi_other_00000000',3400,'deposit','completed',now()),
     (null,null,$1,'pi_failed_00000000',100,'deposit','failed',now())`,[owner,other]);
   const history='select row_index::int as n,reference,pence::int,issue from salon_card_receipt_issues($1,null) order by row_index';
   expect((await db.query(history,[owner])).rows).toEqual([
     {n:1,reference:'12345678',pence:2100,issue:'unlinked'},
     {n:2,reference:'12345678',pence:1700,issue:'unlinked'},
   ]);
   expect((await db.query(history+' limit 1 offset 1',[owner])).rows[0].pence).toBe(1700);
   expect((await db.query('select pence::int from salon_receipt_checks($1)',[owner])).rows).toEqual([{pence:2100}]);
   for(const [role,allowed] of [['anon',false],['authenticated',false],['service_role',true]]) {
     const {rows}=await db.query("select has_function_privilege($1,'public.salon_card_receipt_issues(uuid,timestamptz)','execute') ok",[role]);
     expect(rows[0].ok).toBe(allowed);
   }
 });
 it('separates deleted bookings only with matching live Stripe evidence and never revives the visit',async()=>{
   const original='88888888-8888-4888-8888-888888888888';
   await db.query("insert into transactions values(null,$1,$2,'pi_historic',1700,'deposit','completed',now())",[client,owner]);
   await db.query("insert into deleted_appointments values($1,$2,$3,'2026-07-14 11:00Z',null)",[original,owner,client]);
   const event={id:'pi_historic',status:'succeeded',currency:'gbp',amount_received:1700,livemode:true,
     metadata:{appointment_id:original,beautician_id:owner,client_id:client}};
   const add=(obj,who=owner)=>db.query("insert into stripe_events values('payment_intent.succeeded',$1,$2)",[who,obj]);
   const rows=async()=> (await db.query('select issue,appointment_id,visit_day from salon_card_receipt_issues($1,null)',[owner])).rows;
   const unresolved=async()=>expect((await rows())[0].issue).toBe('unlinked');
   await unresolved();
   await add(event,other);
   await unresolved();
   for(const mismatch of [{currency:'usd'},{amount_received:1699},{livemode:false},{status:'pending'},
      {metadata:{...event.metadata,client_id:thread}},{metadata:{...event.metadata,beautician_id:other}},
      {metadata:{...event.metadata,appointment_id:appointment}},{metadata:{}}]){
     await add({...event,...mismatch});
     await unresolved();
     await db.exec('delete from stripe_events');
   }
   await add({data:{object:event}});
   expect(await rows()).toEqual([{issue:'deleted',appointment_id:null,visit_day:'2026-07-14'}]);
   expect((await db.query('select * from salon_receipt_checks($1)',[owner])).rows).toEqual([]);
   await add({...event,metadata:{...event.metadata,appointment_id:appointment}});
   await unresolved();
   await db.exec('delete from stripe_events');
   await add(event);
   await db.exec("update deleted_appointments set stripe_payment_intent_id='pi_other'");
   await unresolved();
   await db.query('update deleted_appointments set stripe_payment_intent_id=null,beautician_id=$1',[other]);
   await unresolved();
 });
 it('denies direct access to visitors and signed-in clients',async()=>{
   for(const role of ['anon','authenticated']){
     const {rows}=await db.query(`select has_function_privilege($1,'public.request_salon_profile_link(text,text,text)','execute') claim,
       has_function_privilege($1,'public.campaign_signals(uuid,date)','execute') report,
       has_function_privilege($1,'public.record_campaign_open(text,text)','execute') track,
       has_table_privilege($1,'salon_profile_links','select') profiles,has_table_privilege($1,'content_enquiries','insert') tag`,[role]);
     expect(Object.values(rows[0]).every(v=>v===false)).toBe(true);
   }
 });
 it('preserves the post from booking validation to confirmed card results, including replays and cancellation',async()=>{
   const booking={treatment_id:post,starts_at:'2027-04-01T12:30',client_name:'Test',client_phone:'01234567890',content_source:campaign.token,profile_invite:'b'.repeat(64)};
   const valid=bookingSchema.parse(booking);
   expect(valid.profile_invite).toBe(booking.profile_invite);
   expect(bookingSchema.parse({...booking,content_source:'bad'}).content_source).toBeUndefined();
   expect((await record(owner,valid.content_source)).rows[0].ok).toBe(true);
   expect((await record(owner,valid.content_source)).rows[0].ok).toBe(false);
   for(const slug of ['other','studio','studio'])await db.query('select record_campaign_open($1,$2)',[slug,campaign.token]);
   await db.query('update appointments set client_id=$1',[client]);
   await db.query(`insert into transactions values($1,$2,$3,'pi_one',600,'deposit','completed'),($1,$2,$3,'pi_one',600,'deposit','completed'),
    ($1,$2,$3,'pi_two',2400,'payment','completed'),($1,$2,$3,null,3000,'payment','completed'),($1,$2,$3,'pi_failed',3000,'deposit','failed'),
    ($1,$2,$4,'pi_foreign',600,'deposit','completed')`,[appointment,client,owner,other]);
   await db.query('insert into messages values ($1)',[thread]);
   await db.query('insert into content_enquiries(beautician_id,campaign_id,client_id,message_id) values ($1,$2,$3,$4)',[owner,campaign.id,client,thread]);
   const results=async(o=owner)=>(await db.query('select opens::int,enquiries::int,deposits::int,card_pence::int from campaign_signals($1,current_date-1)',[o])).rows;
   const issues=async o=>(await db.query('select issue from salon_receipt_checks($1)',[o])).rows;
   expect(await issues(owner)).toEqual([]);
   await db.query("insert into transactions values(null,$1,$2,'pi_absent',700,'deposit','completed')",[client,owner]);
   expect(await issues(owner)).toEqual([{issue:'unlinked'}]);
   expect(await results(other)).toEqual([]);
   expect(await results()).toEqual([{opens:2,enquiries:1,deposits:0,card_pence:0}]);
   await db.exec("update appointments set status='confirmed'");
   expect(await results()).toEqual([{opens:2,enquiries:1,deposits:1,card_pence:3000}]);
   await db.exec("update appointments set status='cancelled'; update clients set deleted_at=now()");
   expect(await results()).toEqual([{opens:2,enquiries:0,deposits:0,card_pence:0}]);
 });
});
