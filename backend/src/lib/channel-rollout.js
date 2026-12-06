// Existing Bird connections can keep their current service messages while
// registration blocks new signups. A test-only Works key never enables them.
export function serviceSmsConfigured(env = process.env) {
  if (env.SMS_PROVIDER === 'smsworks') return !!env.SMS_WORKS_JWT && env.SMS_WORKS_LIVE_ENABLED === 'true';
  return (!env.SMS_PROVIDER || env.SMS_PROVIDER === 'bird') && !!env.BIRD_API_KEY;
}

// Provider approval is a platform concern. A saved API key is not evidence
// that a new salon can connect or that a carrier will deliver an SMS.
export function smsProviderReadiness(env = process.env, ownerId = null) {
  const pilot = String(env.SMS_WORKS_TEST_SALONS || '').split(',').map(s => s.trim()).filter(Boolean).includes(String(ownerId));
  if (env.SMS_PROVIDER === 'smsworks' || pilot && !!env.SMS_WORKS_JWT) {
    const configured = !!env.SMS_WORKS_JWT;
    const available = configured && env.SMS_PROVIDER === 'smsworks' && env.SMS_WORKS_LIVE_ENABLED === 'true';
    const testAvailable = configured && (available || pilot && !!env.SMS_WORKS_TEST_PHONES?.trim());
    return { name: 'smsworks', configured, available, test_available: testAvailable,
      status: available ? 'ready_for_test' : configured ? 'testing' : 'unavailable',
      message: available ? 'SMS is provided by Florrie. Send a test to your phone before using it.'
        : 'We’re checking SMS delivery. Your reminder choices are saved; there is no provider account for you to connect.' };
  }
  if (env.SMS_PROVIDER && env.SMS_PROVIDER !== 'bird') return { name: 'unknown', configured: false, available: false, test_available: false, status: 'unavailable', message: 'SMS setup is being completed by Florrie.' };
  const configured = !!env.BIRD_API_KEY;
  const approved = env.BIRD_SMS_REGISTRATION_APPROVED === 'true';
  return {
    name: 'bird', configured, test_available: configured && approved,
    available: configured && approved,
    status: !configured ? 'unavailable' : approved ? 'ready_for_test' : 'approval_pending',
    message: !configured ? 'SMS setup is being completed by Florrie.' : approved
      ? 'SMS is provided by Florrie. Send a test to your phone before using it.'
      : 'SMS is awaiting sender approval. There is nothing you need to connect.',
  };
}

export function instagramSignupAvailability(owner, configured, env = process.env) {
  if (!configured) return { available: false, status: 'unavailable', message: 'Instagram setup is temporarily unavailable. Please check again later.' };
  // Existing accounts must be able to repair access while public review runs.
  const existing = !!owner?.instagram_page_id;
  const testers = String(env.INSTAGRAM_SIGNUP_ALLOWLIST || '').split(',').map(id => id.trim()).filter(Boolean);
  const available = existing || env.INSTAGRAM_PUBLIC_SIGNUP_ENABLED === 'true' || testers.includes(String(owner?.id));
  return { available, status: available ? 'available' : 'approval_pending', message: available
    ? 'Sign in with your Instagram Business or Creator account.'
    : 'Connections for new salons are awaiting Meta approval. You can finish the rest of your setup.' };
}
