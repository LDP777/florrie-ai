import { describe, expect, it, vi } from 'vitest';
import { switchSuggestion, treatmentSwitchPlan, treatmentSwitchRequest } from '../../src/lib/treatment-switch.js';
import { frequentReplacements, rememberReplacement, switchTerms } from '../../src/lib/treatment-quote.js';
import { selfServiceChangePlan } from '../../src/lib/appointment-message-scenario.js';

const salon = { booking_slug: 'studio' };
const menu = [
  { id: 'full', name: 'Brow Lamination & Hybrid stain' },
  { id: 'hybrid', name: 'Brow lamination maintenance - Hybrid dye' },
  { id: 'tint', name: 'Brow lamination maintenance - Tint' },
  { id: 'wax', name: 'Lip wax' },
  { id: 'hidden', name: 'Maintenance & hybrid', booking_enabled: false },
];
const request = 'I booked lamination next Friday but only need the maintenance & hybrid - is it ok to change this? Would the start time still be the same?';
describe('replacement intent uses the requested service, never an inferred client identity', () => {
  it.each([request, 'Can I swap my lamination to maintenance and hybrid please?', 'I’m booked in. Could I have maintenance & hybrid instead of lamination?', 'Can I switch my treatment to hybrid maintenance?'])('%s', text => {
    expect(treatmentSwitchRequest(text, menu)?.target?.id).toBe('hybrid');
  });
  it('accepts a quoted replacement from the current request, never a model invention', () => {
    const classified = { intent: 'reschedule', confidence: 0.95, extracted: { replacement: 'lip wax' } };
    expect(treatmentSwitchRequest('Could we make it a lip wax after all?', menu, classified)?.target?.id).toBe('wax');
    expect(treatmentSwitchRequest('What time was that again?', menu, classified)).toBeNull();
  });
  it('offers a picker when two menu options fit', () => {
    const change = treatmentSwitchRequest('Can I change my treatment to maintenance?', menu);
    expect(change.target).toBeNull();
    expect(treatmentSwitchPlan(change, salon).reply).toContain('/book/studio/manage?change=choose');
  });
  it.each(['Can I change my appointment to Friday?', 'Cancel my appointment instead', 'Can I add a lip wax to my appointment?', 'Thanks for changing my treatment!', 'I don’t want to change my treatment', 'Can I change my treatment after an allergic reaction?', 'How much is maintenance?', 'Could we do the later time instead?', 'I’m booked for training but only need maintenance'])('leaves other requests alone: %s', text => {
    expect(treatmentSwitchRequest(text, menu)).toBeNull();
  });
  it('offers an editable recovery draft when the confirmation email was lost', () => {
    const latest = { content: 'I can’t find that email sorry', channel: 'instagram', created_at: '2030-02-01T12:02Z' };
    const previous = { content: request, channel: 'instagram', created_at: '2030-02-01T12:00Z' };
    expect(switchSuggestion([latest, previous], menu, salon).text).toContain('/manage?change=hybrid');
    expect(switchSuggestion([latest, { ...previous, channel: 'sms' }], menu, salon)).toBeNull();
    expect(switchSuggestion([{ ...latest, escalated_reason: 'booking_link_stuck' }, previous], menu, salon).text).not.toContain('https');
  });
  it('recovers a missing ordinary management link without guessing which private booking belongs to the chat', () => {
    const plan = selfServiceChangePlan({ intent: 'cancellation', context: { clientUpcoming: [] }, beautician: salon });
    expect(plan.reply).toContain('/book/studio/manage');
    expect(plan.needsOwner).toBe(true);
  });
});

describe('switch guardrails and learning', () => {
  const appt = { status: 'confirmed', starts_at: '2090-07-11T10:30:00Z', treatment_id: 'full', deposit_cents: 900, deposit_paid: true };
  const target = { id: 'hybrid', price_cents: 3500, duration_minutes: 45 };
  it('uses the salon clock in summer, separates the client finish from padding and credits the deposit once', () => {
    const result = switchTerms({ ...appt, extra_padding_minutes: 10 }, target, [{ type: 'deposit', status: 'completed', amount_cents: 900 }]);
    expect(result.quote).toMatchObject({ finishesAt: '2090-07-11T11:15:00', remaining: 2600 });
    expect(result.endsAt).toBe('2090-07-11T11:25:00');
  });
  it('sends complex payment, late and multi-service cases to the salon', () => {
    for (const edit of [{ deposit_cents: 4000 }, { deposit_status: 'pending' }, { package_redemption: true }, { extra_treatment_ids: ['wax'] },
      { policy_snapshot: { cancellation_notice_hours: 48 }, starts_at: new Date(Date.now()+7200000).toISOString() }]) {
      expect(switchTerms({ ...appt, ...edit }, target, []).error).toBeTruthy();
    }
    expect(switchTerms(appt, target, [{ type: 'refund', status: 'completed' }]).error).toBeTruthy();
  });
  it('counts only the salon and the pair, then ranks eligible choices after three selections', async () => {
    const db = { rpc: vi.fn(async () => ({})), from: () => db, select: () => db,
      eq: vi.fn(() => db), gte: vi.fn(() => db), order: async () => ({ data: [{ replacement_id: 'hidden' }, { replacement_id: 'hybrid' }] }) };
    await rememberReplacement(db, 'studio', 'full', 'hybrid', console);
    expect(db.rpc).toHaveBeenCalledWith('count_treatment_switch', { p_salon: 'studio', p_original: 'full', p_replacement: 'hybrid' });
    expect(await frequentReplacements(db, 'studio', 'full', [target])).toEqual(['hybrid']);
    expect(db.gte).toHaveBeenCalledWith('selections', 3);
    expect(db.eq).toHaveBeenCalledWith('beautician_id', 'studio');
  });
});
