import { it, expect, vi } from 'vitest';
const state = vi.hoisted(() => ({ historyError:false, guard:vi.fn(async()=>({delivered:false})) }));
vi.mock('../../src/services/notifications.js',()=>({sendSMS:vi.fn()}));
vi.mock('../../src/lib/outbound-guard.js',()=>({guardedSend:state.guard}));
vi.mock('../../src/lib/future-bookings.js',()=>({getFutureBookedClientIds:async()=>new Set(['booked'])}));
vi.mock('../../src/lib/billable.js',()=>({splitBillable:billable=>({billable,wouldSkip:[]})}));
vi.mock('@supabase/supabase-js',()=>({createClient:()=>({from(table){
  const rows = table==='beauticians' ? [{id:'owner'}] : ['eligible','booked','declined','withdrawn','foreign'].map(id=>({
    id,beautician_id:id==='foreign'?'other':'owner',marketing_consent:id!=='declined',marketing_opted_out_at:id==='withdrawn'?'yesterday':null,
  }));
  const predicates=[];
  const q={select:()=>q,not:()=>q,lt:()=>q,gte:()=>q,
    eq(k,v){predicates.push(r=>r[k]===v);return q;},is(k,v){return q.eq(k,v);},
    maybeSingle:async()=>({data:null,error:state.historyError}),
    then(resolve){resolve({data:rows.filter(r=>predicates.every(p=>p(r)))});}
  };
  return q;
}})}));
import {runComeback} from '../../src/jobs/comeback.js';
it('only prepares eligible clients and still uses the live send guard',async()=>{
  state.historyError=false; state.guard.mockClear();
  await runComeback();
  expect(state.guard.mock.calls.map(([x])=>x.clientId)).toEqual(['eligible']);
});
it('never sends when recent contact history is unreadable',async()=>{
  state.historyError=true; state.guard.mockClear();
  await runComeback();
  expect(state.guard).not.toHaveBeenCalled();
});
