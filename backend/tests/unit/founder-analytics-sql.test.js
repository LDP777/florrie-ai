import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { reconcileTransactions } from '../../src/lib/money-reporting.js';

const migration = readFileSync(new URL('../../../supabase/migrations/20261202033037_founder_analytics_aggregates_v1.sql', import.meta.url), 'utf8');
const audienceMigration=readFileSync(new URL('../../../supabase/migrations/20261202130826_founder_audience_and_launch_waitlist.sql',import.meta.url),'utf8');
const accessMigration=readFileSync(new URL('../../../supabase/migrations/20261202032743_founder_access_boundary.sql',import.meta.url),'utf8');
const schema = readFileSync(new URL('../fixtures/founder-analytics-schema.sql', import.meta.url), 'utf8');
const auth = ['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333','44444444-4444-4444-8444-444444444444'];
const salon = ['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','cccccccc-cccc-4ccc-8ccc-cccccccccccc','dddddddd-dddd-4ddd-8ddd-dddddddddddd'];
const start = '2026-12-01T00:00:00Z', end = '2026-12-02T12:00:00Z';
let db;
beforeAll(async () => { db = new PGlite(); await db.exec(schema); await db.exec(accessMigration); await db.exec(migration); await db.exec(audienceMigration); }, 20000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  await db.exec('BEGIN');
  for (let i=0;i<4;i++) await db.query('INSERT INTO auth.users(id,email,created_at,last_sign_in_at,encrypted_password) VALUES($1,$2,$3,$4,$5)', [auth[i],`owner${i}@example.test`,'2026-11-01T00:00:00Z',end,'PRIVATE_PASSWORD']);
  for (let i=0;i<3;i++) await db.query(`INSERT INTO beauticians(id,auth_id,first_name,business_name,created_at,owner_access_approved,currency,subscription_status,subscription_plan,onboarding_completed_at,working_hours)
    VALUES($1,$2,$3,$4,$5,$6,'gbp','active','florrie','2026-11-01T00:00:00Z','{"mon":{"start":"09:00","end":"17:00"}}')`,[salon[i],auth[i],`Owner ${i}`,`Business ${i}`,'2026-11-01T00:00:00Z',i!==2]);
  await db.query('INSERT INTO founder_account_labels(auth_user_id,kind) VALUES($1,$2)',[auth[1],'internal']);
});
afterEach(async () => { await db.exec('ROLLBACK'); });
const snapshot = (internal=false, id=null) => db.query('SELECT founder_analytics_snapshot($1,$2,$3,$4,$5) AS data',[start,end,end,internal,id]).then(r=>r.rows[0].data);
const directory = (opts={}) => db.query('SELECT founder_analytics_accounts($1,$2,$3,$4,$5,$6,$7,$8,$9) AS data',[start,end,end,opts.internal??false,opts.search??'',opts.status??'all',opts.page??1,opts.limit??25,opts.id??null]).then(r=>r.rows[0].data);
const insert = async (table,row) => db.query(`INSERT INTO ${table}(${Object.keys(row).join(',')}) VALUES(${Object.keys(row).map((_,i)=>`$${i+1}`).join(',')})`,Object.values(row));
async function roleQuery(role,sql,params=[]) {
  await db.exec('SAVEPOINT role_query');
  try { await db.exec(`SET LOCAL ROLE ${role}`); return await db.query(sql,params); }
  finally { await db.exec('ROLLBACK TO SAVEPOINT role_query; RELEASE SAVEPOINT role_query'); }
}

