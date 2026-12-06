export function bookingCheck(status, page, owner, slug) {
  if (
    !Array.isArray(status?.readiness?.items) ||
    !status.readiness.items.length ||
    status.business?.slug !== slug ||
    page?.salon?.id !== owner ||
    !Array.isArray(page.treatments)
  )
    throw Error('Check again');
  const items = status.readiness.items;
  if (
    !['name', 'treatments', 'hours', 'policy', 'link', 'care', 'stripe'].every((key) =>
      items.some((i) => i.key === key),
    ) ||
    typeof status.services?.deposits !== 'boolean'
  )
    throw Error('Incomplete check');
  const count = page.treatments.filter(
    (t) => Number(t.price_cents) > 0 && Number(t.duration_minutes) > 0,
  ).length;
  const missing = items.filter((i) => !i.optional && i.state !== 'ready');
  if (!count && !missing.some((i) => i.key === 'treatments'))
    missing.unshift({ key: 'treatments', label: 'Add a priced treatment', path: '/treatments' });
  return {
    count,
    missing,
    policy: items.find((i) => i.key === 'policy')?.detail,
    payments:
      status.services?.deposits === true
        ? 'Deposits selected'
        : status.services?.deposits === false
          ? 'No deposit selected'
          : 'Check your deposit settings',
  };
}

export async function guestPage(api, slug) {
  const r = await fetch(api + '/api/booking/' + encodeURIComponent(slug) + '/page', {
    cache: 'no-store',
    credentials: 'omit',
    signal: AbortSignal.timeout(12000),
  });
  if (!r.ok) throw Error('Could not read the public page');
  return r.json();
}
