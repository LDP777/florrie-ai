import { it, expect } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';
it('records versioned owner decisions atomically, keeps them private, and leaves existing salons opted out',async()=>{
 const db=new PGlite();const salon='00000000-0000-0000-0000-000000000001',user='00000000-0000-0000-0000-000000000002',other='00000000-0000-0000-0000-000000000003';
 const decide=(granted,actor=user)=>db.query('SELECT record_ai_data_permission($1,$2,$3,$4,$5) AS value',[salon,actor,granted,'anthropic-2026-11-29','settings']);
 try{
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE beauticians(id uuid PRIMARY KEY,auth_id uuid); GRANT SELECT,UPDATE ON beauticians TO service_role;');
  await db.query('INSERT INTO beauticians VALUES($1,$2)',[salon,user]);
  const sql=await readFile(new URL('../../../supabase/migrations/20261129013950_ai_data_permission.sql',import.meta.url),'utf8');await db.exec(sql);
  expect((await db.query('SELECT * FROM ai_data_permissions')).rows).toHaveLength(0);
  await db.exec('SET ROLE service_role');
  for(const params of [[salon,user,null,'anthropic-2026-11-29','settings'],[salon,user,true,null,'settings'],[salon,user,true,'anthropic-2026-11-29',null]]) await expect(db.query('SELECT record_ai_data_permission($1,$2,$3,$4,$5)',params)).rejects.toThrow(/Invalid AI permission/);
  await expect(decide(true,other)).rejects.toThrow(/owner mismatch/);
  expect((await decide(true)).rows[0].value).toMatchObject({granted:true,auth_user_id:user,version:'anthropic-2026-11-29',provider:'Anthropic',source:'settings'});
  await db.exec('RESET ROLE');
  await db.exec('ALTER TABLE ai_data_permission_events ADD CONSTRAINT synthetic_audit_failure CHECK (granted)');
  await expect(decide(false)).rejects.toThrow(/synthetic_audit_failure/);
  expect((await db.query('SELECT granted FROM ai_data_permissions')).rows[0].granted).toBe(true);
  await db.exec('ALTER TABLE ai_data_permission_events DROP CONSTRAINT synthetic_audit_failure');
  expect((await decide(false)).rows[0].value.granted).toBe(false);
  expect((await db.query('SELECT granted FROM ai_data_permission_events ORDER BY id')).rows.map(r=>r.granted)).toEqual([true,false]);
  for(const role of ['anon','authenticated']){await db.exec('SET ROLE '+role);await expect(db.query('SELECT * FROM ai_data_permissions')).rejects.toThrow(/permission denied/);await expect(db.query('SELECT * FROM ai_data_permission_events')).rejects.toThrow(/permission denied/);await expect(decide(true)).rejects.toThrow(/permission denied/);await db.exec('RESET ROLE');}
  await db.query('DELETE FROM beauticians WHERE id=$1',[salon]);
  expect((await db.query('SELECT * FROM ai_data_permissions')).rows).toHaveLength(0);
  expect((await db.query('SELECT * FROM ai_data_permission_events')).rows).toHaveLength(0);
 }finally{await db.close();}
});
