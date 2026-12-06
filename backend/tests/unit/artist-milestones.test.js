import { describe, expect, it, vi } from 'vitest';
import { visitHistory, incomeHistory, fullDiary, diaryHistory, legacyMoments, eveningIncome } from '../../src/lib/milestones.js';
import { moneyTotals, periodWindow } from '../../src/lib/money-reporting.js';
import { artistMilestones } from '../../src/services/artist-milestones.js';
import { eveningForArtist, reserveMoment } from '../../src/services/money-moments.js';

const today = '2026-07-06'; // Monday, British Summer Time
const now = new Date(today+'T18:30:00Z');
const artist = { id:'one', timezone:'Europe/London' };
const visit = (id, client_id, day=today, fields={}) => ({ id,client_id,starts_at:day+'T11:00:00Z',status:'completed',...fields });
const tx = (id, amount_cents, fields={}) => ({ id,amount_cents,created_at:today+'T13:00:00Z',status:'completed',type:'payment',payment_method:'cash',...fields });
const log = (key, fields={}) => ({ created_at:now.toISOString(),suggestion_payload:{ key,...fields } });

describe('progress from actual visits', () => {
  it('counts a person once and their return only on a different salon wall date', () => {
    const result=visitHistory([visit('b','c'),visit('a','c','2026-07-05',{starts_at:'2026-07-05T23:30:00Z'}),
      visit('d','c'),visit('n',null),visit('f','x','2026-07-07'),visit('s','x',today,{status:'no_show'}),
      visit('x','d'),visit('y','d'),visit('z','d',today,{status:'cancelled'})],today);
    expect(Object.fromEntries(result.goals.map(g=>[g.kind,g.value]))).toEqual({visits:6,clients:2,returning:1});
    expect(result.busiest).toMatchObject({date:today,value:5});
    expect(result.history.find(m=>m.kind==='returning').date).toBe(today);
    expect(result.history.find(m=>m.kind==='clients').date).toBe('2026-07-05');
  });
  it('predicts separate firsts without counting future, cancelled, stale or same-day repeats as achievements',()=>{
    const upcoming = (day,status='confirmed') => visit(day,'c',day,{status});
    const rows = [upcoming(today),upcoming('2026-07-07','cancelled'),upcoming('2026-07-08'),
      upcoming('2026-07-08'),upcoming('2026-07-12'),upcoming('2026-08-10')];
    const r = visitHistory([],today,{now,timezone:artist.timezone,rows});
    expect(r.goals.find(g=>g.kind==='clients')).toMatchObject({value:0,target:1,possibleDate:'2026-07-08'});
    expect(r.goals.find(g=>g.kind==='returning').possibleDate).toBe('2026-07-12');
    expect(r.history).toEqual([]); expect(r.busiest).toBeNull();
    expect(visitHistory([],today,{now,timezone:artist.timezone,rows:rows.slice(-1)}).goals.every(g=>!g.possibleDate)).toBe(true);
  });
  it('gives realistic next steps across large histories and first visits', () => {
    const r=visitHistory(Array.from({length:1300},(_,i)=>visit(String(i),'c'+i%292)),today);
    expect(r.goals).toContainEqual({kind:'clients',value:292,target:300});
    expect(r.goals).toContainEqual({kind:'visits',value:1300,target:1500});
    expect(r.history.filter(x=>x.kind==='visits'&&x.value===1000)).toHaveLength(1);
    expect(visitHistory([],today).goals.every(x=>x.target===1&&x.value===0)).toBe(true);
  });
});

describe('income matches Money', () => {
  it('uses the salon Monday boundary, complete duplicate groups, refunds and exclusions', () => {
    const rows=[tx('previous',500,{created_at:'2026-07-05T22:59:59Z',stripe_payment_intent_id:'duplicate'}),
      tx('duplicate',500,{stripe_payment_intent_id:'duplicate'}),tx('a',104000,{created_at:'2026-07-05T23:00:00Z'}),
      tx('refund',-5000,{type:'refund'}),tx('failed',85000,{status:'failed'}),tx('guess',20000,{payment_method:null}),
      tx('future',70000,{created_at:'2026-07-07T01:00:00Z'})];
    const r=incomeHistory(rows,now,artist.timezone);
    const totals=moneyTotals({transactions:rows,now,timezone:artist.timezone,...periodWindow('week',today)});
    expect(r.week.value).toBe(totals.income_cents);
    expect(r.best.value).toBe(99000);
    expect(r.history.some(x=>x.value===100000)).toBe(false);
    expect(eveningIncome(rows,now,artist.timezone).value).toBe(99000);
  });
  it('records the first qualifying week only and moves the date if a refund undoes the crossing', () => {
    const r=incomeHistory([tx('a',105000),tx('r',-10000,{type:'refund',created_at:'2026-07-07T08:00:00Z'}),
      tx('b',6000,{created_at:'2026-07-08T18:30:00Z'}),tx('c',200000,{created_at:'2026-07-14T12:00:00Z'})],new Date('2026-07-16'),artist.timezone);
    expect(r.history.filter(m=>m.value===100000)).toEqual([expect.objectContaining({date:'2026-07-08',start:today})]);
    expect(r.best.value).toBe(200000);
  });
});

