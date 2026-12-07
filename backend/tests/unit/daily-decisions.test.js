import { describe, expect, it } from 'vitest';
import { decisionsForVisits, chooseOpenings } from '../../src/lib/daily-decisions.js';
import { winningTreatment, campaignNumbers } from '../../src/services/content-v2/learning.js';
import { planPosts } from '../../src/services/content-v2/planner.js';
import { validateRequest } from '../../src/services/content-v2/index.js';

const now = new Date('2026-12-05T10:00:00Z');
const brow = {
  id: 'b',
  name: 'Brows',
  category: 'Brows',
  first: 600,
  last: 630,
  is_active: true,
  price_cents: 2500,
  duration_minutes: 30,
};
const lash = { ...brow, id: 'l', name: 'Lashes', category: 'Lashes' };
const gap = {
  date: '2026-12-08',
  dayLabel: 'Tue 8 Dec',
  start: '10:00',
  end: '11:00',
  duration_minutes: 60,
  fits: [brow],
};
const history = (days, id = 'c') =>
  days.map((n) => {
    const time = +now - n * 86400000;
    return {
      client_id: id,
      treatment_id: 'b',
      starts_at: new Date(time).toISOString(),
      ends_at: new Date(time + 1800000).toISOString(),
      status: 'completed',
    };
  });
const people = [{ id: 'c', name: 'Sam', channel: 'email' }];
const matches = (rows, wait = []) => chooseOpenings([gap], [brow], now, people, wait, rows)[0].matches;
describe('Decisions for this week', () => {
  it('puts review ahead of routine forms and keeps the exact visit even without forms', () => {
    const items = decisionsForVisits([
      { id: 'form', when: '2026-12-05', forms: 1, patch: 'ready' },
      { id: 'care', when: '2026-12-06', forms: 0, patch: 'review' },
      { id: 'done', when: '2026-12-06', forms: 0, patch: 'ready' },
    ]);
    expect(items.map((i) => i.id)).toEqual(['care', 'form']);
  });
  it('shows a flagged submission even when no forms are pending, once per appointment', () => {
    const visit={id:'a',when:'2026-12-07T11:00',patch:'ready',forms:0,service:'Brows',reviewForm:true};
    expect(decisionsForVisits([visit])).toMatchObject([{...visit,kind:'forms'}]);
    expect(decisionsForVisits([{...visit,patch:'review',confirmation:true}])).toMatchObject([{kind:'review',reviewForm:true}]);
    expect(decisionsForVisits([{...visit,reviewForm:false}])).toEqual([]);
  });
  it('finds a due regular, distinguishes a late return and never infers a rhythm from a single visit', () => {
    expect(matches(history([25, 53, 81]))[0].reason).toContain('4 weeks');
    expect(matches(history([60, 88, 116]))[0].overdue).toBe(true);
    expect(matches(history([60]))).toEqual([]);
    expect(matches(history([65, 93]))[0].reason).toContain('Last here 65 days ago');
    expect(matches(history([65, 180]))).toEqual([]);
    expect(matches(history([200, 228]))).toEqual([]);
    expect(matches([...history([65, 93]), { ...history([30])[0], treatment_id: 'l' }])).toEqual([]);
  });
  it('includes a matching cancellation even if three earlier days also fit', () => {
    const gaps=[8,9,10,11].map(d=>({...gap,date:'2026-12-'+String(d).padStart(2,'0')}));
    const cancelled=[{starts_at:'2026-12-11T10:10Z',ends_at:'2026-12-11T10:40Z'}];
    const picks=chooseOpenings(gaps,[brow],now,people,[],history([25,53,81]),cancelled);
    expect(picks[0]).toMatchObject({cancellation:true,gap:{date:'2026-12-11'}});
    expect(picks).toHaveLength(3);
  });
  it('offers the first bookable start after notice, keeping the original end', () => {
    const [item] = chooseOpenings([{ ...gap, fits: [{ ...brow, first: 615 }] }], [brow], now, [], [], []);
    expect(item.gap).toMatchObject({ start: '10:15', end: '11:00', duration_minutes: 45 });
  });
  it('respects a recent brow visit, a future booking, a conflicting request and an expired waitlist entry', () => {
    const due = history([25, 53, 81]);
    expect(matches([...due, ...history([2])])).toEqual([]);
    expect(matches([...due, { ...history([-10])[0], status: 'pending' }])).toEqual([]);
    const request = { client_id: 'c', treatment_id: 'b' };
    expect(matches(due, [{ ...request, preferred_days: ['Monday'] }])).toEqual([]);
    expect(matches([], [{ ...request, expires_at: '2026-12-01' }])).toEqual([]);
    expect(matches([], [request])[0].reason).toContain('waitlist');
    expect(chooseOpenings([gap], [brow], now, [], [request], due)[0].matches).toEqual([]);
  });
  it('only learns from distinct directly attributed kept appointments, with no winner for a tie', () => {
    const ids = [1, 2, 3, 4].map((appointment_id) => ({ appointment_id }));
    const rows = ids.map(({ appointment_id: id }) => ({
      id,
      status: 'confirmed',
      treatment_id: id <= 2 ? 'b' : 'l',
    }));
    expect(winningTreatment(ids, rows, [brow, lash])).toBeNull();
    rows[3].status = 'cancelled';
    expect(winningTreatment(ids, rows, [brow, lash])).toEqual({ id: 'b', name: 'Brows', count: 2 });
    expect(winningTreatment(ids, [rows[0], rows[0]], [brow])).toBeNull();
    expect(campaignNumbers({ opens: 1 })).toBeNull();
  });
  it('keeps exact times and rejects a stale gap, an incompatible treatment and a different day', () => {
    const req = validateRequest({
      type: 'fill_gap',
      day: gap.date,
      starts_at: gap.date + 'T10:00:00',
      ends_at: gap.date + 'T11:00:00',
    });
    expect(() => validateRequest({ ...req, ends_at: '2026-12-09T11:00:00' })).toThrow();
    const ctx = {
      profile: { id: 'test' },
      wallDay: '2026-12-05',
      now,
      posts: [],
      photos: [],
      rules: [],
      treatments: [brow, lash],
      gaps: [gap],
      slotsByTreatment: { b: [{ date: gap.date, time: '10:00' }], l: [{ date: gap.date, time: '10:30' }] },
    };
    const post = planPosts(req, ctx).drafts[0];
    expect(post.claims[0].treatment_ids).toEqual(['b']);
    expect(planPosts(req, { ...ctx, gaps: [{ ...gap, start: '10:30' }] }).drafts).toEqual([]);
    expect(planPosts(req, { ...ctx, slotsByTreatment: { l: ctx.slotsByTreatment.l } }).drafts).toEqual([]);
  });
});
