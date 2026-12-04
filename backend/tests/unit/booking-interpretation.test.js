import { describe, expect, it } from 'vitest';
import {
  finishAnswer,
  localInterpretation,
  offerKey,
  readInterpretation,
  slotFacts,
  withinClientHours,
} from '../../src/lib/booking-interpretation.js';

const slots = ['14:00', '16:30', '17:30'].map((time) => ({
  date: '2027-01-11',
  time,
  iso: '2027-01-11T' + time + ':00Z',
}));
const options = slotFacts(slots, 45);
describe('appointment choice boundaries', () => {
  it('computes client finish times from treatment minutes', () => {
    expect(options.map((o) => o.finish)).toEqual(['14:45', '17:15', '18:15']);
  });
  it('distinguishes leaving work from leaving the salon', () => {
    expect(withinClientHours('I finish work at 5', options)).toEqual(options.slice(2));
    expect(withinClientHours('I need to be out by 5', options)).toEqual(options.slice(0, 1));
    expect(withinClientHours('After 4 and need to leave by 6', options)).toEqual(options.slice(1, 2));
  });
  it('distinguishes strict deadlines and refuses ambiguous ones', () => {
    expect(finishAnswer('before 5.15pm', options).options).toEqual([1]);
    expect(finishAnswer('by 5.15pm', options).options).toEqual([1, 2]);
    expect(finishAnswer('half four please xx', options).options).toEqual([1]);
    expect(finishAnswer('either 4 or 6, depends', options).kind).toBe('review');
  });
  it('asks for a departure deadline and remembers the proposed start', () => {
    expect(localInterpretation('If I did the 5.30 would I make my train?', options)).toEqual({
      kind: 'ask_finish',
      options: [3],
    });
  });
  it('preserves both dates for the same time', () => {
    const two = [options[0], { ...options[0], option: 2, date: '2027-01-12', weekday: 'Tuesday' }];
    expect(localInterpretation('2 is good either day', two).options).toEqual([1, 2]);
  });
  it('binds responses to the treatment, displayed order and meaning of the last question', () => {
    const state = { treatment_id: 'a', offered: slots };
    const key = offerKey(state);
    expect(offerKey({ ...state, treatment_id: 'b' })).not.toBe(key);
    expect(offerKey({ ...state, offered: [...slots].reverse() })).not.toBe(key);
    expect(
      offerKey({
        ...state,
        offered: [{ ...slots[0], booking_preferences: { awaitingFinish: true } }, ...slots.slice(1)],
      }),
    ).not.toBe(key);
  });
  it('refuses truncated replies and invented actions even with valid numbers', () => {
    const reply = 'last please';
    const answer = { kind: 'narrow', options: [3], evidence: 'last' };
    const response = (value, stop_reason) => ({
      stop_reason,
      content: [{ type: 'text', text: JSON.stringify(value) }],
    });
    expect(readInterpretation(response(answer, 'max_tokens'), reply, options)).toBeNull();
    expect(readInterpretation(response({ ...answer, book: true }, 'end_turn'), reply, options)).toBeNull();
  });
});
