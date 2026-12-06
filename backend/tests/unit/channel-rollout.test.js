import { describe, it, expect } from 'vitest';
import { serviceSmsConfigured, smsProviderReadiness, instagramSignupAvailability } from '../../src/lib/channel-rollout.js';

describe('provider readiness is separate from saved credentials', () => {
  it('uses the active service provider without enabling trial or misconfigured sends', () => {
    const works = { SMS_PROVIDER: 'smsworks', SMS_WORKS_JWT: 'test' };
    expect(serviceSmsConfigured({ ...works, BIRD_API_KEY: 'old' })).toBe(false);
    expect(serviceSmsConfigured({ ...works, SMS_WORKS_LIVE_ENABLED: 'true' })).toBe(true);
    expect(serviceSmsConfigured({ SMS_PROVIDER: 'smsworks', SMS_WORKS_LIVE_ENABLED: 'true' })).toBe(false);
    expect(serviceSmsConfigured({ SMS_PROVIDER: 'typo', BIRD_API_KEY: 'old' })).toBe(false);
    expect(serviceSmsConfigured({ BIRD_API_KEY: 'existing' })).toBe(true);
  });

  it('does not promise SMS from a key alone or an approval flag without credentials', () => {
    expect(smsProviderReadiness({ BIRD_API_KEY: 'fake' })).toMatchObject({ available: false, status: 'approval_pending' });
    expect(smsProviderReadiness({ BIRD_SMS_REGISTRATION_APPROVED: 'true' }).available).toBe(false);
    expect(smsProviderReadiness({ BIRD_API_KEY: 'fake', BIRD_SMS_REGISTRATION_APPROVED: 'false' }).available).toBe(false);
    expect(smsProviderReadiness({ BIRD_API_KEY: 'fake', BIRD_SMS_REGISTRATION_APPROVED: 'true' })).toMatchObject({ available: true, status: 'ready_for_test' });
  });

  it('keeps new Instagram salons out of the unapproved flow while allowing reconnection', () => {
    expect(instagramSignupAvailability({ id: 'new-salon' }, true, {}).available).toBe(false);
    expect(instagramSignupAvailability({ id: 'existing', instagram_page_id: 'account' }, true, {}).available).toBe(true);
    expect(instagramSignupAvailability({ id: 'existing', instagram_page_id: 'account' }, false, {}).available).toBe(false);
  });

  it('allows only the exact pilot owner until public signup is approved', () => {
    const env = { INSTAGRAM_SIGNUP_ALLOWLIST: ' demo-salon, second-demo ' };
    expect(instagramSignupAvailability({ id: 'demo-salon' }, true, env).available).toBe(true);
    expect(instagramSignupAvailability({ id: 'demo' }, true, env).available).toBe(false);
    expect(instagramSignupAvailability({ id: 'new' }, true, { INSTAGRAM_PUBLIC_SIGNUP_ENABLED: 'true' }).available).toBe(true);
  });
});
