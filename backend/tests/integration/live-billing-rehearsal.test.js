// Opt-in provider rehearsal. Never included by the normal unit-test config.
import fs from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
import Stripe from 'stripe';
import express from 'express';
import { PGlite } from '@electric-sql/pglite';

const state=vi.hoisted(()=>({db:null,mail:[],owner:null}));
vi.mock('../../src/config.js',()=>({supabase:state.db,supabaseAnon:state.db}));
vi.mock('../../src/services/notifications.js',()=>({sendEmail:async mail=>{
  if(mail.to!==process.env.BILLING_REHEARSAL_EMAIL)throw new Error('Recipient is outside the rehearsal');
  const existing=state.mail.find(x=>x.idempotencyKey===mail.idempotencyKey);
  if(existing)return {id:existing.receipt};
  const captured={...mail,receipt:`capture-only-${state.mail.length+1}`};
  state.mail.push(captured);return {id:captured.receipt};
}}));
vi.mock('../../src/lib/logger.js',()=>({default:{info:vi.fn(),warn:vi.fn(),error:vi.fn(),debug:vi.fn()}}));
vi.mock('@sentry/node',()=>({captureException:vi.fn(),captureMessage:vi.fn()}));
vi.mock('../../src/middleware/auth.js',()=>({requireAuth:(_req,res)=>res.status(403).end()}));

const base=process.env.BILLING_REHEARSAL_OUTPUT;
const keyFile=process.env.BILLING_REHEARSAL_KEY_FILE;
const cli=process.env.BILLING_REHEARSAL_STRIPE_CLI;
const expectedAccount=process.env.BILLING_REHEARSAL_ACCOUNT;
const recipient=process.env.BILLING_REHEARSAL_EMAIL;
const evidence={mode:'real-stripe-sandbox-local-postgres',realMoney:false,emailDelivery:false,checks:[],events:[]};
let pg,stripe,server,listener,clock,customer,subscription,service,handleBillingEvent,frozen,initialInvoice;

// Real PostgreSQL constraints and functions; only the Supabase HTTP transport is local.
function localDatabase(database){
  const ident=x=>`"${String(x).replaceAll('"','""')}"`;
  const col=x=>x==='data->billing_claim->>token'?`data->'billing_claim'->>'token'`:ident(x);
  const wrap=async fn=>{try{return {data:JSON.parse(JSON.stringify(await fn())),error:null};}catch(error){return {data:null,error};}};
  return {rpc:(fn,args)=>fn==='is_deleted_account_event'?Promise.resolve({data:false,error:null})
    :wrap(async()=>(await database.query(`SELECT * FROM ${ident(fn)}(${Object.values(args).map((_,i)=>`$${i+1}`).join(',')})`,Object.values(args))).rows),
    from(table){let op='select',value,single=false,offset=0,limit=10000;const filters=[],sorts=[];
      const run=()=>wrap(async()=>{const params=[],bind=v=>{params.push(v);return `$${params.length}`;};let sql;
        if(op==='insert'||op==='upsert'){const keys=Object.keys(value);sql=`INSERT INTO ${ident(table)} (${keys.map(ident)}) VALUES (${keys.map(k=>bind(value[k]))})`;
          if(op==='upsert')sql+=` ON CONFLICT(id) DO UPDATE SET ${keys.filter(k=>k!=='id').map(k=>`${ident(k)}=excluded.${ident(k)}`)}`;
        }else{sql=op==='select'?`SELECT * FROM ${ident(table)}`:op==='delete'?`DELETE FROM ${ident(table)}`:`UPDATE ${ident(table)} SET ${Object.entries(value).map(([k,v])=>`${ident(k)}=${bind(v)}`)}`;
          if(filters.length)sql+=' WHERE '+filters.map(([k,c,v])=>c==='IS NULL'||c==='IS NOT NULL'?`${col(k)} ${c}`:c==='IN'?`${col(k)} IN (${v.map(bind)})`:`${col(k)} ${c} ${bind(v)}`).join(' AND ');
        }
        if(op==='select'){if(sorts.length)sql+=' ORDER BY '+sorts.map(([k,asc])=>`${col(k)} ${asc?'ASC':'DESC'}`).join(',');sql+=` LIMIT ${limit} OFFSET ${offset}`;}
        else sql+=' RETURNING *';
        const rows=(await database.query(sql,params)).rows;return single?rows[0]||null:rows;
      });
      const q={select:()=>q,insert:v=>{op='insert';value=v;return q;},upsert:v=>{op='upsert';value=v;return q;},update:v=>{op='update';value=v;return q;},delete:()=>{op='delete';return q;},
        eq:(k,v)=>{filters.push([k,'=',v]);return q;},is:(k,v)=>{if(v!==null)throw Error('Unexpected IS filter');filters.push([k,'IS NULL']);return q;},
        not:(k,cmp,v)=>{if(cmp!=='is'||v!==null)throw Error('Unexpected NOT filter');filters.push([k,'IS NOT NULL']);return q;},
        in:(k,v)=>{filters.push([k,'IN',v]);return q;},lt:(k,v)=>{filters.push([k,'<',v]);return q;},lte:(k,v)=>{filters.push([k,'<=',v]);return q;},
        order:(k,opts={})=>{sorts.push([k,opts.ascending!==false]);return q;},limit:n=>{limit=n;return q;},range:(a,b)=>{offset=a;limit=b-a+1;return q;},
        single:()=>{single=true;return run();},maybeSingle:()=>{single=true;return run();},then:(a,b)=>run().then(a,b)};return q;
    }};
}
async function until(fn,label,timeout=45000){const start=Date.now();while(Date.now()-start<timeout){const result=await fn();if(result)return result;await delay(700);}throw Error(`Timed out: ${label}`);}
async function advance(seconds){frozen=seconds;await stripe.testHelpers.testClocks.advance(clock.id,{frozen_time:seconds});await until(async()=>(await stripe.testHelpers.testClocks.retrieve(clock.id)).status==='ready','Stripe clock');}
async function owner(){return (await pg.query('SELECT * FROM beauticians WHERE id=$1',[state.owner])).rows[0];}
async function replay(event){let status=200,body;const res={status(n){status=n;return res;},json(v){body=v;return res;}};await handleBillingEvent(event,res);return {status,body};}

