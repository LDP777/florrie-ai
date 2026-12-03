import { giftDeliveryMode, maskedGiftEmail } from './voucher-presentation.js';
const escape = value => String(value || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const money = cents => '£' + ((cents || 0) / 100).toFixed(2);
export function giftVoucherUrl(slug, voucher, appUrl) {
  if (!voucher.gift_token) return null;
  const url = new URL('/gift-vouchers/' + encodeURIComponent(slug), appUrl);
  url.pathname += '/gift'; url.hash = 'gift=' + voucher.gift_token;
  return url.href;
}
export function voucherDeliveryEmail(order, voucher, kind, appUrl, presentation = null) {
  const buyer = kind === 'buyer', self = giftDeliveryMode(order) === 'self';
  const balance = money(voucher.remaining_cents), original = money(order.amount_cents || voucher.amount_cents || voucher.remaining_cents);
  const expiry = voucher.expires_at ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'Europe/London' }).format(new Date(voucher.expires_at)) : null;
  const bookingUrl = new URL('/book/' + encodeURIComponent(order.booking_slug), appUrl).href;
  const giftUrl = giftVoucherUrl(order.booking_slug, voucher, appUrl);
  const subject = buyer ? 'Your ' + order.business_name + ' gift voucher receipt' : 'A gift voucher for ' + order.recipient_name;
  const title = buyer ? 'Your gift is ready.' : order.recipient_name + ', this is for you.';
  const intro = buyer ? 'Thank you, ' + order.purchaser_name + '. Your gift for ' + order.recipient_name + ' is ready.'
    : order.purchaser_name + ' has sent you a gift at ' + order.business_name + '.';
  const destination = self ? 'To you, ready to print or share.' : 'To ' + order.recipient_name + ' at ' + maskedGiftEmail(order.recipient_email) + '.';
  const support = presentation?.support_url ? '\nHelp: ' + presentation.support_url : '';
  const instruction = 'Keep the gift link and code safe. Anyone with them can use the remaining credit.';
  const text = buyer ? [
    intro, 'Amount paid: ' + original + '.', order.refunded_cents ? 'Amount refunded: ' + money(order.refunded_cents) + '.' : '',
    'Gift delivery: ' + destination, expiry ? 'Valid until ' + expiry + '.' : '',
    voucher.treatment_name ? 'Credit for: ' + voucher.treatment_name + '.' : '',
    giftUrl ? 'View, print or share the gift: ' + giftUrl : 'Gift code: ' + voucher.code,
    'Current credit: ' + balance + '.', instruction, 'Book: ' + bookingUrl,
    'Contact ' + order.business_name + ' about this gift or a refund.' + support,
  ].filter(Boolean).join('\n\n') : [
    intro, 'Credit to spend: ' + balance + '.', voucher.treatment_name ? 'Towards ' + voucher.treatment_name + '.' : '',
    order.message || '', 'From ' + order.purchaser_name, expiry ? 'Valid until ' + expiry + '.' : '',
    giftUrl ? 'Open your gift card: ' + giftUrl : '', 'Gift code: ' + voucher.code,
    'Book: ' + bookingUrl, 'Use online or show the code at your appointment.', instruction,
    'Contact ' + order.business_name + ' if you need help.' + support,
  ].filter(Boolean).join('\n\n');
  const row = (label, value) => '<tr><td style="padding:13px 0;border-bottom:1px solid #e4d7d1;font-size:13px;color:#70615d;vertical-align:top">' + escape(label) + '</td><td style="padding:13px 0 13px 15px;border-bottom:1px solid #e4d7d1;font-size:14px;text-align:right;overflow-wrap:anywhere">' + escape(value) + '</td></tr>';
  const detail = buyer
    ? '<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="margin:24px 0;text-align:left">' +
      row('Gift for', order.recipient_name) + row('Amount paid', original) +
      (order.refunded_cents ? row('Refunded', money(order.refunded_cents)) : '') +
      row('Gift delivery', destination) + (voucher.treatment_name ? row('Credit for', voucher.treatment_name) : '') +
      (expiry ? row('Valid until', expiry) : '') + '</table>'
    : '<div style="background:#f6e8e7;border:1px solid #dfc3c7;padding:30px 24px;margin:25px 0;text-align:center">' +
      '<p style="font-size:11px;letter-spacing:1px;color:#724451;margin:0 0 18px">YOUR ' + escape(String(order.business_name || 'Your artist').toUpperCase()) + ' GIFT</p>' +
      '<p style="font-size:11px;color:#724451;margin:0 0 5px">TO SPEND</p><p style="font-family:Arial,sans-serif;font-size:48px;font-weight:bold;letter-spacing:-2px;margin:0 0 15px">' + escape(balance) + '</p>' +
      (voucher.treatment_name ? '<p style="font-size:14px">Towards ' + escape(voucher.treatment_name) + '</p>' : '') +
      (order.message ? '<p style="font-family:Georgia,serif;font-size:22px;line-height:1.5;white-space:pre-wrap;overflow-wrap:anywhere;margin:24px 0">' + escape(order.message) + '</p>' : '') +
      '<p style="font-size:13px">From ' + escape(order.purchaser_name) + '</p>' +
      (expiry ? '<p style="border-top:1px solid #dfc3c7;padding-top:18px;font-size:12px;color:#724451">Valid until ' + escape(expiry) + '</p>' : '') + '</div>';
  const supportHtml = presentation?.support_url
    ? '<a href="' + escape(presentation.support_url) + '" style="color:#873d59">' + escape(presentation.support_label || 'Contact the business') + '</a>'
    : 'Contact ' + escape(order.business_name) + ' using the details they shared with you.';
  const html = '<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width,initial-scale=1"></head><body style="margin:0;background:#fbf7f2;color:#302626;font-family:Arial,sans-serif">' +
    '<table role="presentation" width="100%" cellspacing="0" cellpadding="0"><tr><td align="center" style="padding:32px 20px"><div style="max-width:480px;margin:0 auto">' +
    '<p style="font-family:Georgia,serif;color:#873d59;font-size:25px;margin:0 0 30px">' + escape(order.business_name) + '</p>' +
    '<h1 style="font-family:Georgia,serif;font-size:34px;font-weight:normal;line-height:1.15;margin:0 0 18px">' + escape(title) + '</h1>' +
    '<p style="font-size:14px;line-height:1.6;color:#70615d">' + escape(intro) + '</p>' + detail +
    '<p style="margin:26px 0"><a href="' + escape(giftUrl || bookingUrl) + '" style="display:inline-block;background:#873d59;color:#fff;padding:16px 24px;border-radius:10px;text-decoration:none;font-size:14px;font-weight:bold">' +
    (buyer ? 'View your gift' : giftUrl ? 'Open your gift card' : 'Book your treatment') + '</a></p>' +
    (!buyer ? '<p style="font-size:12px;color:#70615d">Use online or show this code at your appointment.</p><p style="font-size:14px;font-weight:bold;letter-spacing:1px;overflow-wrap:anywhere">' + escape(voucher.code) + '</p>' : '') +
    '<p style="font-size:12px;color:#70615d;line-height:1.6">' + escape(instruction) + '</p>' +
    '<p style="font-size:12px;color:#70615d;line-height:1.6;margin-top:25px">' + supportHtml + '</p><p style="font-size:11px;color:#70615d;margin-top:30px">Sent with Florrie</p>' +
    '</div></td></tr></table></body></html>';
  return { to: buyer ? order.purchaser_email : order.recipient_email, subject, text, html };
}
