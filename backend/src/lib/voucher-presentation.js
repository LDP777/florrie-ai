// Reuse only fields the artist has chosen for their public business profile.
// Account email, phone, provider credentials and internal IDs never leave here.
function publicHttps(value, addScheme = false) {
  if (typeof value !== 'string' || value.length > 2048 || !value.trim()) return null;
  try {
    const source = value.trim();
    const url = new URL(addScheme && !source.includes('://') ? 'https://' + source : source);
    if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')
      || /^[\d.]+$/.test(url.hostname) || url.hostname.endsWith('.localhost') || url.hostname.endsWith('.local')) return null;
    return url.href;
  } catch { return null; }
}

export function publicGiftPresentation(owner) {
  const socials = owner?.social_links || {};
  let handle = typeof socials.instagram === 'string' ? socials.instagram.trim().replace(/^@/, '') : '';
  if (handle.includes('/')) {
    try {
      const url = new URL(handle.includes('://') ? handle : 'https://' + handle);
      handle = ['instagram.com', 'www.instagram.com'].includes(url.hostname) && !url.username && !url.password
        ? url.pathname.replace(/^\/|\/$/g, '') : '';
    } catch { handle = ''; }
  }
  const instagram = /^[a-z0-9._]{1,30}$/i.test(handle) && /[a-z0-9_]/i.test(handle) ? 'https://www.instagram.com/' + handle + '/' : null;
  const website = publicHttps(socials.website, true);
  return { logo_url: publicHttps(owner?.logo_url), support_url: instagram || website,
    support_label: instagram ? 'Contact on Instagram' : website ? 'Visit the business website' : null };
}

export function maskedGiftEmail(value) {
  if (typeof value !== 'string' || !value.includes('@')) return null;
  const [name, domain] = value.split('@');
  return name && domain ? name.slice(0, 1) + '***@' + domain : null;
}

export function giftDeliveryMode(order) {
  return order.purchaser_email && order.recipient_email
    && order.purchaser_email.trim().toLowerCase() === order.recipient_email.trim().toLowerCase() ? 'self' : 'recipient';
}