describe('complete founder aggregates in PostgreSQL', () => {
  it('counts repeated trouble once per chat, isolates salons and channels, and exposes only totals', async () => {
    await db.exec(`ALTER TABLE public.messages ADD client_id uuid, ADD channel text, ADD authored_by text,
      ADD escalated boolean, ADD escalated_reason text, ADD ai_intent text, ADD digital_employee text`);
    await db.exec(readFileSync(new URL('../../../supabase/migrations/20261209224912_founder_reply_signals.sql',import.meta.url),'utf8'));
    const base = { beautician_id: salon[0], client_id: randomUUID(), channel: 'instagram', content: 'PRIVATE' };
    const reply = { ...base, direction: 'outbound', authored_by: 'ai', digital_employee: 'front_desk', created_at: '2026-11-30T23:55Z' };
    const stuck = { ...base, direction: 'inbound', escalated: true, escalated_reason: 'booking_link_stuck', created_at: start };
    for (const row of [reply, stuck, { ...stuck, created_at: '2026-12-01T00:03Z' },
      { ...stuck, channel: 'sms', escalated_reason: 'open_handoff' }, { ...stuck, beautician_id: salon[1] }]) {
      await insert('messages', { id: randomUUID(), ...row });
    }
    const sql = 'select public.founder_reply_signals($1,$2,$2,$3) as report';
    const read = async internal => (await db.query(sql,[start,end,internal])).rows[0].report;
    expect(await read(false)).toEqual({ booking_link: { current: 1, previous: 0 }, other_follow_up: { current: 1, previous: 0 } });
    expect((await read(true)).booking_link.current).toBe(2);
    await expect(roleQuery('authenticated',sql,[start,end,true])).rejects.toThrow();
  });

  it('learns a treatment pair only within one salon, denies public writes and removes retired services', async () => {
    await db.exec('ALTER TABLE public.beauticians ADD PRIMARY KEY(id); ALTER TABLE public.treatments ADD PRIMARY KEY(id)');
    await db.exec(readFileSync(new URL('../../../supabase/migrations/20261209224913_confirmed_treatment_choices.sql',import.meta.url),'utf8'));
    const [a,b,c] = [randomUUID(),randomUUID(),randomUUID()];
    for (const id of [a,b,c]) await insert('treatments',{ id, beautician_id: id===c ? salon[1] : salon[0] });
    const sql='select public.count_treatment_switch($1,$2,$3)';
    for (const target of [b,b,b,c]) await db.query(sql,[salon[0],a,target]);
    expect((await db.query('select * from treatment_switch_counts')).rows).toEqual([
      { beautician_id:salon[0],original_id:a,replacement_id:b,selections:3 },
    ]);
    await expect(roleQuery('anon',sql,[salon[0],a,b])).rejects.toThrow();
    await expect(roleQuery('authenticated','select * from treatment_switch_counts')).rejects.toThrow();
    await db.query('delete from treatments where id=$1',[b]);
    expect((await db.query('select * from treatment_switch_counts')).rows).toEqual([]);
  });

  it('counts Auth identities, unassigned/pending accounts and explicit internal exclusions separately', async () => {
    const result=await snapshot();
    expect(result.accounts).toMatchObject({total:3,approved:1,pending_approval:1,unassigned:1,onboarded:1,recorded_active:0});
    expect(result.excluded_internal).toBe(1);
    expect((await snapshot(true)).accounts).toMatchObject({total:4,approved:2,pending_approval:1,unassigned:1});
    expect(result.billing_refs).toEqual([]); // An active local plan alone cannot establish a paying customer.
    expect((await directory()).items.map(i=>i.account_type).sort()).toEqual(['artist','pending','unassigned']);
    await db.query('UPDATE auth.users SET deleted_at=$1 WHERE id=$2',[end,auth[3]]);
    expect((await snapshot()).accounts.total).toBe(2);
  });
  it('uses the actual onboarding completion timestamp rather than the legacy onboarded flag',async()=>{
    await db.query('UPDATE beauticians SET onboarded=true,onboarding_completed_at=NULL WHERE id=$1',[salon[0]]);
    expect((await snapshot()).accounts.onboarded).toBe(0);
    expect((await directory({id:auth[0]})).items[0].onboarding_complete).toBe(false);
  });
  it('retains billing candidates regardless of approval and does not hide a missing customer reference', async () => {
    await db.query("UPDATE beauticians SET subscription_stripe_id='sub_missing_customer' WHERE id=$1",[salon[2]]);
    const result=await snapshot();
    expect(result.billing_refs).toEqual([{auth_id:auth[2],salon_id:salon[2],customer_id:null,subscription_id:'sub_missing_customer'}]);
    expect(result.accounts.approved).toBe(1);
  });
  it('aggregates every matching row beyond 1,000 while counting distinct approved artists', async () => {
    await db.query(`INSERT INTO messages(beautician_id,created_at,direction,send_status,content)
      SELECT $1,$2,'outbound','sent','PRIVATE_MESSAGE_BODY' FROM generate_series(1,1505)`,[salon[0],start]);
    await insert('messages',{beautician_id:salon[1],created_at:start,direction:'outbound',send_status:'sent'});
    await insert('messages',{beautician_id:salon[2],created_at:start,direction:'outbound',send_status:'sent'});
    const result=await snapshot();
    expect(result.metrics.find(m=>m.key==='messages_sent')).toMatchObject({value:1505,previous:0});
    expect(result.features.find(f=>f.key==='messaging')).toMatchObject({events:1505,accounts:1});
    expect(result.accounts.recorded_active).toBe(1);
    expect(result.daily[0]).toMatchObject({messages_sent:1505,active_accounts:1});
    expect(JSON.stringify(result)).not.toContain('PRIVATE_MESSAGE_BODY');
    expect((await snapshot(true)).metrics.find(m=>m.key==='messages_sent').value).toBe(1506);
    expect((await snapshot(false,auth[2])).metrics.find(m=>m.key==='messages_sent').value).toBe(1);
  });
  it('uses equal elapsed prior boundaries, excludes heartbeats and separates unknown outgoing status', async () => {
    for (const at of ['2026-11-29T11:59:59Z','2026-11-29T12:00:00Z','2026-11-30T23:59:59Z',start,'2026-12-02T11:59:59Z',end]) await insert('ai_actions',{beautician_id:salon[0],created_at:at,details:{}});
    for (const heartbeat of [true,'true','anything',false,'false']) await insert('ai_actions',{beautician_id:salon[0],created_at:start,details:{heartbeat}});
    for (const send_status of [null,'queued','sent','delivered','read','failed']) await insert('messages',{beautician_id:salon[0],created_at:start,direction:'outbound',send_status});
    await insert('messages',{beautician_id:salon[0],created_at:start,direction:'inbound',is_junk:true});
    const result=await snapshot();const metric=key=>result.metrics.find(m=>m.key===key);
    expect(metric('ai_actions')).toMatchObject({value:4,previous:2});
    expect(metric('messages_sent').value).toBe(3);expect(metric('messages_failed').value).toBe(1);expect(metric('messages_unconfirmed').value).toBe(2);
    expect(metric('messages_received')).toBeUndefined();
    expect(result.daily).toHaveLength(2);
  });
  it('reports current setup, connection attention and safe queue/job metadata without credentials or errors', async () => {
    await db.query(`UPDATE beauticians SET stripe_onboarding_complete=true,stripe_account_id='acct_private',instagram_page_id='page_private',instagram_page_token='PRIVATE_TOKEN',instagram_token_expires_at=now()-interval '1 day',whatsapp_pending_activation=true WHERE id=$1`,[salon[0]]);
    await insert('treatments',{beautician_id:salon[0],is_active:true,booking_enabled:true,price_cents:2000,duration_minutes:30});
    await insert('outbound_sends',{beautician_id:salon[0],created_at:start,status:'pending'});
    await insert('outbound_sends',{beautician_id:salon[1],created_at:start,status:'pending'});
    await insert('job_runs',{job_name:'safe-job',last_started_at:start,last_success_at:'2026-11-30T00:00:00Z',consecutive_failures:2,last_error:'PRIVATE_PROVIDER_ERROR'});
    const result=await snapshot();
    expect(result.configuration).toMatchObject({hours:1,bookable:1,stripe:1,instagram:0,instagram_attention:1,whatsapp_attention:1});
    expect(result.queues.find(q=>q.key==='owner_review').count).toBe(1);
    expect(result.jobs[0]).toMatchObject({key:'safe-job',status:'failed',consecutive_failures:2});
    expect(JSON.stringify(result)).not.toMatch(/PRIVATE_TOKEN|PRIVATE_PROVIDER_ERROR|acct_private|page_private/);
    expect((await snapshot(false,auth[0])).jobs).toEqual([]);
  });
  it('uses fully elapsed seven-day cohort windows and never labels incomplete periods as zero retention', async () => {
    await db.query('UPDATE beauticians SET created_at=$1 WHERE id=$2',['2026-12-01T00:00:00Z',salon[0]]);
    await insert('ai_actions',{beautician_id:salon[0],created_at:start,details:{}});
    const result=await snapshot();
    expect(result.cohorts).toHaveLength(1);
    expect(result.cohorts[0]).toMatchObject({cohort:'2026-11-30',accounts:1});
    expect(result.cohorts[0].periods.every(p=>p.eligible===0&&p.active===0&&p.percentage===null)).toBe(true);
    await db.query('UPDATE beauticians SET created_at=$1 WHERE id=$2',['2026-11-24T00:00:00Z',salon[0]]);
    await insert('ai_actions',{beautician_id:salon[0],created_at:'2026-11-25T00:00:00Z',details:{}});
    const mature=(await snapshot()).cohorts[0];
    expect(mature.periods[0]).toMatchObject({period:0,eligible:1,active:1,percentage:100});
    expect(mature.periods[1]).toMatchObject({period:1,eligible:0,active:0,percentage:null});
  });
  it('paginates the full Auth inventory stably and applies literal search and approved-activity filters', async () => {
    await db.query(`INSERT INTO auth.users(id,email,created_at) SELECT md5(n::text)::uuid,'bulk'||n||'@example.test','2026-12-01T00:00:00Z' FROM generate_series(1,1100) n`);
    const first=await directory({limit:100}),second=await directory({limit:100,page:2});
    expect(first.total).toBe(1103);expect(first.items).toHaveLength(100);
    expect(new Set([...first.items,...second.items].map(i=>i.auth_id)).size).toBe(200);
    expect((await directory({search:'%'})).total).toBe(0);
    expect((await directory({search:'OWNER0'})).total).toBe(1);
    expect((await directory({status:'unassigned'})).total).toBe(1101);
    expect((await directory({status:'active'})).total).toBe(0);
    await insert('messages',{beautician_id:salon[0],created_at:start,direction:'inbound'});
    await insert('messages',{beautician_id:salon[2],created_at:start,direction:'inbound'});
    expect((await directory({status:'active'})).items.map(i=>i.auth_id)).toEqual([auth[0]]);
    expect((await directory({status:'inactive'})).total).toBe(0);
    expect((await directory({id:auth[2]})).items[0].counts.messages).toBe(1);
    await insert('messages',{beautician_id:salon[0],created_at:'2020-01-01T00:00:00Z',direction:'inbound'});
    await db.query('DELETE FROM messages WHERE beautician_id=$1 AND created_at>=$2',[salon[0],start]);
    const historical=(await directory({id:auth[0]})).items[0];
    expect(historical.counts.messages).toBe(0);
    expect(Date.parse(historical.last_recorded_activity_at)).toBe(Date.parse('2020-01-01T00:00:00Z'));
  });
  it('returns allowlisted directory/account metadata and records no customer content', async () => {
    await insert('clients',{beautician_id:salon[0],created_at:start,notes:'PRIVATE_CLIENT_NOTES'});
    const rows=await directory();const account=rows.items.find(i=>i.auth_id===auth[0]);
    expect(Object.keys(account).sort()).toEqual(['artist_registered_at','auth_id','salon_id','business_name','owner_name','email','created_at','last_sign_in_at','account_type','is_internal','subscription_status','plan','onboarding_complete','last_recorded_activity_at','counts'].sort());
    expect(account.counts.clients).toBe(1);
    expect(JSON.stringify([rows,await snapshot(false,auth[0])])).not.toMatch(/PRIVATE_CLIENT_NOTES|PRIVATE_PASSWORD/);
  });
  it('allows only service-role execution and adds no password or general Auth read grant', async () => {
    for(const role of ['anon','authenticated']) for(const sql of [
      'SELECT * FROM founder_analytics_scope()',"SELECT * FROM founder_analytics_events('2026-12-01','2026-12-02')",
      "SELECT founder_analytics_last_activity('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','2026-12-02')",
      "SELECT founder_analytics_snapshot('2026-12-01','2026-12-02','2026-12-02')","SELECT founder_analytics_accounts('2026-12-01','2026-12-02','2026-12-02')"])
      await expect(roleQuery(role,sql)).rejects.toMatchObject({code:'42501'});
    const result=await roleQuery('service_role','SELECT founder_analytics_snapshot($1,$2,$3) AS data',[start,end,end]);
    expect(result.rows[0].data.accounts.total).toBe(3);
    await expect(roleQuery('service_role','SELECT encrypted_password FROM auth.users')).rejects.toMatchObject({code:'42501'});
    const functions=(await db.query("SELECT prosecdef,proconfig FROM pg_proc WHERE proname LIKE 'founder_analytics_%'")).rows;
    expect(functions).toHaveLength(5);expect(functions.every(f=>!f.prosecdef&&f.proconfig.includes('search_path=""'))).toBe(true);
  });
});

