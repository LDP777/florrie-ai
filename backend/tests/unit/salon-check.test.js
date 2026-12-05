import { describe, it, expect } from 'vitest';
import { salonCheck, reviewState } from '../../src/lib/salon-check.js';

function fixture(overrides = {}) {
  const calls = [];
  const results = {
    beauticians: { data: { timezone:'Europe/London' } },
    appointments: { data: [
      { starts_at:'2026-08-02T09:30:00Z', confirmation_sent_at:'sent', consultation_responses:[{status:'pending'}], name:'Private' },
      { starts_at:'2026-08-03T11:00:00Z', confirmation_sent_at:null, consultation_responses:[] },
      { starts_at:'2026-08-04T10:00:00Z', confirmation_sent_at:'sent', consultation_responses:[] },
    ] },
    recurring_expenses: { count:0 }, ...overrides,
  };
  return { calls, from(table) {
    const q = { abortSignal: async () => results[table] };
    for (const method of ['select','eq','lt','gte','limit','order','single','in']) q[method] = (...args) => {
      calls.push([table, method, ...args]); return q;
    };
    return q;
  }};
}
describe('salon check', () => {
  it('uses salon time, scopes every read and returns only actionable visits without identities', async () => {
    const db = fixture();
    expect(await salonCheck(db,'owner',new Date('2026-08-01T23:15:00Z'))).toEqual({
      visits:[{when:'2026-08-02T09:30',forms:1,confirmation:false,patch:null},{when:'2026-08-03T11:00',forms:0,confirmation:true}],
      reviews:'link', costs:0,
    });
    expect(db.calls).toEqual(expect.arrayContaining([
      ['beauticians','eq','id','owner'], ['appointments','eq','beautician_id','owner'],
      ['appointments','eq','consultation_responses.beautician_id','owner'],
      ['appointments','eq','consultation_responses.status','pending'], ['appointments','eq','status','confirmed'],
      ['appointments','gte','starts_at','2026-08-02T00:15:00.000Z'], ['appointments','lt','starts_at','2026-08-09T00:15:00.000Z'],
      ['recurring_expenses','eq','beautician_id','owner'], ['recurring_expenses','lt','next_due_date','2026-08-02'],
    ]));
  });
  it('points the artist to the client record when a previous visit lacks test coverage', async () => {
    const db = fixture({
      beauticians:{data:{id:'owner'}},
      appointments:{data:[{id:'visit',client_id:'client',treatment_id:'brow',starts_at:'2026-12-05T11:00:00Z',
        confirmation_sent_at:'sent',consultation_responses:[{status:'pending'}]}]},
      clients:{data:[{id:'client',total_visits:3}]},
      treatments:{data:[{id:'brow',requires_patch_test:true}]},
      patch_tests:{data:[]},
    });
    expect((await salonCheck(db,'owner')).visits[0]).toMatchObject({client:'client',patch:'check_record',forms:1});
    for (const table of ['clients','treatments','patch_tests']) expect(db.calls).toContainEqual([table,'eq','beautician_id','owner']);
  });
  it('keeps unknown checks distinct from zero', async () => {
    expect(await salonCheck(fixture({appointments:{error:true},recurring_expenses:{error:true}}),'owner'))
      .toEqual({visits:null,costs:null,reviews:'link'});
    expect(await salonCheck(fixture({beauticians:{error:true}}),'owner')).toEqual({visits:null,costs:null,reviews:null});
  });
  it('distinguishes a link, an explicit start, a pause and an opt-out', () => {
    const b = {google_place_id:'ChIJ12345678901234567890123',autonomy:{review_request:'auto'}};
    expect(reviewState(b)).toBe('start');
    b.autonomy.review_request_started_at = '2026-10-01';
    expect(reviewState(b)).toBe('auto');
    b.client_reminder_prefs = {paused:true};
    expect(reviewState(b)).toBe('paused');
    expect(reviewState({autonomy:{review_request:'off'}})).toBe('off');
  });
});
