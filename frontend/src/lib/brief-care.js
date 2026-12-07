// The brief is a pointer. Only a fresh, server-checked visit may offer a send.
export const visitTime = (when) =>
  when
    ? new Date(when.slice(0, 10) + 'T12:00Z').toLocaleDateString('en-GB', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        timeZone: 'UTC',
      }) +
      ' · ' +
      when.slice(11, 16)
    : '';

export function appointmentPath(row) {
  return row.when
    ? '/calendar/week?date=' + row.when.slice(0, 10) + '&view=day&appt=' + encodeURIComponent(row.id)
    : '/calendar/week';
}

export function recordPath(row, form) {
  const params = new URLSearchParams({ tab: 'records', clientId: row.client });
  if (form?.responseId) params.set('response', form.responseId);
  return '/compliance?' + params;
}

export function taskFor(item) {
  const { kind, patch, confirmation, followUp, reviewForm } = item;
  const who = item.name ? item.name + '’s' : 'the client’s';
  const task = (title, icon, waiting = false) => ({ title, icon, waiting });
  if (kind === 'link') return task('Match an Instagram profile', 'message');
  if (patch === 'review' || kind === 'review') return task('Review ' + who + ' test result', 'shield');
  if (reviewForm) return task('Read ' + who + ' answers', 'file');
  if (kind === 'timing_review' || patch === 'timing_review')
    return task('Check ' + who + ' test timing', 'clock');
  if (kind === 'confirmation') return task('Check ' + who + ' confirmation', 'calendar');
  if (followUp === 'check') return task('Check ' + who + ' last reminder', 'message');
  if (kind === 'check_record' || ['needed', 'check_record'].includes(patch)) {
    if (followUp === 'accepted' && item.canArrange && !confirmation && !item.within72)
      return task('Waiting for a reply about ' + who + ' test', 'clock', true);
    return task('Check ' + who + ' patch test', 'shield');
  }
  if (confirmation) return task('Check ' + who + ' confirmation', 'calendar');
  if (patch === 'booked') return task(who + ' patch test is booked', 'calendar', true);
  if (patch === 'waiting') return task(who + ' test is in its waiting period', 'clock', true);
  if (!['ready', 'not_required', 'test_visit'].includes(patch))
    return task('Check ' + who + ' appointment', 'calendar');
  return task('Waiting for ' + who + (item.forms > 1 ? ' forms' : ' form'), 'file', true);
}

export function sortTasks(items) {
  // Preserve the diary's order within each group. A form still with a client
  // must never bury a reaction, an unreviewed answer or a timing problem.
  const rank = (i) => {
    if (taskFor(i).waiting) return 4;
    const review = i.reviewForm || ['review', 'timing_review'].includes(i.kind);
    return (i.within72 ? 0 : 2) + (review ? 0 : 1);
  };
  return [...items].sort((a, b) => rank(a) - rank(b));
}

export const needsTestRecord = (row) =>
  ['needed', 'check_record'].includes(row.patch) &&
  !!row.tests?.length &&
  !row.reviewTest &&
  !row.forms?.some((f) => f.review);