describe('salon Money parity against canonical full-history reconciliation', () => {
  it('preserves signed refunds and excludes assumed, duplicate and conflicting receipts across date boundaries', async () => {
    await db.query(`INSERT INTO beauticians(id,auth_id,created_at,owner_access_approved,currency) VALUES($1,$2,'2026-11-01',true,'usd')`,[salon[3],auth[3]]);
    const rows=[];const add=(patch={})=>{const row={id:randomUUID(),beautician_id:salon[0],appointment_id:null,stripe_payment_intent_id:null,amount_cents:1000,type:'payment',status:'completed',created_at:'2026-12-01T09:00:00Z',payment_method:'cash',...patch};rows.push(row);return row;};
    add({amount_cents:1200}); // Explicit manual receipt.
    add({amount_cents:9999,payment_method:null}); // Assumed completion is not income.
    add({amount_cents:8999,payment_method:'',type:'full_payment'});
    add({amount_cents:7999,status:'pending',payment_method:'completion_unpaid'});
    add({amount_cents:6999,type:'expense'});add({amount_cents:5999,status:'failed'});add({amount_cents:4999,created_at:'2026-12-03T00:00:00Z'});
    add({amount_cents:1800,stripe_payment_intent_id:'pi_cross_range',created_at:'2026-11-30T08:00:00Z'});
    add({amount_cents:1800,stripe_payment_intent_id:'pi_cross_range'}); // Earlier retained receipt falls outside this interval.
    add({amount_cents:2300,stripe_payment_intent_id:'pi_duplicate'});add({amount_cents:2300,stripe_payment_intent_id:'pi_duplicate',created_at:'2026-12-01T10:00:00Z'});
    add({amount_cents:3100,stripe_payment_intent_id:'pi_conflict'});add({amount_cents:3200,stripe_payment_intent_id:'pi_conflict',created_at:'2026-11-30T10:00:00Z'});
    add({amount_cents:4000,stripe_payment_intent_id:'pi_booking_conflict',appointment_id:randomUUID()});add({amount_cents:4000,stripe_payment_intent_id:'pi_booking_conflict',appointment_id:randomUUID()});
    add({amount_cents:-500,type:'refund',stripe_payment_intent_id:'pi_duplicate'});add({amount_cents:-300,type:'refund',stripe_payment_intent_id:'pi_duplicate'});
    add({amount_cents:500,type:'refund',stripe_payment_intent_id:'pi_duplicate'}); // Dispute reversal is positive.
    add({amount_cents:-75,type:'tip'});add({amount_cents:50,type:'deposit',payment_method:null});
    add({beautician_id:salon[3],amount_cents:300,stripe_payment_intent_id:'pi_duplicate'}); // Tenant-local identity grouping.
    add({beautician_id:salon[1],amount_cents:99000});
    for(const row of rows)await insert('transactions',row);
    const expected=[salon[0],salon[3]].map((owner,i)=>{
      const received=reconcileTransactions(rows.filter(r=>r.beautician_id===owner),new Date(end)).filter(r=>r.reporting_status==='received'&&Date.parse(r.created_at)>=Date.parse(start)&&Date.parse(r.created_at)<Date.parse(end));
      const positive=received.filter(r=>r.amount_cents>0).reduce((sum,r)=>sum+r.amount_cents,0),negative=received.filter(r=>r.amount_cents<0).reduce((sum,r)=>sum-r.amount_cents,0);
      return {currency:i?'USD':'GBP',recorded_income_cents:positive,refund_cents:negative,net_cents:positive-negative};
    });
    expect((await snapshot()).salon_volume).toEqual(expected);
    expect(expected[0]).toMatchObject({recorded_income_cents:4050,refund_cents:875,net_cents:3175});
  });
  it('keeps missing owner currency unknown instead of inventing GBP', async () => {
    await db.query('UPDATE beauticians SET currency=NULL WHERE id=$1',[salon[0]]);
    await insert('transactions',{id:randomUUID(),beautician_id:salon[0],amount_cents:123,type:'payment',status:'completed',payment_method:'cash',created_at:start});
    expect((await snapshot()).salon_volume[0]).toMatchObject({currency:'UNKNOWN',net_cents:123});
  });
});


