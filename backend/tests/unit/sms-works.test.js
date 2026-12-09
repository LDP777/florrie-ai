import { describe, it, expect, vi } from 'vitest';
import { postSmsWorks, getSmsWorksReport, smsWorksStatus } from '../../src/services/sms-works.js';
import { smsProviderReadiness } from '../../src/lib/channel-rollout.js';

const env = { SMS_PROVIDER: 'smsworks', SMS_WORKS_JWT: 'test-secret', SMS_WORKS_TEST_SALONS: 'salon-a', SMS_WORKS_TEST_PHONES: '+447951400000' };
const args = { phone: '+447951400000', body: 'Florrie connection test.', owner: 'salon-a', reference: 'local-1', messageType: 'connection_test' };
const success = () => new Response(JSON.stringify({ messageid: 'provider-1', status: 'SENT' }), { status: 201 });

describe('The SMS Works transport', () => {
  it('uses the official endpoint and token, preserves the full text, disables AI rewriting and keeps the recipient out of the correlation tag', async () => {
    const request = vi.fn(async () => success());
    expect(await postSmsWorks(args, { env, request })).toEqual({ providerId: 'provider-1', status: 'accepted' });
    const [url, options] = request.mock.calls[0];
    expect(url).toBe('https://api.thesmsworks.co.uk/v1/message/send');
    expect(options.headers.Authorization).toBe('test-secret');
    expect(JSON.parse(options.body)).toEqual({ sender: 'Florrie', destination: '447951400000', content: args.body,
      ai: false, validity: 60, ttl: 20160, tag: 'florrie:local-1' });
  });
  it.each([{ owner: 'salon-b' }, { phone: '+447951400001' }, { messageType: 'appointment_reminder' }])('cannot escape the trial scope: %j', async changes => {
    const request = vi.fn();
    await expect(postSmsWorks({ ...args, ...changes }, { env, request })).rejects.toThrow('still being tested');
    expect(request).not.toHaveBeenCalled();
  });
  it('does not treat a saved token as public readiness', () => {
    expect(smsProviderReadiness(env, 'salon-a')).toMatchObject({ available: false, test_available: true });
    expect(smsProviderReadiness(env, 'salon-b')).toMatchObject({ available: false, test_available: false });
    expect(smsProviderReadiness({ ...env, SMS_WORKS_LIVE_ENABLED: 'true' })).toMatchObject({ available: true });
    expect(smsProviderReadiness({ ...env, SMS_WORKS_JWT: '', SMS_WORKS_LIVE_ENABLED: 'true' }).available).toBe(false);
    expect(smsProviderReadiness({ SMS_PROVIDER: 'typo', BIRD_API_KEY: 'other', BIRD_SMS_REGISTRATION_APPROVED: 'true' }).available).toBe(false);
  });
  it('exposes the private test without changing the default provider for customers', () => {
    const staged = { ...env, SMS_PROVIDER: 'bird', BIRD_API_KEY: 'fake', BIRD_SMS_REGISTRATION_APPROVED: 'true' };
    expect(smsProviderReadiness(staged, 'salon-a')).toMatchObject({ name: 'smsworks', available: false, test_available: true });
    expect(smsProviderReadiness(staged, 'salon-b')).toMatchObject({ name: 'bird', available: true });
  });
  it.each(['+12025550123','+447001234567','+447601234567','+441234567890','+447951'])('refuses unsupported destination %s before dispatch', async phone => {
    const request = vi.fn();
    await expect(postSmsWorks({ ...args, phone }, { env: { ...env, SMS_WORKS_LIVE_ENABLED: 'true' }, request })).rejects.toThrow('UK mobile');
    expect(request).not.toHaveBeenCalled();
  });
  it('does not truncate a long message or omit its booking link', async () => {
    const request = vi.fn();
    await expect(postSmsWorks({ ...args, body: 'a'.repeat(1281) }, { env, request })).rejects.toThrow('1,280');
    expect(request).not.toHaveBeenCalled();
  });
  it.each([500,503,504,408])('treats HTTP %s as uncertain and never retries', async status => {
    const request = vi.fn(async () => new Response('private provider body', { status }));
    await expect(postSmsWorks(args, { env, request })).rejects.toMatchObject({ deliveryUnknown: true });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('treats timeouts and malformed success as unknown, never falling through to a second provider', async () => {
    for (const reply of [async () => { throw new Error('timeout'); }, async () => new Response('{}')]) {
      const request = vi.fn(reply);
      await expect(postSmsWorks(args, { env, request })).rejects.toMatchObject({ deliveryUnknown: true });
      expect(request).toHaveBeenCalledTimes(1);
    }
  });
  it('reports exhausted credit as a definite rejection without leaking provider text', async () => {
    const request = vi.fn(async () => new Response('private content', { status: 402 }));
    await expect(postSmsWorks(args, { env, request })).rejects.toMatchObject({ deliveryUnknown: false, message: 'SMS credits need topping up. Please contact Florrie.' });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it('reads receipts only from the fixed provider origin and checks the returned ID', async () => {
    const request = vi.fn(async () => new Response(JSON.stringify({ messageid: 'wrong-id' })));
    await expect(getSmsWorksReport('../keys', { env, request })).rejects.toThrow('unavailable');
    expect(request).not.toHaveBeenCalled();
    await expect(getSmsWorksReport('provider-1', { env, request })).rejects.toThrow('did not match');
    expect(request).toHaveBeenCalledWith('https://api.thesmsworks.co.uk/v1/messages/provider-1', expect.objectContaining({
      headers: { Authorization: 'test-secret' },
    }));
  });
  it('never equates SENT with delivery', () => {
    expect(smsWorksStatus('SENT')).toBe('accepted');
    expect(smsWorksStatus('DELIVERED')).toBe('delivered');
    expect(smsWorksStatus('EXPIRED')).toBe('failed');
    expect(smsWorksStatus('unrecognised')).toBe('unknown');
  });
});

it('explains disabled sending without exposing the provider response or trying a second text',async()=>{
  const request=vi.fn(async()=>Response.json({message:'This account has been disabled. Cannot send message. private detail'},{status:403}));
  await expect(postSmsWorks(args,{env,request})).rejects.toMatchObject({
    message:'The SMS provider has disabled sending. Contact Florrie before trying again.',deliveryUnknown:false,safeSmsError:true
  });
  expect(request).toHaveBeenCalledTimes(1);
});
