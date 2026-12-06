const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const prettyDate = day => date.format(new Date(day + 'T12:00:00Z'));
export const count = n => n.toLocaleString('en-GB');
export const pounds = p => '£' + (p / 100).toLocaleString('en-GB', { minimumFractionDigits: p % 100 ? 2 : 0 });
export const isIncome = m => ['income','bestWeek'].includes(m.kind);
export const isArchive = m => ['busy','profiles'].includes(m.kind);
export const goals = {
  clients: { label: 'Clients seen', icon: 'users', first: 'First client', unit: 'new client' },
  returning: { label: 'Returning clients', icon: 'heart', first: 'First returning client', unit: 'returning client' },
  visits: { label: 'Completed appointments', icon: 'calendar', first: 'First appointment', unit: 'appointment' },
};

export function nextLabel(goal) {
  const n = goal.target;
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th');
  return (n === 1 ? 'first' : count(n) + suffix) + ' ' + { visits: 'appointment', clients: 'client', returning: 'returning client' }[goal.kind];
}

export function spotlight(data) {
  const goal = ['returning','visits','clients'].map(k => data.goals.find(g => g.kind === k && g.value > 0)).find(Boolean);
  if (goal) return { ...goal, date: data.today, current: true, id: 'current-' + goal.kind };
  return data.history.find(m => m.kind === 'full') || null;
}

export function describe(m) {
  const when = m.start ? 'Week of ' + prettyDate(m.start) : prettyDate(m.date);
  const n = count(m.value || 0);
  const single = m.value === 1;
  switch (m.kind) {
    case 'returning': return { icon: 'heart', big: n, label: single ? 'client has come back' : 'clients have come back', title: single ? 'First returning client' : n + ' returning clients', thanks: 'Thank you for coming back.' , when };
    case 'clients': return { icon: 'users', big: n, label: single ? 'client seen' : 'different clients seen', title: single ? 'First client' : n + ' clients seen', thanks: 'Thank you for trusting me.', when };
    case 'visits': return { icon: 'calendar', big: n, label: single ? 'appointment completed' : 'appointments completed', title: single ? 'First completed appointment' : n + ' appointments completed', thanks: 'Thank you for booking with me.', when };
    case 'busiest': return { icon: 'calendar', big: n, label: single ? 'appointment in a day' : 'appointments in a day', title: 'Most appointments in a day', thanks: 'My busiest day on record.', when };
    case 'income': return { icon: 'pound', big: pounds(m.value), label: 'in weekly income', title: 'First ' + pounds(m.value) + ' week', thanks: 'A first for my business.', when };
    case 'bestWeek': return { icon: 'pound', big: pounds(m.value), label: 'in one week', title: 'Highest weekly income', thanks: 'My best week on record.', when };
    case 'full': return { icon: 'star', big: 'Fully booked', label: 'for the day', title: 'Fully booked day', thanks: 'Thank you for filling my diary.', when };
    case 'profiles': return { icon: 'book', title: n + ' saved profiles', when: 'Recorded ' + when };
    default: return { icon: 'calendar', title: 'Busy diary', when };
  }
}

export function sharedWords(m, showAmount, business) {
  const d = describe(m);
  const discreet = isIncome(m) && !showAmount;
  const big = discreet ? (m.kind === 'bestWeek' ? 'My best week' : 'A first') : d.big;
  const label = discreet ? (m.kind === 'bestWeek' ? 'for recorded income' : 'for my weekly income') : d.label;
  const thanks = discreet ? 'Thank you for supporting my business.' : d.thanks;
  return { big, label, thanks, when: d.when, business, caption: [big + ' ' + label + '.', thanks, d.when, business].filter(Boolean).join('\n') };
}