beforeAll(async()=>{
  if(process.env.FLORRIE_BILLING_REHEARSAL!=='test-only')throw Error('Explicit test-only opt-in required');
  if(!base||!keyFile||!cli||!expectedAccount||!recipient)throw Error('All BILLING_REHEARSAL_* settings are required');
  await fs.mkdir(base,{recursive:true,mode:0o700});
  const key=(await fs.readFile(keyFile,'utf8')).trim();
  if(!key.startsWith('sk_test_'))throw Error('A Stripe sandbox key is required');
  process.env.STRIPE_SECRET_KEY=key;process.env.APP_URL='https://app.florrie.ai';process.env.SENTRY_DSN='';
  process.env.RESEND_API_KEY='';process.env.SUPABASE_URL='http://127.0.0.1:1';
  stripe=new Stripe(key,{timeout:15000,maxNetworkRetries:1});
  const account=await stripe.accounts.retrieve();
  if(account.id!==expectedAccount)throw Error('Unexpected sandbox account');
  evidence.account=account.id;state.owner=randomUUID();
  pg=new PGlite();state.db=localDatabase(pg);
  await pg.exec(`CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE beauticians(id uuid PRIMARY KEY,email text,first_name text,business_name text,stripe_customer_id text,subscription_stripe_id text,subscription_plan text,subscription_status text,subscription_current_period_end timestamptz,payment_failed_at timestamptz);
    CREATE TABLE stripe_events(id text PRIMARY KEY,type text,data jsonb,processed_at timestamptz);
    GRANT ALL ON beauticians,stripe_events TO service_role;`);
  for(const migration of ['20261129112343_billing_charge_notices.sql','20261129120332_billing_payment_failure_notices.sql'])await pg.exec(await fs.readFile(new URL('../../../supabase/migrations/'+migration,import.meta.url),'utf8'));
  await pg.query('INSERT INTO beauticians(id,email,first_name,business_name,subscription_plan,subscription_status) VALUES ($1,$2,$3,$4,$5,$6)',[state.owner,recipient,'Demo','Florrie billing rehearsal','florrie','active']);
  const secret=await promisify(execFile)(cli,['listen','--print-secret','--skip-update'],{env:{...process.env,STRIPE_API_KEY:key},timeout:20000});
  const signing=secret.stdout.match(/whsec_[A-Za-z0-9]+/)?.[0];if(!signing)throw Error('Stripe CLI did not provide its signing secret');
  process.env.STRIPE_WEBHOOK_SECRET=signing;
  const module=await import('../../src/routes/billing.js');handleBillingEvent=module.handleBillingEvent;
  const notices=await import('../../src/services/billing-notices.js');
  service=notices.createBillingNotices({store:notices.createBillingNoticeStore(state.db),stripe,now:()=>new Date(frozen*1000),send:async mail=>{
    const {sendEmail}=await import('../../src/services/notifications.js');return sendEmail(mail);
  }});
  // Router paths are relative; mount the real webhook route at /api/billing.
  const app2=express();app2.use('/api/billing',express.raw({type:'application/json'}),(req,res,next)=>{
    if(req.path!=='/webhook')return res.status(404).end();
    let event;try{event=stripe.webhooks.constructEvent(req.body,req.headers['stripe-signature'],signing);}catch{return res.status(400).end();}
    if(event.livemode || (event.data.object.metadata?.beautician_id!==state.owner && event.data.object.subscription_details?.metadata?.beautician_id!==state.owner && event.data.object.parent?.subscription_details?.metadata?.beautician_id!==state.owner && event.data.object.customer!==customer?.id))return res.json({ignored:true});
    evidence.events.push({id:event.id,type:event.type});next();
  },module.default);
  server=app2.listen(4769,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  listener=spawn(cli,['listen','--skip-update','--events','customer.subscription.created,customer.subscription.updated,customer.subscription.deleted,invoice.payment_failed,invoice.paid,invoice.payment_succeeded','--forward-to','http://127.0.0.1:4769/api/billing/webhook'],{env:{...process.env,STRIPE_API_KEY:key},stdio:['ignore','pipe','pipe']});
  let ready=false;const detect=b=>{if(String(b).includes('Ready!'))ready=true;};listener.stdout.on('data',detect);listener.stderr.on('data',detect);
  await until(()=>ready,'Stripe CLI listener',20000);
  frozen=Math.floor(new Date('2026-11-29T12:00:00Z').getTime()/1000);
  clock=await stripe.testHelpers.testClocks.create({frozen_time:frozen,name:'Florrie isolated billing launch rehearsal'});expect(clock.livemode).toBe(false);
  customer=await stripe.customers.create({test_clock:clock.id,name:'Fictional Florrie billing rehearsal',metadata:{beautician_id:state.owner}});
  await pg.query('UPDATE beauticians SET stripe_customer_id=$1 WHERE id=$2',[customer.id,state.owner]);
  evidence.clock=clock.id;evidence.customer=customer.id;evidence.owner=state.owner;
},90000);

it('handles actual renewal, failure, recovery, duplicates and cancellation without production data',async()=>{
  const card=await stripe.paymentMethods.attach('pm_card_visa',{customer:customer.id});
  await stripe.customers.update(customer.id,{invoice_settings:{default_payment_method:card.id}});
  const price=await stripe.prices.create({currency:'gbp',unit_amount:2900,recurring:{interval:'month'},product_data:{name:'Florrie sandbox rehearsal (not for sale)'},metadata:{rehearsal:'20261129'}});
  evidence.price=price.id;
  subscription=await stripe.subscriptions.create({customer:customer.id,items:[{price:price.id}],default_payment_method:card.id,metadata:{beautician_id:state.owner,plan:'florrie',interval:'monthly'}});
  evidence.subscription=subscription.id;initialInvoice=subscription.latest_invoice;
  expect(subscription.livemode).toBe(false);expect(subscription.status).toBe('active');
  await until(async()=>(await owner()).subscription_stripe_id===subscription.id,'initial subscription mapping');
  const periodEnd=subscription.current_period_end||subscription.items.data[0].current_period_end;
  await advance(periodEnd-7*86400);
  expect((await service.process()).sent).toBe(1);
  expect(state.mail).toHaveLength(1);expect(state.mail[0].text).toContain('£29.00');
  await service.process();expect(state.mail).toHaveLength(1);
  evidence.checks.push('Upcoming amount verified against actual Stripe invoice preview; repeat scan produces one captured notice');
  const declined=await stripe.paymentMethods.attach('pm_card_chargeCustomerFail',{customer:customer.id});
  await stripe.subscriptions.update(subscription.id,{default_payment_method:declined.id});
  await advance(periodEnd+7200);
  let failed=await until(async()=>{const s=await stripe.subscriptions.retrieve(subscription.id);const i=await stripe.invoices.retrieve(s.latest_invoice);return i.status==='open'&&i.attempt_count>0?i:false;},'declined renewal',60000);
  await until(async()=>(await owner()).payment_failed_at,'failed payment mapping',60000);
  const firstFailure=(await owner()).payment_failed_at;
  expect((await owner()).subscription_status).toBe('past_due');expect(state.mail.filter(m=>m.subject.includes('did not go through'))).toHaveLength(1);
  await replay({id:'evt_rehearsal_stale_active',type:'customer.subscription.updated',data:{object:subscription}});
  expect((await owner()).subscription_status).toBe('past_due');
  const failedEvent=(await stripe.events.list({type:'invoice.payment_failed',limit:25})).data.find(e=>e.data.object.id===failed.id);
  expect(failedEvent).toBeTruthy();expect((await replay(failedEvent)).body.duplicate).toBe(true);
  expect((await owner()).payment_failed_at).toEqual(firstFailure);
  evidence.checks.push('Signed provider failure event mapped to the fictional salon; duplicate kept original grace start and one failure notice');
  const stalePaid=(await stripe.events.list({type:'invoice.paid',limit:25})).data.find(e=>e.data.object.id===initialInvoice);
  expect(stalePaid).toBeTruthy();await replay({...stalePaid,id:'evt_rehearsal_stale_paid'});
  expect((await owner()).subscription_status).toBe('past_due');
  evidence.checks.push('Delayed payment of the older invoice did not clear the failed renewal');
  await stripe.subscriptions.update(subscription.id,{default_payment_method:card.id});
  const paid=await stripe.invoices.pay(failed.id,{payment_method:card.id});expect(paid.paid).toBe(true);
  await until(async()=>{const o=await owner();return o.subscription_status==='active'&&!o.payment_failed_at;},'payment recovery',45000);
  await replay({...failedEvent,id:'evt_rehearsal_stale_failure'});
  expect((await owner()).subscription_status).toBe('active');expect((await owner()).payment_failed_at).toBeNull();
  await replay({id:'evt_rehearsal_stale_past_due',type:'customer.subscription.updated',data:{object:{...subscription,status:'past_due'}}});
  expect((await owner()).subscription_status).toBe('active');
  evidence.checks.push('Successful test payment restored access; a late failure event did not undo recovery');
  const cancelled=await stripe.subscriptions.update(subscription.id,{cancel_at_period_end:true});
  await until(()=>state.mail.some(m=>m.subject.includes('cancellation is confirmed')),'cancellation notice');
  evidence.checks.push('Scheduled cancellation produced its dated confirmation');
  const invoiceCount=(await stripe.invoices.list({customer:customer.id,limit:100})).data.length;
  await advance((cancelled.current_period_end||cancelled.items.data[0].current_period_end)+7200);
  await until(async()=>(await owner()).subscription_status==='cancelled','cancelled account',45000);
  expect((await stripe.subscriptions.retrieve(subscription.id)).status).toBe('canceled');
  expect((await stripe.invoices.list({customer:customer.id,limit:100})).data.length).toBe(invoiceCount);
  await replay({id:'evt_rehearsal_stale_active_after_cancel',type:'customer.subscription.updated',data:{object:subscription}});
  expect((await owner()).subscription_status).toBe('cancelled');expect((await owner()).subscription_stripe_id).toBeNull();
  evidence.checks.push('Reordered subscription snapshots could not undo failure, recovery or cancellation');
  evidence.checks.push('After the paid period, Stripe and Florrie both ended the subscription; no further invoice appeared');
  evidence.passed=true;
},240000);

afterAll(async()=>{
  evidence.recordedAt=new Date().toISOString();evidence.mail=state.mail.map(m=>({subject:m.subject,idempotencyKey:m.idempotencyKey,receipt:m.receipt}));
  if(pg){evidence.localOwner=await owner().catch(()=>null);evidence.noticeRows=(await pg.query('SELECT kind,status,attempts,provider_id FROM billing_notices')).rows;}
  await fs.writeFile(base+'/billing-provider-rehearsal-20261129.json',JSON.stringify(evidence,null,2));
  await fs.mkdir(base+'/.private',{recursive:true,mode:0o700});
  await fs.writeFile(base+'/.private/billing-captured-notices-20261129.json',JSON.stringify(state.mail,null,2),{mode:0o600});
  listener?.kill('SIGTERM');await new Promise(resolve=>server?server.close(resolve):resolve());await pg?.close();
},30000);
