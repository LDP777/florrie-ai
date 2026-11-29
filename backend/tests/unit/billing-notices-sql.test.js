import {readFile} from 'node:fs/promises';
import {expect,it} from 'vitest';
import {PGlite} from '@electric-sql/pglite';
it('keeps billing delivery private, exclusive and inside the provider retry window',async()=>{
  const db=new PGlite();
  try {
    await db.exec('CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;CREATE TABLE beauticians(id uuid PRIMARY KEY);GRANT SELECT ON beauticians TO service_role;');
    await db.exec(await readFile(new URL('../../../supabase/migrations/20261129112343_billing_charge_notices.sql',import.meta.url),'utf8'));
    await db.exec(await readFile(new URL('../../../supabase/migrations/20261129120332_billing_payment_failure_notices.sql',import.meta.url),'utf8'));
    const owner='00000000-0000-0000-0000-000000000001',lease='00000000-0000-0000-0000-000000000002',other='00000000-0000-0000-0000-000000000003';
    await db.query('INSERT INTO beauticians VALUES ($1)',[owner]);
    const {rows:[row]}=await db.query("INSERT INTO billing_notices(beautician_id,subscription_id,notice_key,kind,effective_at,expires_at,payload) VALUES ($1,'sub_test',$2,'trial_charge',now()+interval '7 days',now()+interval '7 days','{}') RETURNING *",[owner,'a'.repeat(64)]);
    const {rows:[failed]}=await db.query("INSERT INTO billing_notices(beautician_id,notice_key,kind,effective_at,expires_at,payload) VALUES ($1,$2,'payment_failed',now(),now()+interval '7 days','{\"notice\":{\"invoice_id\":\"in_usage\",\"attempt_count\":1}}') RETURNING *",[owner,'b'.repeat(64)]);
    expect(failed.subscription_id).toBeNull();
    await expect(db.query("INSERT INTO billing_notices(beautician_id,notice_key,kind,effective_at,expires_at,payload) VALUES ($1,$2,'trial_charge',now(),now()+interval '7 days','{}')",[owner,'c'.repeat(64)])).rejects.toThrow('billing_notices_subscription_required');
    await db.exec('SET ROLE anon');await expect(db.query('SELECT * FROM billing_notices')).rejects.toThrow('permission denied');
    await expect(db.query('SELECT * FROM claim_billing_notice($1,$2)',[row.id,lease])).rejects.toThrow('permission denied');
    await db.exec('SET ROLE authenticated');await expect(db.query('SELECT * FROM billing_notices')).rejects.toThrow('permission denied');
    await db.exec('SET ROLE service_role');
    const claim=await db.query('SELECT * FROM claim_billing_notice($1,$2)',[row.id,lease]);expect(claim.rows).toHaveLength(1);
    expect(claim.rows[0].first_attempt_at).toBeNull();
    expect((await db.query('SELECT * FROM claim_billing_notice($1,$2)',[row.id,other])).rows).toHaveLength(0);
    await db.exec('RESET ROLE');
    await db.query("UPDATE billing_notices SET lease_until=now()-interval '1 minute',first_attempt_at=now()-interval '22 hours' WHERE id=$1",[row.id]);
    expect((await db.query('SELECT * FROM claim_billing_notice($1,$2)',[row.id,other])).rows).toHaveLength(1);
    await db.query("UPDATE billing_notices SET lease_until=now()-interval '1 minute',first_attempt_at=now()-interval '23 hours 1 minute' WHERE id=$1",[row.id]);
    expect((await db.query('SELECT * FROM claim_billing_notice($1,$2)',[row.id,lease])).rows).toHaveLength(0);
    expect((await db.query('SELECT status FROM billing_notices WHERE id=$1',[row.id])).rows[0].status).toBe('needs_review');
    await db.query("UPDATE billing_notices SET first_attempt_at=now()-interval '23 hours 1 minute' WHERE id=$1",[failed.id]);
    expect((await db.query('SELECT * FROM claim_billing_notice($1,$2)',[failed.id,lease])).rows).toHaveLength(0);
    expect((await db.query('SELECT status FROM billing_notices WHERE id=$1',[failed.id])).rows[0].status).toBe('needs_review');
    await db.query("UPDATE billing_notices SET status='pending',first_attempt_at=NULL,expires_at=now()-interval '1 minute' WHERE id=$1",[row.id]);
    expect((await db.query('SELECT * FROM claim_billing_notice($1,$2)',[row.id,lease])).rows).toHaveLength(0);
    expect((await db.query('SELECT status FROM billing_notices WHERE id=$1',[row.id])).rows[0].status).toBe('skipped');
    expect((await db.query("SELECT relrowsecurity FROM pg_class WHERE relname='billing_notices'")).rows[0].relrowsecurity).toBe(true);
    await db.query('DELETE FROM beauticians WHERE id=$1',[owner]);expect((await db.query('SELECT * FROM billing_notices')).rows).toHaveLength(0);
  } finally {await db.close();}
},30000);
