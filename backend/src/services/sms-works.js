// Official API: https://thesmsworks.co.uk/developers
// One POST only: a timeout does not prove that the network rejected the text.
export const SMS_WORKS_BASE = 'https://api.thesmsworks.co.uk/v1';
const ID = /^[A-Za-z0-9-]{1,100}$/;
export const smsWorksId = value => typeof value === 'string' && ID.test(value);
export const smsWorksStatus = value => ({ DELIVERED: 'delivered', UNDELIVERABLE: 'failed',
  UNDELIVERED: 'failed', REJECTED: 'failed', EXPIRED: 'failed', SENT: 'accepted',
  SCHEDULED: 'accepted' }[String(value || '').toUpperCase()] || 'unknown');

export function smsWorksTrialAllowed(owner, phone, env = process.env) {
  const owners = String(env.SMS_WORKS_TEST_SALONS || '').split(',').map(s => s.trim()).filter(Boolean);
  const phones = String(env.SMS_WORKS_TEST_PHONES || '').split(',').map(s => s.trim()).filter(Boolean);
  return owners.includes(String(owner)) && phones.includes(phone);
}

function failure(message, unknown = false) {
  return Object.assign(new Error(message), { deliveryUnknown: unknown, safeSmsError: true });
}

export async function postSmsWorks({ phone, body, owner, reference, messageType }, { env = process.env, request = fetch } = {}) {
  if (!env.SMS_WORKS_JWT) throw failure('SMS connection is not configured.');
  const trial = messageType === 'connection_test' && smsWorksTrialAllowed(owner, phone, env);
  if (env.SMS_WORKS_LIVE_ENABLED !== 'true' && !trial) throw failure('SMS is still being tested by Florrie.');
  // Initial launch is UK mobile only. No international or premium destinations.
  if (!/^\+447[1-57-9]\d{8}$/.test(phone)) throw failure('Use a UK mobile number for SMS.');
  if (typeof body !== 'string' || !body.trim() || body.length > 1280) throw failure('The text must contain 1 to 1,280 characters.');
  const sender = env.SMS_WORKS_SENDER || 'Florrie';
  if (!/^[A-Za-z0-9]{4,11}$/.test(sender) || !/[A-Za-z]/.test(sender)) throw failure('SMS sender setup is incomplete.');
  let res;
  try {
    res = await request(`${SMS_WORKS_BASE}/message/send`, {
      method: 'POST', signal: AbortSignal.timeout(15000),
      headers: { Authorization: env.SMS_WORKS_JWT, 'Content-Type': 'application/json' },
      body: JSON.stringify({ sender, destination: phone.slice(1), content: body,
        // Never allow a provider-side model to rewrite appointment information.
        ai: false, validity: 60, ttl: 20160,
        tag: `florrie:${reference}` }),
    });
  } catch { throw failure('The text provider did not confirm whether the message was accepted. Do not resend yet.', true); }
  if (!res.ok) {
    // Never log/return the raw provider body: it can contain message content.
    if (res.status === 402) throw failure('SMS credits need topping up. Please contact Florrie.');
    if (res.status === 403) {
      const reason = await res.json().catch(() => null);
      if ([reason?.message,reason?.error].some(value => typeof value === 'string' && /^This account has been disabled\b/i.test(value))) {
        throw failure('The SMS provider has disabled sending. Contact Florrie before trying again.');
      }
    }
    throw failure(`The SMS provider could not accept the text (HTTP ${res.status}).`, res.status >= 500 || res.status === 408);
  }
  let data;
  try { data = await res.json(); } catch { throw failure('The text provider returned an unreadable confirmation. Do not resend yet.', true); }
  if (!smsWorksId(data?.messageid)) throw failure('The text provider did not return a message reference. Do not resend yet.', true);
  const status = smsWorksStatus(data.status);
  if (status === 'failed') throw failure('The text provider rejected the message.');
  return { providerId: data.messageid, status: status === 'delivered' ? 'delivered' : 'accepted' };
}

export async function getSmsWorksReport(id, { env = process.env, request = fetch } = {}) {
  if (!env.SMS_WORKS_JWT || !smsWorksId(id)) throw failure('SMS delivery reference is unavailable.');
  const response = await request(`${SMS_WORKS_BASE}/messages/${encodeURIComponent(id)}`, {
    headers: { Authorization: env.SMS_WORKS_JWT }, signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw failure('Could not check SMS delivery.');
  const report = await response.json();
  if (String(report?.messageid) !== id) throw failure('SMS delivery reference did not match.');
  return report;
}
