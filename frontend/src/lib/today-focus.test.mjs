import test from 'node:test';
import assert from 'node:assert/strict';
import { composeToday } from './today-focus.js';

const date = '2026-12-10';
const visit = {
  kind: 'check_record',
  id: 'a',
  client: 'c',
  name: 'Sam',
  when: date + 'T11:00',
  within72: true,
};
const enquiry = { kind: 'enquiry', id: 'm', client: 'thread', name: 'Sam' };
const windowAt = (start, end) => ({ date, start, end });
const opening = { kind: 'gap', gap: windowAt('12:15', '13:00') };
const brief = {
  brief: { actions: [visit] },
  opportunities: { enquiries: [enquiry] },
  openings: { openings: [opening] },
};
const empty = { brief: { actions: [] }, opportunities: { enquiries: [] }, openings: { openings: [] } };
const lead = {
  type: 'lead',
  id: 'lead-m',
  action: { kind: 'thread_draft', client_id: 'thread', message_id: 'm' },
};
const patch = { type: 'patch_test', id: 'patch-a', visit: { id: 'a' }, action: { kind: 'care_day', date } };
const gap = {
  type: 'gap',
  id: 'gap-' + date + '-12:00',
  slot: windowAt('12:00', '13:00'),
  expires_at: date + 'T13:00:00Z',
};
const holiday = { type: 'holiday_habit', id: 'bank', action: { kind: 'protect_time', date: '2026-12-25' } };
const awayIdea = { type: 'before_time_off', id: 'away' };
const group = (result, label) => result.groups.find(([name]) => name === label)?.[1] || [];
const ids = (rows) => rows.map((x) => x.id);

