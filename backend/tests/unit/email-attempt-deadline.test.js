import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

process.env.RESEND_API_KEY = 'test-resend-key';
const state = vi.hoisted(() => ({ identity: vi.fn() }));
vi.mock('../../src/config.js', () => ({ supabase: { from: () => { throw Error('Unexpected database access'); } } }));
vi.mock('../../src/services/salon-email.js', () => ({ salonEmail: { identity: state.identity } }));
const { sendEmail } = await import('../../src/services/notifications.js');
const time = Date.parse('2026-12-02T15:00:00Z');
const deadline = time + 23 * 60 * 60_000;
const mail = { to: 'client@example.test', subject: 'Care guidance', text: 'Keep dry.', idempotencyKey: 'care-test-key' };
let post;
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(time);
  post = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ id: 'mail-1' }) });
  vi.stubGlobal('fetch', post);
  state.identity.mockReset().mockResolvedValue({ from: 'Salon <care@example.test>' });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('email provider attempt deadline', () => {
  it.each([1, 2])('does not make another POST when the process jumps past the deadline after attempt %i', async attempts => {
    post.mockRejectedValue(new Error('Uncertain provider response'));
    const pending = sendEmail({ ...mail, timeoutMs: 8000, attemptDeadlineAt: deadline });
    await vi.advanceTimersByTimeAsync((attempts - 1) * 1000);
    expect(post).toHaveBeenCalledTimes(attempts);
    // Simulate the worker resuming after hours suspended between retries.
    vi.setSystemTime(time + 25 * 60 * 60_000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBeNull(); expect(post).toHaveBeenCalledTimes(attempts);
  });

  it('stops at the exact deadline before the first provider request', async () => {
    expect(await sendEmail({ ...mail, attemptDeadlineAt: time })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });

  it('checks again after waiting for a salon sender identity', async () => {
    state.identity.mockImplementation(async () => {
      vi.setSystemTime(deadline);
      return { from: 'Salon <care@example.test>' };
    });
    expect(await sendEmail({ ...mail, salon: { id: 'artist' }, attemptDeadlineAt: deadline })).toBeNull();
    expect(state.identity).toHaveBeenCalledOnce(); expect(post).not.toHaveBeenCalled();
  });

  it('accepts an ISO deadline and retries normally while time remains', async () => {
    post.mockRejectedValueOnce(new Error('Temporary rejection'));
    const pending = sendEmail({ ...mail, attemptDeadlineAt: new Date(deadline).toISOString() });
    await vi.runAllTimersAsync();
    expect(await pending).toEqual({ id: 'mail-1' }); expect(post).toHaveBeenCalledTimes(2);
    expect(post.mock.calls.every(([, options]) => options.headers['Idempotency-Key'] === mail.idempotencyKey)).toBe(true);
  });

  it('preserves all three attempts for callers without a deadline', async () => {
    post.mockRejectedValueOnce(new Error('First rejection')).mockRejectedValueOnce(new Error('Second rejection'));
    const pending = sendEmail(mail); await vi.runAllTimersAsync();
    expect(await pending).toEqual({ id: 'mail-1' }); expect(post).toHaveBeenCalledTimes(3);
  });

  it.each(['invalid timestamp', NaN, Infinity, null])('fails closed for an explicitly invalid deadline (%s)', async attemptDeadlineAt => {
    expect(await sendEmail({ ...mail, attemptDeadlineAt })).toBeNull();
    expect(post).not.toHaveBeenCalled();
  });
});
