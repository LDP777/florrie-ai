import { beforeAll, afterAll, beforeEach, expect, it, vi } from 'vitest';
import express from 'express';

const state=vi.hoisted(()=>({rows:[]}));
vi.mock('../../src/config.js',()=>({supabase:{from(table){
  if(table!=='recurring_expenses')throw Error(`Unexpected table ${table}`);
  let insert,update;const filters=[];
  const settle=()=>{
    if(insert){const row={id:crypto.randomUUID(),...insert};state.rows.push(row);return {data:row,error:null};}
    const row=state.rows.find(row=>filters.every(([key,value])=>row[key]===value));
    if(row&&update)Object.assign(row,update);
    return {data:row||null,error:null};
  };
  const query={insert(value){insert=value;return query;},update(value){update=value;return query;},select(){return query;},eq(key,value){filters.push([key,value]);return query;},single:async()=>settle(),maybeSingle:async()=>settle()};
  return query;
}}}));
vi.mock('../../src/middleware/auth.js',()=>({requireAuth:(req,_res,next)=>{req.beautician={id:'owner'};next();}}));
const {default:router}=await import('../../src/routes/recurring-expenses.js');
let server,url;
beforeAll(async()=>{
  const app=express();app.use(express.json());app.use(router);
  server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
  url=`http://127.0.0.1:${server.address().port}`;
});
afterAll(()=>new Promise(resolve=>server.close(resolve)));
beforeEach(()=>{state.rows=[];});
const request=(path,method,body)=>fetch(url+path,{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
const input={amount_cents:100,category:'other',frequency:'monthly',next_due_date:'2027-01-01'};
it('stores a new non-deductible repeat and preserves the default for installed apps',async()=>{
  const response=await request('/','POST',{...input,tax_deductible:false});
  expect(response.status).toBe(201);expect((await response.json()).recurring.tax_deductible).toBe(false);
  const legacy=await request('/','POST',input);
  expect(legacy.status).toBe(201);expect((await legacy.json()).recurring.tax_deductible).toBe(true);
});
it('edits the tax choice without changing its schedule or another salon',async()=>{
  const created=await (await request('/','POST',input)).json();
  const response=await request(`/${created.recurring.id}`,'PATCH',{tax_deductible:false});
  expect(response.status).toBe(200);
  expect((await response.json()).recurring).toMatchObject({tax_deductible:false,next_due_date:'2027-01-01'});
  const unchanged=await request(`/${created.recurring.id}`,'PATCH',{vendor:'Changed label'});
  expect((await unchanged.json()).recurring.tax_deductible).toBe(false);
  state.rows[0].beautician_id='other-owner';
  expect((await request(`/${created.recurring.id}`,'PATCH',{tax_deductible:true})).status).toBe(404);
  expect(state.rows[0].tax_deductible).toBe(false);
});
it('rejects a malformed tax flag instead of silently changing it',async()=>{
  expect((await request('/','POST',{...input,tax_deductible:'false'})).status).toBe(400);
  expect(state.rows).toHaveLength(0);
});
