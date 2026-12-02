import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { btree_gist } from '@electric-sql/pglite/contrib/btree_gist';
import { newSalonInvitation } from '../../src/lib/shared-salon.js';
const migration=readFileSync(new URL('../../../supabase/migrations/20261202005325_independent_artist_salon.sql',import.meta.url),'utf8');
const rls=readFileSync(new URL('../../../supabase/migrations/005_rls_policies.sql',import.meta.url),'utf8');
const ids={owner:'00000000-0000-4000-8000-000000000001',a:'00000000-0000-4000-8000-000000000002',b:'00000000-0000-4000-8000-000000000003',outsider:'00000000-0000-4000-8000-000000000004'};
const emails={owner:'coordinator@example.com',a:'artist-a@example.com',b:'artist-b@example.com',outsider:'outsider@example.com'};
const future=new Date(Date.now()+3*86400000).toISOString().slice(0,10),next=new Date(Date.parse(future)+86400000).toISOString().slice(0,10);
let db;
beforeAll(async()=>{
 db=new PGlite({extensions:{btree_gist}});
 await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
 GRANT USAGE ON SCHEMA public,auth TO anon,authenticated,service_role;
 CREATE TABLE beauticians(id uuid PRIMARY KEY,auth_id uuid UNIQUE,email text,timezone text,owner_access_approved boolean);
 CREATE TABLE account_deletions(id uuid DEFAULT gen_random_uuid(),beautician_id uuid);
 CREATE TABLE clients(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,first_name text,notes text);
 CREATE TABLE transactions(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,amount_cents integer);
 CREATE TABLE expenses(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,amount_cents integer);
 CREATE TABLE appointments(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),beautician_id uuid REFERENCES beauticians(id) ON DELETE CASCADE,client_id uuid,starts_at timestamptz,ends_at timestamptz,status text,client_notes text,price_cents integer);
 CREATE FUNCTION public.get_my_beautician_id() RETURNS uuid LANGUAGE sql STABLE SECURITY DEFINER AS $$ SELECT id FROM beauticians WHERE auth_id=auth.uid() AND owner_access_approved $$;
 GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
 GRANT SELECT,INSERT,UPDATE,DELETE ON clients,transactions,expenses,appointments TO authenticated;`);
 for(const table of ['clients','transactions','expenses','appointments'])await db.exec(rls.slice(rls.indexOf(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`)).split('-- ============================================================')[0]);
 await db.exec('DROP POLICY appointments_insert_public_booking ON appointments');await db.exec(migration);
},20000);
afterAll(async()=>{await db?.close();});
beforeEach(async()=>{
 await db.exec('TRUNCATE salon_workspaces,beauticians,account_deletions CASCADE');
 for(const [key,id] of Object.entries(ids))await db.query('INSERT INTO beauticians VALUES($1,$1,$2,$3,true)',[id,emails[key],'Europe/London']);
 for(const key of ['a','b']){
  await db.query('INSERT INTO clients(beautician_id,first_name,notes) VALUES($1,$2,$3)',[ids[key],`PRIVATE-${key}-CLIENT`,`PRIVATE-${key}-NOTES`]);
  await db.query('INSERT INTO transactions(beautician_id,amount_cents) VALUES($1,$2)',[ids[key],key==='a'?1111:2222]);
  await db.query('INSERT INTO expenses(beautician_id,amount_cents) VALUES($1,$2)',[ids[key],key==='a'?111:222]);
 }
});
async function as(role,actor,sql,params=[]){await db.exec('BEGIN');try{if(actor)await db.query("SELECT set_config('request.jwt.claim.sub',$1,true)",[actor]);await db.exec(`SET LOCAL ROLE ${role}`);const result=await db.query(sql,params);await db.exec('COMMIT');return result.rows;}catch(e){await db.exec('ROLLBACK');throw e;}}
async function command(actor,op,salon=null,input={}){return(await as('service_role',null,'SELECT public.salon_workspace_command($1,$2,$3,$4) result',[ids[actor]||actor,op,salon,JSON.stringify(input)]))[0].result;}
async function invite(salon,actor){const issued=newSalonInvitation();const result=await command('owner','invite',salon,{invitee_email:emails[actor],token_hash:issued.token_hash});return{...issued,...result.invitation};}
async function join(salon,actor,share=false){const issued=await invite(salon,actor);await command(actor,'accept_invite',null,{token_hash:issued.token_hash,verified_email:emails[actor],display_name:`Artist ${actor.toUpperCase()}`,share_busy:share,accept_scope:'availability_and_resources'});return issued;}
async function setup(share=false){const{salon}=await command('owner','create',null,{name:'Shared studio',address:'Fictional address',display_name:'Coordinator',share_busy:false});for(const actor of ['a','b'])await join(salon.id,actor,share);const{resource}=await command('owner','resource_create',salon.id,{name:'Room 1',kind:'room'});return{salon:salon.id,resource:resource.id};}
const range={from_date:future,to_date:next};
const reserve=(resource,start='10:00',end='11:00',key=randomUUID())=>({resource_id:resource,starts_at:`${future}T${start}:00`,ends_at:`${future}T${end}:00`,request_key:key});
async function appointment(actor,date=future,status='confirmed'){await db.query(`INSERT INTO appointments(beautician_id,client_id,starts_at,ends_at,status,client_notes,price_cents) SELECT $1,id,$2,$3,$4,'PRIVATE-HEALTH-DETAIL',7654 FROM clients WHERE beautician_id=$1 LIMIT 1`,[ids[actor],`${date}T10:00:00Z`,`${date}T11:00:00Z`,status]);}

