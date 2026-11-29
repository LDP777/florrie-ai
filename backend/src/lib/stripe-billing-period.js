// Stripe moved billing periods from subscriptions to items in 2025-03-31.
// Florrie plans renew together. A mixed-interval subscription has no single
// period end, so do not invent one from whichever item happens to come first.
export function subscriptionPeriodEnd(subscription) {
  const valid = value => Number.isSafeInteger(value) && value > 0 && value <= 8640000000000;
  if (valid(subscription?.current_period_end)) return subscription.current_period_end;
  const items = subscription?.items?.data;
  if (!Array.isArray(items) || !items.length || subscription.items.has_more) return null;
  if (items.some(item => !valid(item?.current_period_end))) return null;
  const ends = new Set(items.map(item => item.current_period_end));
  return ends.size === 1 ? items[0].current_period_end : null;
}
