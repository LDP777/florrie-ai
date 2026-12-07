import test from 'node:test';
import assert from 'node:assert/strict';
import { sortTasks, taskFor, needsTestRecord, recordPath, appointmentPath, visitTime } from './brief-care.js';

test('work comes first and waiting never masks a review, failed reminder or missing confirmation', () => {
  const form = { kind: 'forms', patch: 'ready', name: 'Mia', forms: 1, within72: true };
  const visit = { ...form, kind: 'check_record', patch: 'check_record' };
  const concern = { ...form, reviewForm: true, forms: 0 };
  assert.deepEqual(sortTasks([form, visit, concern]), [concern, visit, form]);
  for (const patch of ['booked', 'waiting', 'ready', 'not_required']) {
    assert.equal(taskFor({ ...form, patch }).waiting, true);
    assert.equal(taskFor({ ...form, patch, confirmation: true }).waiting, false);
    assert.equal(taskFor({ ...form, patch, followUp: 'check' }).waiting, false);
    assert.equal(taskFor({ ...form, patch, reviewForm: true }).waiting, false);
  }
  assert.equal(taskFor({ ...visit, followUp: 'accepted', canArrange: false }).waiting, false);
  assert.equal(taskFor({ ...form, patch: null }).waiting, false);
  assert.match(taskFor(visit).title, /patch test/);
});

test('the appointment and submitted response use their own identities and the salon clock', () => {
  const row = { id: 'visit', client: 'a&b', when: '2026-07-10T11:15' };
  assert.match(visitTime(row.when), /11:15$/);
  assert.equal(appointmentPath(row), '/calendar/week?date=2026-07-10&view=day&appt=visit');
  assert.equal(
    recordPath(row, { responseId: 'exact' }),
    '/compliance?tab=records&clientId=a%26b&response=exact',
  );
  assert.equal(recordPath(row, { id: 'template' }), '/compliance?tab=records&clientId=a%26b');
});

test('never offer an inline test record over a flagged answer or prior reaction', () => {
  const row = { patch: 'needed', tests: [{ id: 'one' }] };
  assert.ok(needsTestRecord(row));
  assert.ok(!needsTestRecord({ ...row, reviewTest: true }));
  assert.ok(!needsTestRecord({ ...row, forms: [{ review: true }] }));
  assert.ok(!needsTestRecord({ ...row, tests: [] }));
});
