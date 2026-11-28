// Provider approval is a platform concern. A saved API key is not evidence
// that a new salon can connect or that a carrier will deliver an SMS.
export function smsProviderReadiness(env = process.env) {
  const configured = !!env.BIRD_API_KEY;
  const approved = env.BIRD_SMS_REGISTRATION_APPROVED === 'true';
  return {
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