test('three overlapping jobs leave all three idea slots free, with one visit, thread and opening', () => {
  const original = structuredClone(brief);
  const result = composeToday(
    brief,
    [],
    [
      patch,
      lead,
      gap,
      holiday,
      awayIdea,
      awayIdea,
      { type: 'lapsed_regular', id: 'back' },
      { ...awayIdea, id: 'extra' },
    ],
  );
  assert.equal(result.count, 3);
  assert.equal(result.urgent, 1);
  assert.deepEqual(ids(result.ideas), ['bank', 'away', 'back']);
  assert.equal(result.clients[0].plan.id, patch.id);
  assert.equal(result.replies[0].draft, lead);
  assert.deepEqual(group(result, 'Openings'), [opening]);
  assert.deepEqual(brief, original);
});
test('one client can have two jobs and two people can have the same name', () => {
  const other = { ...patch, id: 'patch-b', visit: { id: 'b' }, person: 'Sam' };
  const price = { type: 'set_price', id: 'price-a', person: 'Sam' };
  const payment = { type: 'money', id: 'money-b', person: 'Sam' };
  const result = composeToday(brief, [], [other, price, payment]);
  assert.deepEqual(ids(result.clients), ['a', 'patch-b']);
  assert.deepEqual(ids(group(result, 'Salon')).sort(), ['money-b', 'price-a']);
  assert.deepEqual(result.ideas, []);
});
test('handled replies stay handled during partial failure, while a genuinely new enquiry survives', () => {
  const partial = { ...brief, opportunities: null };
  assert.equal(composeToday(brief, ['m'], [lead]).replies.length, 0);
  assert.equal(composeToday(partial, ['m'], [lead]).replies.length, 0);
  const next = { ...lead, id: 'lead-next', action: { ...lead.action, message_id: 'next' } };
  assert.deepEqual(ids(composeToday(partial, ['m'], [next]).replies), ['lead-next']);
  assert.equal(
    composeToday(brief, [], [next]).replies[0].draft,
    undefined,
    'never insert a different message’s draft',
  );
});
test('the same opening can start later after booking lead time, adjacent slots and other dates stay separate', () => {
  const other = { ...gap, id: 'other', slot: windowAt('13:00', '14:00') };
  const tomorrow = { ...gap, id: 'tomorrow', slot: { ...gap.slot, date: '2026-12-11' } };
  const result = composeToday(brief, [], [{ ...gap, slot: undefined }, other, tomorrow]);
  assert.deepEqual(
    group(result, 'Openings').map((x) => x.gap),
    [opening.gap, other.slot, tomorrow.slot],
  );
});
test('personal time that conflicts with an offer becomes a choice alongside that opening', () => {
  const rest = {
    id: 'rest',
    type: 'personal_rhythm',
    action: { kind: 'protect_time', date, start_time: '12:30', end_time: '13:15' },
  };
  const result = composeToday(brief, [], [rest, holiday]);
  assert.deepEqual(ids(result.ideas), ['bank']);
  assert.deepEqual(ids(group(result, 'Openings')[0].alternatives), ['rest']);
  assert.deepEqual(ids(composeToday(empty, [], [rest]).ideas), ['rest']);
  assert.deepEqual(
    ids(
      group(composeToday(brief, [], [{ ...holiday, action: { kind: 'protect_time', date } }]), 'Openings')[0]
        .alternatives,
    ),
    ['bank'],
  );
});
test('an unusually busy day gets one day plan, even with several checks. A separate day remains an idea', () => {
  const day = { type: 'busy_day', id: 'full', action: { kind: 'care_day', date } };
  const data = { ...brief, brief: { actions: [visit, { ...visit, id: 'b' }] } };
  const result = composeToday(
    data,
    [],
    [patch, day, { ...day, id: 'next', action: { ...day.action, date: '2026-12-14' } }],
  );
  assert.deepEqual(ids(result.clients.flatMap((x) => x.plan || [])), ['full']);
  assert.deepEqual(ids(result.ideas), ['next']);
});
test('avoid a rebooking nudge while a reply is due, including a collapsed or handled enquiry', () => {
  const back = { type: 'lapsed_regular', id: 'reconnect', link_state: { clientId: 'thread' } };
  const closure = { type: 'before_time_off', id: 'away', action: { clients: [{ id: 'thread' }] } };
  assert.deepEqual(composeToday(brief, ['m'], [back, closure]).ideas, []);
  assert.deepEqual(composeToday(empty, [], [lead, back, closure]).ideas, []);
  assert.deepEqual(ids(composeToday(empty, [], [back, closure]).ideas), ['reconnect', 'away']);
});
test('slow reads do not flash duplicates. Failed sources still leave independent actions reachable', () => {
  const cards = [lead, patch, gap, awayIdea];
  assert.equal(composeToday({}, [], cards).count, 0);
  assert.deepEqual(
    ids(composeToday({}, [], cards).ideas),
    [],
    'wait for the outstanding enquiries before proposing outreach',
  );
  const result = composeToday({ brief: null, opportunities: null, openings: null }, [], cards);
  assert.equal(result.count, 3);
  assert.deepEqual(ids(result.clients), [patch.id]);
  assert.deepEqual(ids(result.replies), [lead.id]);
  assert.deepEqual(ids(group(result, 'Openings')), [gap.id]);
});
test('month comparisons stay accessible without inflating the morning task count or adding filler', () => {
  const trend = { kind: 'trend', current: 4, previous: 2 };
  const data = { ...empty, opportunities: { enquiries: [], trend } };
  const result = composeToday(data);
  assert.equal(result.count, 0);
  assert.deepEqual(result.ideas, []);
  assert.equal(result.compare, trend);
  assert.deepEqual(group(composeToday(data, [], [], true), 'Salon'), [trend]);
});

test('draft approvals are work and an unanswered reply takes precedence over a form already sent', () => {
  const waiting = { ...visit, kind: 'forms', patch: 'ready', forms: 1 };
  const result = composeToday(
    { ...brief, brief: { actions: [waiting] } },
    [],
    [{ type: 'content_ready', id: 'post' }],
  );
  assert.equal(result.groups[0][0], 'Replies');
  assert.deepEqual(ids(group(result, 'Salon')), ['post']);
  assert.deepEqual(result.ideas, []);
});
test('a day plan stays available once when only the secondary feed knows about a visit', () => {
  const plan = { type: 'busy_day', id: 'full', action: { kind: 'care_day', date } };
  const result = composeToday({ ...empty, brief: null }, [], [patch, plan]);
  assert.equal(result.clients[0].plan.id, 'full');
  assert.equal(result.clients[0].card.dayPlanInBrief, true);
  assert.deepEqual(result.ideas, []);
});