describe('a full day must cover every open minute', () => {
  const hours={mon:{start:'09:00',end:'13:00'}};
  const blocks={closedDays:new Set(),intervals:[],dateHours:[]};
  const time=t=>today+'T'+t+':00Z';
  const slot=(a,b,status='confirmed')=>({starts_at:time(a),ends_at:time(b),status});
  const four=[slot('09:00','10:00'),slot('10:00','11:00'),slot('11:00','12:00'),slot('12:00','13:00')];
  it('rejects 90%, one minute free, overlaps, off-hours, no-shows and closed days',()=>{
    for (const last of [slot('12:00','12:36'),slot('12:00','12:59'),slot('11:00','12:00'),slot('13:00','14:00'),slot('12:00','13:00','no_show')]) {
      expect(fullDiary(today,hours,blocks,[...four.slice(0,3),last])).toBeNull();
    }
    expect(fullDiary(today,hours,{...blocks,closedDays:new Set([today])},four)).toBeNull();
    expect(fullDiary(today,hours,blocks,four)).toMatchObject({workMins:240,bookedMins:240,coverageVersion:2});
  });
  it('respects extended hours and overlapping personal breaks',()=>{
    const longer={...blocks,dateHours:[{date:today,start_time:'09:00',end_time:'14:00'}]};
    expect(fullDiary(today,hours,longer,four)).toBeNull();
    longer.intervals=[{start:new Date(time('13:00')),end:new Date(time('13:45'))},{start:new Date(time('13:30')),end:new Date(time('14:00'))}];
    expect(fullDiary(today,hours,longer,four).workMins).toBe(240);
  });
  it('preserves old busy snapshots without presenting them as full on any build',()=>{
    const old=log('fully_booked:'+today,{workMins:100,bookedMins:91});
    const rows=[old,old,log('daily:'+today),log('clients_100',{count:100}),log('first_1k_week',{pence:500000})];
    expect(diaryHistory(rows,today)).toEqual([{id:'day-'+today,date:today,kind:'busy'}]);
    expect(legacyMoments(rows,null,today).map(x=>x.key)).toEqual(['clients_100']);
    expect(legacyMoments([log('fully_booked:'+today,{coverageVersion:2,workMins:100,bookedMins:100})],null,today)).toHaveLength(1);
  });
});

// Every page must have an owner filter. Simulate PostgREST capping pages,
// a second tenant, read failures and simultaneous inserts from two hosts.
function store(tables={},fail=null) {
  const saved=new Map();
  return { saved, from(table) {
    let owner, payload;
    return {
      select(){return this;},eq(k,v){if(k==='beautician_id')owner=v;return this;},in(){return this;},gte(){return this;},not(){return this;},lte(){return this;},lt(){return this;},order(){return this;},
      contains(k,v){payload=v;return this;},
      async range(start,end){
        if (!owner) throw new Error('missing scope');
        if (table===fail) return {error:{code:'offline'}};
        const rows=(tables[table]||[]).filter(x=>(x.owner||artist.id)===owner);
        return {data:rows.slice(start,Math.min(end+1,start+100)),count:rows.length};
      },
      async limit(){return {data:[...saved.values()].filter(x=>x.beautician_id===owner&&x.suggestion_payload.key===payload.key)};},
      async insert(row){
        if (saved.has(row.id)) return {error:{code:'23505'}};
        saved.set(row.id,row);return {error:null};
      },
    };
  }};
}
describe('private reads and evening delivery',()=>{
  it('reaches beyond 1,000, omits private fields and scopes every query',async()=>{
    const db=store({appointments:[...Array.from({length:1011},(_,i)=>visit(String(i),'private-id')),visit('other','different',today,{owner:'other'})],
      transactions:[tx('a',110000),tx('b',999999,{owner:'other'})],florrie_decisions:[{id:'d',...log('fully_booked:'+today,{secret:'private-id'})}]});
    const r=await artistMilestones(db,artist,now);
    expect(r.goals.find(g=>g.kind==='visits').value).toBe(1011);
    expect(r.best.value).toBe(110000);
    expect(JSON.stringify(r)).not.toContain('private-id');
    expect(db.saved.size).toBe(0);
  });
  it('reports missing income instead of inventing zero',async()=>{
    const r=await artistMilestones(store({},'transactions'),artist,now);
    expect(r.unavailable).toEqual(['income']);expect(r.week).toBeNull();
  });
  it('reserves once across competing workers and separates owners',async()=>{
    const db=store(), p={key:'example'};
    expect((await Promise.all([reserveMoment(db,'a',p),reserveMoment(db,'a',p)])).sort()).toEqual([false,true]);
    expect(await reserveMoment(db,'b',p)).toBe(true);
  });
  it('never pushes a historical backfill, and keeps daily summaries and new celebrations separate',async()=>{
    const db=store({appointments:[visit('v','a','2025-01-02')],transactions:[tx('a',200000,{created_at:'2025-01-02T12:00:00Z'})]});
    const push=vi.fn(), deps={db,push,checkDay:async()=>null};
    await eveningForArtist(artist,now,deps);
    expect(push).not.toHaveBeenCalled();
    const fresh=store({appointments:[visit('v','a')],transactions:[tx('a',105000)]});
    await Promise.all([1,2].map(()=>eveningForArtist(artist,now,{...deps,db:fresh})));
    expect(push.mock.calls.map(c=>c[1]).sort()).toEqual(['daily_money_summary','milestone']);
  });
  it('keeps visits independent of a failed ledger and stays quiet outside local hours',async()=>{
    const push=vi.fn(), deps={db:store({appointments:[visit('v','a')]},'transactions'),push,checkDay:async()=>null};
    await eveningForArtist(artist,new Date(today+'T15:00:00Z'),deps);
    expect(push).not.toHaveBeenCalled();
    expect((await eveningForArtist(artist,now,deps)).failures).toBe(1);
    expect(push.mock.calls.map(c=>c[1])).toEqual(['milestone']);
  });
});
