// The gift code stays out of URLs, logs and cross-salon booking sessions.
const key = slug => `florrie-booking-gift:${slug}`;
export function saveBookingGift(slug, code) {
  try { sessionStorage.setItem(key(slug), JSON.stringify({ code, until: Date.now() + 60 * 60 * 1000 })); return true; }
  catch { return false; }
}
export function readBookingGift(slug) {
  try { const item = JSON.parse(sessionStorage.getItem(key(slug)) || 'null'); return item?.until > Date.now() && /^GIFT-[A-Z0-9-]{4,80}$/.test(item.code) ? item.code : ''; }
  catch { return ''; }
}
export function clearBookingGift(slug) { try { sessionStorage.removeItem(key(slug)); } catch { /* Optional storage. */ } }
