import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const migration = readFileSync(new URL('../../../supabase/migrations/20261130002557_client_erasure_review_evidence.sql', import.meta.url), 'utf8');
const owner='11111111-1111-4111-8111-111111111111', other='22222222-2222-4222-8222-222222222222';
const request='33333333-3333-4333-8333-333333333333', otherRequest='44444444-4444-4444-8444-444444444444';
const original=[{type:'provider_record',provider:'stripe',reference:'cus_private_fixture'},
 {type:'attachment',reference:'https://external.example/private.jpg?secret=fixture-only'}];
let db;
beforeAll(async()=>{
 db=new PGlite();
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE TABLE beauticians(id uuid PRIMARY KEY);
 CREATE TABLE client_erasure_jobs(
 id uuid PRIMARY KEY,beautician_id uuid NOT NULL REFERENCES beauticians(id) ON DELETE CASCADE,
 client_id uuid NOT NULL,auth_id uuid,status text NOT NULL,review_items jsonb NOT NULL DEFAULT '[]',
 storage_verified boolean NOT NULL DEFAULT false,lease_token uuid,lease_until timestamptz,
 requested_at timestamptz NOT NULL DEFAULT now(),completed_at timestamptz);
 ALTER TABLE client_erasure_jobs ENABLE ROW LEVEL SECURITY;
 REVOKE ALL ON client_erasure_jobs FROM PUBLIC,anon,authenticated;
 GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
 GRANT SELECT,INSERT,UPDATE,DELETE ON client_erasure_jobs TO service_role;`);
 await db.exec(migration);
},15000);
afterAll(async()=>{await db?.close();});
beforeEach(async()=>{
 await db.exec(`BEGIN; INSERT INTO beauticians VALUES('${owner}'),('${other}');`);
 await db.query('INSERT INTO client_erasure_jobs(id,beautician_id,client_id,status,storage_verified,review_items) VALUES($1,$2,$1,$3,true,$4),($5,$6,$5,$3,true,$4)',
 [request,owner,'needs_review',original,otherRequest,other]);
});
afterEach(async()=>{await db.exec('ROLLBACK');});
const inventory=async(o=owner,r=request)=>(await db.query('SELECT client_erasure_review_inventory($1,$2) AS result',[o,r])).rows[0].result;
async function resolve(options={}) {
 const {o=owner,r=request,index=0,action='removed',reference='CASE-001',operator='levi.pither',basis=null,due=null}=options;
 const hash=options.hash??(await inventory(o,r)).items[index]?.item_hash;
 return (await db.query('SELECT confirm_client_erasure_review($1,$2,$3,$4,$5,$6,$7,$8,$9) AS result',
 [o,r,index,hash,action,reference,operator,basis,due])).rows[0].result;
}
async function attempt(fn) {await db.exec('SAVEPOINT attempt');try{return await fn();}finally{await db.exec('ROLLBACK TO SAVEPOINT attempt');}}
const evidence=async()=>(await db.query('SELECT * FROM client_erasure_review_evidence ORDER BY item_index')).rows;
const state=async()=>(await db.query('SELECT status,review_items,completion_result FROM client_erasure_jobs WHERE id=$1',[request])).rows[0];

describe('evidence-gated client erasure review',()=>{
 it('keeps original items until all exact items are reviewed, then removes raw references',async()=>{
  const initial=await inventory();
  expect(initial.items).toHaveLength(2); expect(initial.items[0].item).toEqual(original[0]);
  expect(initial.items.map(item=>item.reviewed)).toEqual([false,false]);
  expect(await resolve()).toMatchObject({status:'needs_review',reviewed_items:1,total_items:2,completion_result:null});
  expect((await inventory()).items.map(item=>item.reviewed)).toEqual([true,false]);
  expect((await state()).review_items).toEqual(original);
  expect(await resolve({index:1,action:'not_subject',reference:'CASE-002'})).toMatchObject({status:'completed',completion_result:'erased',retained_items:0});
  expect(await state()).toEqual({status:'completed',review_items:[],completion_result:'erased'});
  const proof=await evidence();
  expect(proof).toHaveLength(2);expect(JSON.stringify(proof)).not.toContain('cus_private_fixture');
  expect(JSON.stringify(proof)).not.toContain('secret=fixture-only');
  expect((await inventory(other,otherRequest)).items).toHaveLength(2);
 });
 it('distinguishes a documented retained exception from full erasure',async()=>{
  const due='2099-01-02T00:00:00Z';
  await resolve({action:'retained_with_lawful_basis',basis:'Legal hold CASE-LEGAL-1 for identified records only.',due});
  expect(await resolve({index:1})).toMatchObject({status:'completed',completion_result:'completed_with_retained_records',retained_items:1});
  expect((await evidence())[0]).toMatchObject({action:'retained_with_lawful_basis',lawful_basis:'Legal hold CASE-LEGAL-1 for identified records only.'});
  expect((await inventory()).items).toEqual([]);
 });
 it.each([
  {action:'retained_with_lawful_basis'}, {action:'retained_with_lawful_basis',basis:'short',due:'2099-01-01T00:00:00Z'},
  {action:'retained_with_lawful_basis',basis:'Specific statutory basis',due:'2000-01-01T00:00:00Z'},
  {action:'retained_with_lawful_basis',basis:'Specific statutory basis',due:'infinity'},
  {action:'removed',basis:'Not allowed on removal'}, {action:'not_subject',due:'2099-01-01T00:00:00Z'},
 ])('rejects unsupported retention evidence %j',async options=>{
  await expect(attempt(()=>resolve(options))).rejects.toMatchObject({code:'22023'});
  expect(await evidence()).toHaveLength(0);expect((await state()).status).toBe('needs_review');
 });
 it('binds hashes to salon, request, position and original content',async()=>{
  const first=await inventory(), neighbor=await inventory(other,otherRequest);
  expect(first.items[0].item_hash).not.toBe(neighbor.items[0].item_hash);
  await expect(attempt(()=>resolve({o:other,hash:first.items[0].item_hash}))).rejects.toMatchObject({code:'P0002'});
  await expect(attempt(()=>resolve({o:other,r:otherRequest,hash:first.items[0].item_hash}))).rejects.toMatchObject({code:'22023'});
  await expect(attempt(()=>resolve({index:1,hash:first.items[0].item_hash}))).rejects.toMatchObject({code:'22023'});
  await db.query('UPDATE client_erasure_jobs SET review_items=$1 WHERE id=$2',[[{...original[0],reference:'cus_changed'},original[1]],request]);
  await expect(attempt(()=>resolve({hash:first.items[0].item_hash}))).rejects.toMatchObject({code:'22023'});
  expect(await evidence()).toHaveLength(0);
 });
 it('treats duplicate original items as separate positions',async()=>{
  await db.query('UPDATE client_erasure_jobs SET review_items=$1 WHERE id=$2',[[original[0],original[0]],request]);
  const items=(await inventory()).items;
  expect(items[0].item_hash).not.toBe(items[1].item_hash);
  expect(await resolve()).toMatchObject({status:'needs_review',reviewed_items:1,total_items:2});
 });
 it('requires a fresh review for items appended after partial review',async()=>{
  await resolve();
  await db.query('UPDATE client_erasure_jobs SET review_items=review_items||$1::jsonb WHERE id=$2',[[{type:'training_record',id:'fixture-student'}],request]);
  expect(await resolve({index:1})).toMatchObject({status:'needs_review',reviewed_items:2,total_items:3});
  expect((await state()).review_items).toHaveLength(3);
  expect(await resolve({index:2})).toMatchObject({status:'completed',reviewed_items:3,total_items:3});
 });
 it('rejects changed originals after evidence instead of accepting the stale proof',async()=>{
  await resolve();
  await db.query('UPDATE client_erasure_jobs SET review_items=$1 WHERE id=$2',[[{...original[0],reference:'cus_changed'},original[1]],request]);
  await expect(attempt(()=>resolve())).rejects.toMatchObject({code:'23514'});
  expect(await resolve({index:1})).toMatchObject({status:'needs_review',reviewed_items:1,total_items:2});
 });
 it('accepts exact retries before and after completion without writing duplicates',async()=>{
  const items=(await inventory()).items;
  expect(await resolve({hash:items[0].item_hash})).toMatchObject({reviewed_items:1});
  expect(await resolve({hash:items[0].item_hash})).toMatchObject({reviewed_items:1});
  await resolve({index:1,hash:items[1].item_hash});
  expect(await resolve({index:1,hash:items[1].item_hash})).toMatchObject({status:'completed',completion_result:'erased'});
  expect(await evidence()).toHaveLength(2);
  await expect(attempt(()=>resolve({index:1,hash:items[1].item_hash,reference:'REPLACED'}))).rejects.toMatchObject({code:'23514'});
 });
 it('rejects conflicting evidence while preserving the first reviewer record',async()=>{
  await resolve();
  await expect(attempt(()=>resolve({action:'not_subject',reference:'CASE-CHANGED'}))).rejects.toMatchObject({code:'23514'});
  expect((await evidence())[0]).toMatchObject({action:'removed',evidence_reference:'CASE-001'});
 });
 it.each([{status:'needs_review',storage:false},{status:'pending_storage',storage:true},{status:'completed',storage:true}])
 ('refuses review in unavailable state %j',async ({status,storage})=>{
  const hash=(await inventory()).items[0].item_hash;
  await db.query('UPDATE client_erasure_jobs SET status=$1,storage_verified=$2 WHERE id=$3',[status,storage,request]);
  await expect(attempt(()=>resolve({hash}))).rejects.toMatchObject({code:'23514'});
  expect(await evidence()).toHaveLength(0);
 });
 it('cannot complete an empty or out-of-range review inventory',async()=>{
  await expect(attempt(()=>resolve({index:9,hash:'a'.repeat(64)}))).rejects.toMatchObject({code:'22023'});
  await db.query("UPDATE client_erasure_jobs SET review_items='[]' WHERE id=$1",[request]);
  await expect(attempt(()=>resolve({index:0,hash:'a'.repeat(64)}))).rejects.toMatchObject({code:'22023'});
  expect((await state()).status).toBe('needs_review');
 });
 it.each([{reference:'https://case.example/?token=secret'},{operator:'name@example.test'},{reference:''},{action:'complete'}])
 ('rejects unsafe or missing operator evidence %j',async options=>{
  await expect(attempt(()=>resolve(options))).rejects.toMatchObject({code:'22023'});
  expect(await evidence()).toHaveLength(0);
 });
 it('permits the scoped service command but withholds direct evidence mutations',async()=>{
  const hash=(await inventory()).items[0].item_hash;
  await db.exec('SET LOCAL ROLE service_role');
  expect(await resolve({hash})).toMatchObject({status:'needs_review',reviewed_items:1});
  for(const sql of ["UPDATE client_erasure_review_evidence SET evidence_reference='EDITED'",'DELETE FROM client_erasure_review_evidence',
   "INSERT INTO client_erasure_review_evidence(request_id,beautician_id,item_index,item_hash,item_type,action,evidence_reference,operator_reference) SELECT request_id,beautician_id,1,item_hash,item_type,action,evidence_reference,operator_reference FROM client_erasure_review_evidence"])
    await expect(attempt(()=>db.exec(sql))).rejects.toMatchObject({code:'42501'});
  await db.exec('RESET ROLE');
  await expect(attempt(()=>db.exec("UPDATE client_erasure_review_evidence SET evidence_reference='EDITED'"))).rejects.toMatchObject({code:'42501'});
 });
 it.each(['anon','authenticated'])('denies %s access to original items, evidence and confirmation',async role=>{
  const hash=(await inventory()).items[0].item_hash;
  const statements=[
   ()=>db.query('SELECT client_erasure_review_inventory($1,$2)',[owner,request]),
   ()=>db.query('SELECT client_erasure_review_item_hash($1,$2,0,$3)',[owner,request,original[0]]),
   ()=>resolve({hash}),
   ()=>db.exec('SELECT * FROM client_erasure_review_evidence'),
  ];
  for(const fn of statements) await expect(attempt(async()=>{await db.exec(`SET LOCAL ROLE ${role}`);return fn();})).rejects.toMatchObject({code:'42501'});
  expect(await evidence()).toHaveLength(0);
 });
 it('preserves parent account erasure through cascading evidence removal',async()=>{
  await resolve();
  await db.query('DELETE FROM beauticians WHERE id=$1',[owner]);
  expect(await evidence()).toEqual([]);
  expect((await inventory(other,otherRequest)).status).toBe('needs_review');
 });
});