describe('artist registrations and launch subscribers are distinct audiences',()=>{
  const waitlist=(opts={})=>db.query('SELECT founder_launch_waitlist($1,$2,$3,$4,$5,$6,$7,$8) AS data',[start,end,end,opts.internal??false,opts.search??'',opts.status??'active',opts.page??1,opts.limit??25]).then(r=>r.rows[0].data);
  const signup=(values={})=>insert('waitlist_signups',{id:randomUUID(),email:'person@example.test',source:'landing_page',signed_up_at:start,marketing_consent_at:start,is_test:false,...values});
  it('does not count booking OTP or empty/unknown logins as artist registrations',async()=>{
    await db.query('UPDATE auth.users SET created_at=$1,raw_user_meta_data=$2 WHERE id=$3',[start,{account_type:'booking_client',secret:'PRIVATE_META'},auth[3]]);
    await db.query("UPDATE beauticians SET business_name='  ',onboarding_completed_at=NULL,created_at=$1 WHERE id=$2",[start,salon[2]]);
    const result=await snapshot();
    expect(result.accounts).toMatchObject({artists:1,booking_clients:1,incomplete:1,pending_approval:0,new:0,previous_new:0});
    expect(result.daily.every(row=>row.signups===0)).toBe(true);
    expect((await directory({status:'artists'})).items.map(row=>row.auth_id)).toEqual([auth[0]]);
    expect((await directory({status:'booking_clients'})).items.map(row=>row.auth_id)).toEqual([auth[3]]);
    expect((await directory({status:'incomplete'})).items.map(row=>row.auth_id)).toEqual([auth[2]]);
    expect(JSON.stringify(result)).not.toContain('PRIVATE_META');
  });
  it('counts a later artist setup on its profile date, even if the artist previously booked',async()=>{
    await db.query('UPDATE auth.users SET raw_user_meta_data=$1 WHERE id=$2',[{account_type:'booking_client'},auth[0]]);
    await db.query('UPDATE beauticians SET created_at=$1 WHERE id=$2',[start,salon[0]]);
    await db.query('UPDATE beauticians SET created_at=$1 WHERE id=$2',['2026-11-30T12:00:00Z',salon[2]]);
    const data=await snapshot();
    expect(data.accounts).toMatchObject({artists:2,booking_clients:0,new:1,previous_new:1});
    expect(data.daily.reduce((sum,row)=>sum+row.signups,0)).toBe(1);
    expect((await directory({id:auth[0]})).items[0].artist_registered_at).toContain('2026-12-01');
  });
  it('ignores editable founder claims and does not broaden Auth metadata access',async()=>{
    await db.query('UPDATE auth.users SET raw_user_meta_data=$1 WHERE id=$2',[{role:'founder',account_type:'artist',approved:true},auth[3]]);
    expect((await directory({id:auth[3]})).items[0].account_type).toBe('unassigned');
    for(const role of ['anon','authenticated']) for(const sql of ['SELECT * FROM founder_analytics_private.signup_kinds',"SELECT founder_launch_waitlist('2026-12-01','2026-12-02','2026-12-02')"])
      await expect(roleQuery(role,sql)).rejects.toMatchObject({code:'42501'});
    await expect(roleQuery('service_role','SELECT raw_user_meta_data FROM auth.users')).rejects.toMatchObject({code:'42501'});
    expect((await roleQuery('service_role','SELECT * FROM founder_analytics_private.signup_kinds')).rows[0]).toEqual(expect.objectContaining({auth_id:expect.any(String),is_booking_client:false}));
  });
  it('separates consent, unsubscribes, legacy captures and test signups',async()=>{
    await signup({name:'Launch Artist'});
    await signup({email:'out@example.test',unsubscribed_at:end});
    await signup({email:'unknown@example.test',marketing_consent_at:null});
    await signup({email:'test@example.test',is_test:true});
    await insert('signup_waitlist',{email:'legacy@example.test',created_at:start});
    const data=await waitlist();
    expect(data.summary).toEqual({total:4,active:1,unsubscribed:1,no_consent:2,new:4,previous_new:0});
    expect(data.total).toBe(1);expect(data.items[0]).toMatchObject({name:'Launch Artist',status:'active'});
    expect((await snapshot()).waitlist).toEqual(data.summary);
    expect((await waitlist({status:'all'})).total).toBe(4);
    expect((await waitlist({status:'no_consent'})).items.map(row=>row.email).sort()).toEqual(['legacy@example.test','unknown@example.test']);
    expect((await waitlist({internal:true})).summary.active).toBe(2);
    expect(JSON.stringify(data)).not.toMatch(/unsubscribe_token|welcome_claim|raw_user_meta_data/);
  });
  it('deduplicates normalised email and never resurrects unsubscribes or test records via legacy rows',async()=>{
    await signup({email:' Person@Example.Test ',unsubscribed_at:end});
    await signup({email:'person@example.test',signed_up_at:'2026-11-30T00:00:00Z'});
    await insert('signup_waitlist',{email:'PERSON@example.test',created_at:'2026-10-01'});
    await signup({email:'test@example.test',is_test:true});
    await insert('signup_waitlist',{email:'TEST@example.test',created_at:start});
    const result=await waitlist({status:'all'});
    expect(result.summary).toMatchObject({total:1,active:0,unsubscribed:1});
    expect(result.items[0].origin).toBe('launch');expect(result.items[0].unsubscribed_at).not.toBeNull();
    expect((await waitlist()).items).toEqual([]);
  });
  it('uses half-open signup windows and keeps the all-time list visible',async()=>{
    await signup({email:'first@example.test',signed_up_at:start});
    await signup({email:'edge@example.test',signed_up_at:end});
    await signup({email:'prior@example.test',signed_up_at:'2026-11-29T12:00:00Z'});
    await signup({email:'old@example.test',signed_up_at:'2026-10-01T00:00:00Z'});
    expect((await waitlist()).summary).toMatchObject({total:4,active:4,new:1,previous_new:1});
  });
  it('keeps complete counts and stable pagination beyond 1,000 signups; searches literal text',async()=>{
    await db.query(`INSERT INTO waitlist_signups(email,name,signed_up_at,marketing_consent_at) SELECT 'artist'||n||'@example.test','Artist '||n,$1,$1 FROM generate_series(1,1005) n`,[start]);
    await signup({email:'percent@example.test',name:'100% Artist'});
    const first=await waitlist({limit:100}),second=await waitlist({limit:100,page:2});
    expect(first.total).toBe(1006);expect(first.summary.active).toBe(1006);
    expect(new Set([...first.items,...second.items].map(row=>row.id)).size).toBe(200);
    expect((await waitlist({search:'%'})).items.map(row=>row.email)).toEqual(['percent@example.test']);
    expect((await waitlist({limit:10000})).items).toHaveLength(1006);
  });
  it('authorizes and audits waitlist reads/exports only for a live founder grant',async()=>{
    const session=randomUUID();
    await insert('auth.sessions',{id:session,user_id:auth[0]});
    await insert('founder_operators',{auth_user_id:auth[0],enabled:true});
    await db.exec('SET LOCAL ROLE service_role');
    try { for(const [action,endpoint] of [['read','waitlist'],['export','waitlist_export']]){
      expect((await db.query('SELECT authorize_founder_access($1,$2,$3,$4) AS data',[auth[0],session,action,endpoint])).rows[0].data.status).toBe('authorized');
    } } finally { await db.exec('RESET ROLE'); }
    expect((await db.query('SELECT action,endpoint FROM founder_access_events ORDER BY endpoint')).rows).toEqual([{action:'read',endpoint:'waitlist'},{action:'export',endpoint:'waitlist_export'}]);
    await db.query('UPDATE founder_operators SET enabled=false');
    expect((await roleQuery('service_role','SELECT authorize_founder_access($1,$2,$3,$4) AS data',[auth[0],session,'read','waitlist'])).rows[0].data.status).toBe('forbidden');
  });
});