describe('independent artist salon database boundary',()=>{
 it('defaults sharing off and returns only agreed membership fields',async()=>{const{salon}=await setup();const data=await command('a','snapshot',salon,range);expect(data.members).toHaveLength(3);expect(data.members.every(m=>!m.share_busy)).toBe(true);expect(data.salon.is_owner).toBe(false);expect(data.invitations).toEqual([]);});
 it('stores a hash and requires the matching verified email, fixed scope and consent',async()=>{
  const{salon}=await setup();const issued=await invite(salon,'outsider');const stored=(await db.query('SELECT * FROM salon_invitations WHERE id=$1',[issued.id])).rows[0];expect(stored.token_hash).toBe(issued.token_hash);expect(JSON.stringify(stored)).not.toContain(issued.token);
  await expect(command('b','preview_invite',null,{token_hash:issued.token_hash,verified_email:emails.b})).rejects.toMatchObject({message:'SALON_INVITE_INVALID'});
  await expect(command('outsider','preview_invite',null,{token_hash:issued.token_hash})).rejects.toMatchObject({message:'SALON_INVITE_INVALID'});
  const input={token_hash:issued.token_hash,verified_email:emails.outsider};expect((await command('outsider','preview_invite',null,input)).invitation.scope).toBe('availability_and_resources');
  await expect(command('outsider','accept_invite',null,{...input,display_name:'Artist',share_busy:false})).rejects.toMatchObject({message:'SALON_CONSENT_REQUIRED'});
  await expect(db.query("UPDATE salon_invitations SET scope='all_clients' WHERE id=$1",[issued.id])).rejects.toMatchObject({code:'23514'});
 });
 it('expires links, revokes replaced links and consumes each link once',async()=>{
  const{salon}=await setup();const old=await invite(salon,'outsider'),current=await invite(salon,'outsider');const input={verified_email:emails.outsider,display_name:'Artist',share_busy:false,accept_scope:'availability_and_resources'};
  await expect(command('outsider','accept_invite',null,{...input,token_hash:old.token_hash})).rejects.toMatchObject({message:'SALON_INVITE_INVALID'});
  await db.query("UPDATE salon_invitations SET expires_at=now()-interval '1 second' WHERE id=$1",[current.id]);await expect(command('outsider','accept_invite',null,{...input,token_hash:current.token_hash})).rejects.toMatchObject({message:'SALON_INVITE_INVALID'});
  const fresh=await invite(salon,'outsider');expect(await command('outsider','accept_invite',null,{...input,token_hash:fresh.token_hash})).toEqual({salon_id:salon});await expect(command('outsider','accept_invite',null,{...input,token_hash:fresh.token_hash})).rejects.toMatchObject({message:'SALON_INVITE_INVALID'});
 });
 it('denies browser table access and forged RPC actors',async()=>{
  const{salon}=await setup();for(const role of ['anon','authenticated']){for(const table of ['salon_workspaces','salon_memberships','salon_invitations','salon_resources','salon_reservations'])await expect(as(role,ids.a,`SELECT * FROM ${table}`)).rejects.toMatchObject({code:'42501'});await expect(as(role,ids.a,"SELECT salon_workspace_command($1,'snapshot',$2,$3)",[ids.owner,salon,JSON.stringify(range)])).rejects.toMatchObject({code:'42501'});}
  await expect(command('outsider','snapshot',salon,range)).rejects.toMatchObject({message:'SALON_ACCESS_DENIED'});
 });
 it('keeps artists client, money and appointment rows isolated, including from the coordinator',async()=>{
  await setup(true);await appointment('a');await appointment('b');for(const actor of ['a','b','owner']){for(const table of ['clients','transactions','expenses','appointments']){const rows=await as('authenticated',ids[actor],`SELECT * FROM ${table}`);expect(rows).toHaveLength(actor==='owner'?0:1);expect(rows.every(r=>r.beautician_id===ids[actor])).toBe(true);}for(const [table,change]of[['clients',"notes='ATTACK'"],['transactions','amount_cents=0']])expect(await as('authenticated',ids[actor],`UPDATE ${table} SET ${change} WHERE beautician_id=$1 RETURNING id`,[actor==='b'?ids.a:ids.b])).toEqual([]);}
 });
 it('shares only live busy ranges after opt-in and honours cancellation and opt-out',async()=>{
  const{salon}=await setup();await appointment('a');await appointment('b');expect((await command('owner','snapshot',salon,range)).busy).toEqual([]);await command('a','sharing',salon,{display_name:'Artist A',share_busy:true});let data=await command('b','snapshot',salon,range);expect(data.busy).toHaveLength(1);expect(Object.keys(data.busy[0]).sort()).toEqual(['ends_at','member_id','starts_at']);for(const secret of ['PRIVATE','client_id','appointment_id','price_cents','7654',emails.a,ids.a])expect(JSON.stringify(data)).not.toContain(secret);
  await db.query('UPDATE appointments SET starts_at=$2,ends_at=$3 WHERE beautician_id=$1',[ids.a,`${future}T12:00:00Z`,`${future}T13:00:00Z`]);expect((await command('b','snapshot',salon,range)).busy[0].starts_at).toBe(`${future}T12:00:00`);
  await db.query("UPDATE appointments SET status='cancelled_by_client' WHERE beautician_id=$1",[ids.a]);expect((await command('b','snapshot',salon,range)).busy).toEqual([]);await command('a','sharing',salon,{display_name:'Artist A',share_busy:false});expect((await command('b','snapshot',salon,range)).busy).toEqual([]);
 });
 it('preserves UK wall time in summer and converts another artists time zone',async()=>{const{salon}=await setup(true);await appointment('a','2027-07-01');await appointment('b','2027-07-01');await db.query("UPDATE beauticians SET timezone='America/New_York' WHERE id=$1",[ids.b]);const data=await command('owner','snapshot',salon,{from_date:'2027-07-01',to_date:'2027-07-02'});expect(data.busy.map(b=>b.starts_at).sort()).toEqual(['2027-07-01T10:00:00','2027-07-01T15:00:00']);});
 it('rejects overlaps, allows adjacent slots and makes reservation retries idempotent',async()=>{
  const{salon,resource}=await setup();const input=reserve(resource),first=await command('a','reserve',salon,input);expect(await command('a','reserve',salon,input)).toEqual(first);await expect(command('b','reserve',salon,reserve(resource,'10:30','11:30'))).rejects.toMatchObject({code:'23P01'});await command('b','reserve',salon,reserve(resource,'11:00','12:00'));expect((await command('owner','snapshot',salon,range)).reservations).toHaveLength(2);await expect(command('a','reserve',salon,{...input,ends_at:`${future}T12:00:00`})).rejects.toMatchObject({message:'SALON_REQUEST_CHANGED'});
  const member=(await db.query('SELECT id FROM salon_memberships WHERE salon_id=$1 AND beautician_id=$2',[salon,ids.b])).rows[0].id;await expect(as('service_role',null,'INSERT INTO salon_reservations(salon_id,resource_id,member_id,beautician_id,request_key,starts_at,ends_at) VALUES($1,$2,$3,$4,$5,$6,$7)',[salon,resource,member,ids.b,randomUUID(),`${future}T10:15:00Z`,`${future}T10:45:00Z`])).rejects.toMatchObject({code:'23P01'});
 });
 it('permits two different resources at one time and rejects resources from another salon',async()=>{const{salon,resource}=await setup();await command('a','reserve',salon,reserve(resource));const{resource:r}=await command('owner','resource_create',salon,{name:'Chair 1',kind:'chair'});await command('b','reserve',salon,reserve(r.id));const other=(await command('b','create',null,{name:'Other salon',display_name:'B'})).salon.id;await expect(command('b','reserve',other,reserve(resource))).rejects.toMatchObject({message:'SALON_RESOURCE_NOT_FOUND'});});
 it('revokes access and old invitations, releases future reservations, preserves appointments',async()=>{
  const{salon,resource}=await setup(true);await appointment('a');await command('a','reserve',salon,reserve(resource));const outstanding=await invite(salon,'a');const member=(await command('owner','snapshot',salon,range)).members.find(m=>m.display_name==='Artist A');await command('owner','revoke_member',salon,{member_id:member.id});await expect(command('a','snapshot',salon,range)).rejects.toMatchObject({message:'SALON_ACCESS_DENIED'});await expect(command('a','reserve',salon,reserve(resource))).rejects.toMatchObject({message:'SALON_ACCESS_DENIED'});await expect(command('a','preview_invite',null,{token_hash:outstanding.token_hash,verified_email:emails.a})).rejects.toMatchObject({message:'SALON_INVITE_INVALID'});expect((await command('owner','snapshot',salon,range)).busy).toEqual([]);await command('b','reserve',salon,reserve(resource));expect((await db.query('SELECT id FROM appointments WHERE beautician_id=$1',[ids.a])).rows).toHaveLength(1);
 });
 it('lets members leave while reserving coordinator controls',async()=>{const{salon,resource}=await setup();for(const op of ['edit','invite','resource_create','resource_edit','revoke_member','close'])await expect(command('a',op,salon,{})).rejects.toMatchObject({message:'SALON_OWNER_REQUIRED'});await command('a','reserve',salon,reserve(resource));await command('a','leave',salon);expect((await command('a','list')).salons).toEqual([]);expect((await command('owner','snapshot',salon,range)).reservations).toEqual([]);await expect(command('owner','leave',salon)).rejects.toMatchObject({message:'SALON_OWNER_CLOSE_REQUIRED'});});
 it('restricts cancellation and prevents archiving resources with upcoming reservations',async()=>{const{salon,resource}=await setup();const{reservation_id}=await command('a','reserve',salon,reserve(resource));await expect(command('b','cancel',salon,{reservation_id})).rejects.toMatchObject({message:'SALON_ACCESS_DENIED'});await expect(command('owner','resource_edit',salon,{resource_id:resource,name:'Room 1',kind:'room',active:false})).rejects.toMatchObject({message:'SALON_RESOURCE_IN_USE'});await command('owner','cancel',salon,{reservation_id});await command('owner','resource_edit',salon,{resource_id:resource,name:'Room 1',kind:'room',active:false});await expect(command('a','reserve',salon,reserve(resource))).rejects.toMatchObject({message:'SALON_RESOURCE_NOT_FOUND'});});
 it('freezes deleting artists, erases their invitation addresses and preserves other businesses',async()=>{const{salon,resource}=await setup(true);await appointment('a');await appointment('b');await command('a','reserve',salon,reserve(resource));await as('service_role',null,'INSERT INTO account_deletions(beautician_id) VALUES($1)',[ids.a]);await expect(command('a','list')).rejects.toMatchObject({message:'SALON_ACCESS_DENIED'});const view=await command('b','snapshot',salon,range);expect(view.members).toHaveLength(2);expect(view.reservations).toEqual([]);expect((await db.query('SELECT * FROM salon_invitations WHERE invitee_email=$1',[emails.a])).rows).toEqual([]);await as('service_role',null,'DELETE FROM beauticians WHERE id=$1',[ids.a]);expect((await db.query('SELECT * FROM clients WHERE beautician_id=$1',[ids.b])).rows).toHaveLength(1);expect((await db.query('SELECT * FROM appointments WHERE beautician_id=$1',[ids.b])).rows).toHaveLength(1);expect((await command('b','list')).salons).toHaveLength(1);});
 it('closes owned salons on deletion and cascades shared data without deleting other artist businesses',async()=>{const{salon,resource}=await setup();await appointment('a');await command('a','reserve',salon,reserve(resource));await as('service_role',null,'INSERT INTO account_deletions(beautician_id) VALUES($1)',[ids.owner]);expect((await command('a','list')).salons).toEqual([]);await expect(command('a','snapshot',salon,range)).rejects.toMatchObject({message:'SALON_NOT_FOUND'});await as('service_role',null,'DELETE FROM beauticians WHERE id=$1',[ids.owner]);for(const table of ['salon_workspaces','salon_memberships','salon_resources','salon_reservations','salon_invitations'])expect((await db.query(`SELECT * FROM ${table}`)).rows).toEqual([]);expect((await db.query('SELECT * FROM clients')).rows).toHaveLength(2);expect((await db.query('SELECT * FROM transactions')).rows).toHaveLength(2);expect((await db.query('SELECT * FROM appointments')).rows).toHaveLength(1);});
});
