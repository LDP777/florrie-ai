import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

export async function artistCheckoutDb() {
  const db = new PGlite();
  await db.exec('CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS; CREATE TABLE beauticians(id uuid PRIMARY KEY)');
  await db.exec(await readFile(new URL('../../../supabase/migrations/20261212002000_artist_checkout_claims.sql', import.meta.url),'utf8'));
  const owner = 'b61134a9-718e-4117-a3f9-85a199339ad3';
  const other = '984cdc29-1059-4785-bf20-ffed757bd4b0';
  await db.query('INSERT INTO beauticians VALUES ($1),($2)',[owner,other]);
  return {
    db, owner, other,
    reset: () => db.exec('DELETE FROM artist_checkout_claims'),
    async rpc(name, {p_owner,p_kind,p_price,p_params,p_request}) {
      if (name !== 'claim_artist_checkout') throw Error('Unexpected checkout RPC');
      const result = await db.query('SELECT * FROM claim_artist_checkout($1,$2,$3,$4,$5)',[p_owner,p_kind,p_price,p_params,p_request]);
      return {data:result.rows[0]};
    },
    from() {
      let op = 'select', value, column;
      const filters = {};
      async function run() {
        const where = ' WHERE beautician_id=$1 AND attempt_id=$2';
        const params = [filters.beautician_id, filters.attempt_id];
        const sql = op === 'delete' ? 'DELETE FROM artist_checkout_claims' + where + ' RETURNING attempt_id'
          : op === 'update' ? 'UPDATE artist_checkout_claims SET '+column+'=$3' + where + ' RETURNING attempt_id'
          : 'SELECT * FROM artist_checkout_claims' + where;
        if (op === 'update') params.push(value);
        return {data:(await db.query(sql,params)).rows};
      }
      const q = { select:()=>q, eq:(k,v)=>{filters[k]=v;return q;},
        delete:()=>{op='delete';return q;},update:v=>{op='update';column=Object.hasOwn(v,'provider_id')?'provider_id':'retirement';value=v[column];return q;},
        maybeSingle:async()=>({data:(await run()).data[0] || null}), then:(yes,no)=>run().then(yes,no) };
      return q;
    }
  };
}
