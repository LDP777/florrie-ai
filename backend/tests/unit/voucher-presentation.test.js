import { describe, expect, it } from 'vitest';
import { giftDeliveryMode, maskedGiftEmail, publicGiftPresentation } from '../../src/lib/voucher-presentation.js';
import { voucherDeliveryEmail } from '../../src/lib/voucher-email.js';

describe('public gift branding and support', () => {
  it('uses only the public logo and chosen business social link', () => {
    const result = publicGiftPresentation({ logo_url: 'https://images.example.test/logo.png', email: 'owner@private.test', phone: 'private-number',
      stripe_account_id: 'private-account', social_links: { instagram: '@fictional.artist', website: 'https://artist.example.test' } });
    expect(result).toEqual({ logo_url: 'https://images.example.test/logo.png', support_url: 'https://www.instagram.com/fictional.artist/', support_label: 'Contact on Instagram' });
    expect(JSON.stringify(result)).not.toMatch(/private/);
  });
  it('normalises Instagram profile links and falls back to the public website', () => {
    expect(publicGiftPresentation({ social_links: { instagram: 'https://www.instagram.com/fictional.artist/?igsh=example' } }).support_url).toBe('https://www.instagram.com/fictional.artist/');
    expect(publicGiftPresentation({ social_links: { instagram: 'https://not-instagram.test/fake', website: 'artist.example.test/contact' } }).support_url).toBe('https://artist.example.test/contact');
  });
  it('rejects script, insecure, local and credential-bearing URLs', () => {
    for (const url of ['javascript:alert(1)', 'data:text/html,hello', 'http://artist.example.test', 'https://a:password@artist.example.test', 'https://127.0.0.1', 'https://salon.local', 'https://salon.localhost']) {
      expect(publicGiftPresentation({ logo_url: url, social_links: { website: url } })).toEqual({ logo_url: null, support_url: null, support_label: null });
    }
    expect(publicGiftPresentation(null)).toEqual({ logo_url: null, support_url: null, support_label: null });
  });
  it('compares email destinations without revealing full addresses', () => {
    expect(giftDeliveryMode({ purchaser_email: ' Buyer@Example.test ', recipient_email: 'buyer@example.test' })).toBe('self');
    expect(giftDeliveryMode({ purchaser_email: 'buyer@example.test', recipient_email: 'recipient@example.test' })).toBe('recipient');
    expect(maskedGiftEmail('recipient@example.test')).toBe('r***@example.test');
    expect(maskedGiftEmail(null)).toBeNull();
  });
});

describe('gift email journeys', () => {
  const order = { booking_slug: 'fictional-salon', business_name: 'Fictional Salon', amount_cents: 5000,
    purchaser_name: 'Fictional Buyer', purchaser_email: 'buyer@example.test', recipient_name: 'Fictional Recipient', recipient_email: 'recipient@example.test', message: 'Enjoy <your> day' };
  const voucher = { gift_token: '00000000-0000-4000-8000-000000000001', code: 'GIFT-EXAMPLE', amount_cents: 5000, remaining_cents: 3000, expires_at: '2027-06-01T12:00:00Z' };
  it('shows the amount paid in the buyer receipt and spendable credit in the gift', () => {
    const buyer = voucherDeliveryEmail(order, voucher, 'buyer', 'https://florrie.example.test');
    const gift = voucherDeliveryEmail(order, voucher, 'recipient', 'https://florrie.example.test');
    expect(buyer.text).toContain('Amount paid: £50.00');
    expect(buyer.text).toContain('Current credit: £30.00');
    expect(buyer.text).toContain('r***@example.test');
    expect(buyer.text).not.toContain('recipient@example.test');
    expect(gift.text).toContain('Credit to spend: £30.00');
    expect(gift.html).not.toContain('£50.00');
    expect(gift.html).toContain('Enjoy &lt;your&gt; day');
    expect(gift.text).not.toContain(order.purchaser_email);
  });
  it('explains self-delivery without claiming someone else received the gift', () => {
    const email = voucherDeliveryEmail({ ...order, recipient_email: order.purchaser_email }, voucher, 'buyer', 'https://florrie.example.test');
    expect(email.text).toContain('To you, ready to print or share.');
    expect(email.text).not.toContain('Gift email sent');
  });
});
