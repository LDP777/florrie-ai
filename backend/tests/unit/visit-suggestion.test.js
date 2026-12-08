import { describe, expect, it } from 'vitest';
import { visitSuggestion } from '../../src/lib/visit-suggestion.js';

describe('short visit suggestions', () => {
  const pending = { status: 'pending' };
  const review = { status: 'received', review_required: true };
  const card = (state, forms, missing_template = false) =>
    visitSuggestion('Ada', { patch: { state }, forms, missing_template });

  it('does not invent a patch test when only the form is outstanding', () => {
    const result = card('not_required', [pending]);
    expect(result.headline).toBe('Waiting for Ada’s form');
    expect(result.detail).not.toMatch(/test/i);
  });
  it('puts a missing result first and retains the pending form in the details', () => {
    const result = card('check_record', [pending]);
    expect(result.headline).toBe('Check Ada’s patch test');
    expect(result.detail).toContain('earlier test');
    expect(result.detail).toContain('form');
  });
  it('keeps review flags when several checks apply', () => {
    expect(card('ready', [review])).toMatchObject({ headline: 'Read Ada’s answers', reviewForm: true });
    const result = card('review', [review]);
    expect(result.headline).toBe('Review Ada’s test result');
    expect(result.reviewForm).toBe(true);
    expect(result.detail).toContain('consultation');
  });
  it('distinguishes timing, booked tests, the waiting period and missing templates', () => {
    expect(card('timing_review').headline).toContain('timing');
    expect(card('booked').headline).toContain('booked');
    expect(card('waiting').detail).toContain('waiting period');
    expect(card('ready', [], true).detail).toContain('template');
  });
});
