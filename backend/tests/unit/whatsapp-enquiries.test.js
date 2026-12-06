import { byId, buildUpdate, readSetting } from '../../src/lib/app-settings.js';
import { replySettings } from '../../src/lib/setup-readiness.js';
import { describe, it, expect } from 'vitest';
import {
  privateRequest,
  ownerStillHandling,
  laminationPrice,
  unsuitableReply,
} from '../../src/lib/whatsapp-enquiries.js';
import { shouldProcessInbound } from '../../src/lib/appointment-message-scenario.js';
import { correctionVoiceHints, adaptBookingStyle } from '../../src/lib/voice-corrections.js';

describe('WhatsApp enquiry boundaries', () => {
  it('reports and pauses just WhatsApp without enabling SMS or discarding other choices', () => {
    const owner = { auto_reply_enabled: false, autonomy: { whatsapp_enquiries: 'new', whatsapp_followup: true } };
    const setting = byId('auto_reply');
    expect(readSetting(setting, owner)).toBe(true);
    expect(replySettings(owner).summary).toContain('SMS replies are off');
    const patch = buildUpdate(setting, false, owner);
    expect(patch).toEqual({ autonomy: { whatsapp_enquiries: 'off', whatsapp_followup: true } });
    expect(replySettings({ ...owner, ...patch }).automatic).toBe(false);
  });
  it('keeps SMS off even for a cancellation and respects the WhatsApp stop switch', () => {
    const b = { auto_reply_enabled: true, autonomy: { whatsapp_enquiries: 'new' } };
    expect(shouldProcessInbound(b, 'Cancel my booking', 'sms')).toBe(false);
    expect(shouldProcessInbound(b, 'Hello', 'whatsapp')).toBe(true);
    b.autonomy.whatsapp_enquiries = 'off';
    expect(shouldProcessInbound(b, 'Cancel my booking', 'whatsapp')).toBe(false);
  });
  it('returns a separate booking after a closed exchange and lets its choice continue', () => {
    const now = Date.now();
    const conversation = [
      { direction: 'outbound', authored_by: 'human', created_at: new Date(now - 3600000).toISOString() },
    ];
    const held = (message) => ownerStillHandling({ conversation, message, now, messageId: 'current' });
    expect(held('Can I book a brow tint?')).toBe(true);
    conversation.push({ direction: 'inbound', content: 'Thank you xx' });
    expect(held('Friday please')).toBe(true);
    expect(held('Can I book a brow tint?')).toBe(false);
    conversation.push({
      direction: 'outbound',
      authored_by: 'ai',
      digital_employee: 'front_desk',
      ai_handled: true,
      ai_intent: 'booking_request',
    });
    expect(held('Friday please')).toBe(false);
  });
  it.each([
    'Could you do it for less if I pay cash?',
    'Any chance of mates rates?',
    'Friday please, can you knock £5 off?',
    'Is that your best price?',
  ])('holds negotiations including mixed booking requests', (message) => {
    expect(privateRequest(message, 'Alex')).toBe('exception');
  });
  it('uses changed menu prices and excludes maintenance', () => {
    const menu = [
      { name: 'Brow Lamination & tint', price_cents: 4200 },
      { name: 'Brow Lamination & Hybrid stain', price_cents: 4750 },
      { name: 'Brow lamination maintenance - Tint', price_cents: 3000 },
    ];
    expect(laminationPrice('Hey lovely, how much is brow lamination?', menu, true)).toBe(
      'Hey lovely, it depends if you want it with normal tint which is £42 or hybrid dye which is £47.50, but if you are not sure then let me know xx',
    );
    expect(laminationPrice('How much is brow lamination?', menu.slice(1), true)).toBeNull();
    expect(unsuitableReply('Hey BABE!', { avoid: ['babe'] })).toBe(true);
  });
  it('uses repeated edits on booking wording without altering a time or deposit link', () => {
    const correction = { original: 'Hey lovely, Monday xx', corrected: 'Hi lovely, Monday x' };
    const body = 'Hey lovely, 5.30pm https://example.test/pay xx';
    expect(adaptBookingStyle(body, { corrections: [correction] })).toBe(body);
    expect(adaptBookingStyle(body, { corrections: [correction, correction] })).toBe(
      'Hi lovely, 5.30pm https://example.test/pay x',
    );
  });
  it('learns the edit without carrying a private link across clients', () => {
    const hints = correctionVoiceHints({
      corrections: [
        { original: 'Hi, https://example.test/private', corrected: 'Hey, https://example.test/private xx' },
      ],
    });
    expect(hints).toContain('"xx"');
    expect(hints).not.toContain('private');
  });
});
