import { afterAll, beforeAll, expect, it } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFile } from 'node:fs/promises';

let db;
const owner='00000000-0000-4000-8000-000000000001';
beforeAll(async()=>{
  db=new PGlite();
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated;
    CREATE TABLE expenses(id integer primary key,beautician_id uuid,receipt_image_url text);
    CREATE TABLE recurring_expenses(id integer primary key);
    INSERT INTO expenses VALUES(1,'${owner}','${owner}/receipts/existing.png');
    INSERT INTO recurring_expenses VALUES(1);
    ALTER TABLE expenses ENABLE ROW LEVEL SECURITY;
    CREATE POLICY own_expenses ON expenses TO authenticated USING (beautician_id=current_setting('app.owner')::uuid) WITH CHECK (beautician_id=current_setting('app.owner')::uuid);
    GRANT SELECT,INSERT,UPDATE,DELETE ON expenses TO authenticated;`);
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261201190440_money_expense_receipts_and_deductibility.sql',import.meta.url),'utf8'));
});
afterAll(()=>db.close());
it('preserves an existing private receipt for older app builds',async()=>{
  const {rows:[row]}=await db.query('select * from expenses where id=1');
  expect(row.receipt_url).toBe(`${owner}/receipts/existing.png`);
  expect(row.receipt_url).toBe(row.receipt_image_url);
});
it('accepts both installed and new app payloads without weakening owner access',async()=>{
  await db.exec(`SET ROLE authenticated; SET app.owner='${owner}';`);
  try{
    await db.query('insert into expenses(id,beautician_id,receipt_url) values(2,$1,null)',[owner]);
    await db.query('insert into expenses(id,beautician_id,receipt_url) values(3,$1,$2)',[owner,`${owner}/receipts/legacy.png`]);
    await db.query('insert into expenses(id,beautician_id,receipt_image_url) values(4,$1,$2)',[owner,`${owner}/receipts/current.png`]);
    const {rows}=await db.query('select * from expenses where id in (2,3,4) order by id');
    expect(rows).toHaveLength(3);
    for(const row of rows)expect(row.receipt_url).toBe(row.receipt_image_url);
    expect(rows[0].receipt_url).toBeNull();
    await expect(db.query("insert into expenses(id,beautician_id) values(5,'00000000-0000-4000-8000-000000000002')")).rejects.toThrow(/row-level security/);
  }finally{await db.exec('RESET ROLE');}
});
it('updates or removes the receipt from either field and refuses conflicting references',async()=>{
  await db.query('update expenses set receipt_url=$1 where id=1',[`${owner}/receipts/replaced.png`]);
  expect((await db.query('select receipt_image_url from expenses where id=1')).rows[0].receipt_image_url).toBe(`${owner}/receipts/replaced.png`);
  await db.exec('update expenses set receipt_image_url=null where id=1');
  expect((await db.query('select receipt_url from expenses where id=1')).rows[0].receipt_url).toBeNull();
  await expect(db.query("insert into expenses values(6,$1,'first','second')",[owner])).rejects.toThrow('Receipt references do not match');
});
it('preserves existing recurring-cost tax treatment and saves an explicit exception',async()=>{
  expect((await db.query('select tax_deductible from recurring_expenses where id=1')).rows[0].tax_deductible).toBe(true);
  await db.exec('update recurring_expenses set tax_deductible=false where id=1');
  expect((await db.query('select tax_deductible from recurring_expenses where id=1')).rows[0].tax_deductible).toBe(false);
});
