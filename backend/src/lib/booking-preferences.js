import { dayPreferenceFrom, otherMonthForDay, timeCandidates } from './booking-rules.js';

const day = date => date.toISOString().slice(0, 10);
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const HOURS = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve'];
const HOUR = `(?:\\d{1,2}|${HOURS.join('|')})`;
const CLOCK = `(?:(?:half(?: past)?|quarter past|quarter to)\\s+${HOUR}|${HOUR}(?:[.:]\\d{2})?)(?:\\s*(?:am|pm))?`;
function clocksAfter(text, cue) {
  const match = new RegExp(`\\b(${cue})\\s+(${CLOCK}(?:\\s*(?:/|or)\\s*${CLOCK})*)(?!\\d)\\b`).exec(text);
  if (!match) return { times: [] };
  const remainder = text.slice(match.index + match[0].length);
  if (new RegExp(`^\\s+(?:${MONTHS.join('|')})\\b`).test(remainder)) return { times: [] };
  const clocks = match[2].replace(new RegExp(`\\b(${HOURS.join('|')})\\b`, 'g'), word => String(HOURS.indexOf(word) + 1));
  const times = timeCandidates(clocks);
  // "After 4/4:30" gives a flexible boundary. Keep the later time available.
  // An unqualified "after 4:30" excludes 4:30 itself.
  return { times, strict: times.length === 1 && ['after', 'before'].includes(match[1]) };
}

function dayGroup(text, dates, previous) {
  if (/\b(?:any day|any date|whenever|weekdays? (?:and|or) weekends?|weekends? (?:and|or) weekdays?)\b/.test(text)) return null;
  const excluded = /\b(?:no|not|except|excluding|can't do|cannot do) (?:on )?(?:a |the )?(weekday|weekend)s?\b/.exec(text);
  if (excluded) return excluded[1] === 'weekday' ? 'weekend' : 'weekday';
  const group = /(?:^|\b(?:on|for|any|this|next|only|do|prefer) )(?:a |the )?(weekday|weekend)s?\b|\b(weekday|weekend)s? (?:only|appointments?|slots?)\b/.exec(text);
  if (group) return group[1] || group[2];
  return dates ? null : previous;
}

function clearHours(prefs) {
  for (const key of ['afterTime', 'beforeTime', 'strictAfter', 'strictBefore', 'times']) delete prefs[key];
}

/** Carry only explicit diary constraints between booking questions. */
export function bookingPreferencesFrom(message, fromWall, previous = {}) {
  const text = String(message || '').toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  const prefs = { ...previous };
  if (!fromWall || !Number.isFinite(fromWall.getTime())) return prefs;
  // "Not this weekend" excludes a range. Reuse the existing uncertain-date
  // path so we ask for a date instead of offering the very weekend ruled out.
  const excludesWeekend = /\b(?:not|except|excluding|can't(?: do| make)?|cannot(?: do| make)?|unavailable) (?:on )?(?:this|next) weekend\b/.test(text);
  let dates = excludesWeekend ? [] : dayPreferenceFrom(text, fromWall, undefined, previous.dates || []);
  // "Anything in January?" followed by "the 27th" already supplies a month.
  // Resolve inside that month even if an earlier 27th is closer to today.
  if (dates?.length === 1 && previous.fromDate && previous.toDate
      && previous.fromDate.slice(0, 7) === previous.toDate.slice(0, 7)
      && /^\s*(?:(?:on|for)\s+)?(?:the\s+)?\d{1,2}(?:st|nd|rd|th)(?:\s+(?:please|x+))*[?!.]*$/.test(text)) {
    const candidate = previous.fromDate.slice(0, 7) + dates[0].slice(7);
    dates = candidate >= previous.fromDate && candidate <= previous.toDate ? [candidate] : [];
  }
  const group = dayGroup(text, dates, previous.dayGroup);
  if (group) {
    if (!dates && prefs.dates?.some(date => slotDayGroup(date) !== group)) delete prefs.dates;
    prefs.dayGroup = group;
  } else delete prefs.dayGroup;
  if (dates) {
    prefs.dates = dates;
    delete prefs.otherMonth;
    const other = dates.length === 1 && otherMonthForDay(text, dates[0]);
    if (other && !previous.dates && !previous.fromDate && !previous.toDate) prefs.otherMonth = other;
    delete prefs.fromDate; delete prefs.toDate;
  } else {
    let range;
    if (/\b(?:this|next) month\b/.test(text)) {
      const month = fromWall.getUTCMonth() + (/\bnext month\b/.test(text) ? 1 : 0);
      range = [new Date(Date.UTC(fromWall.getUTCFullYear(), month, 1)), new Date(Date.UTC(fromWall.getUTCFullYear(), month + 1, 0))];
    } else if (/\b(?:this|next) week(?:end)?\b/.test(text)) {
      const start = new Date(fromWall); start.setUTCHours(0, 0, 0, 0);
      const mondayOffset = (start.getUTCDay() + 6) % 7;
      start.setUTCDate(start.getUTCDate() - mondayOffset + (/\bnext week(?:end)?\b/.test(text) ? 7 : 0));
      const end = new Date(start); end.setUTCDate(end.getUTCDate() + 6);
      range = [start, end];
    } else {
      const match = new RegExp(`\\b(?:in|during|for)\\s+(${MONTHS.join('|')})(?:\\s+(20\\d{2}))?\\b`).exec(text);
      if (match) {
        const month = MONTHS.indexOf(match[1]);
        const year = match[2] ? Number(match[2]) : fromWall.getUTCFullYear() + (month < fromWall.getUTCMonth() ? 1 : 0);
        range = [new Date(Date.UTC(year, month, 1)), new Date(Date.UTC(year, month + 1, 0))];
      }
    }
    if (range) {
      prefs.fromDate = day(range[0]); prefs.toDate = day(range[1]); delete prefs.dates;
    } else if (/\b(?:any day|any date|whenever)\b/.test(text)) {
      delete prefs.dates; delete prefs.fromDate; delete prefs.toDate;
    }
  }

  if (!prefs.dates) delete prefs.otherMonth;
  const flexible = /\b(?:any time|anytime)\b/.test(text);
  if (flexible) clearHours(prefs);
  const lower = clocksAfter(text, 'after|from|no earlier than');
  const upper = clocksAfter(text, 'before|until|no later than');
  if (lower.times.length) {
    prefs.afterTime = [...lower.times].sort().at(-1);
    prefs.strictAfter = lower.strict;
    delete prefs.times;
  }
  if (upper.times.length) {
    prefs.beforeTime = [...upper.times].sort()[0];
    prefs.strictBefore = upper.strict;
    delete prefs.times;
  }
  if (!lower.times.length && !upper.times.length && !flexible) {
    const atTimes = clocksAfter(text, 'at').times;
    const explicitClocks = text.match(/\b\d{1,2}(?:[.:]\d{2})?\s*(?:am|pm)\b/g) || [];
    const times = atTimes.length ? atTimes : [...new Set(explicitClocks.flatMap(clock => timeCandidates(clock)))];
    if (times.length) {
      clearHours(prefs);
      prefs.times = times;
    }
  }
  return prefs;
}

export function bookingPreferencesFromState(state) {
  return (Array.isArray(state?.offered) ? state.offered : []).find(item => item?.booking_preferences)?.booking_preferences || {};
}

/** Metadata stays on the first menu/slot item, so ordinal choices do not move. */
export function withBookingPreferences(offered, preferences) {
  return offered.map((item, index) => index === 0 && Object.keys(preferences || {}).length
    ? { ...item, booking_preferences: preferences } : item);
}

function slotDayGroup(date) {
  const dow = new Date(date + 'T00:00:00Z').getUTCDay();
  if (!Number.isFinite(dow)) return null;
  return dow === 0 || dow === 6 ? 'weekend' : 'weekday';
}

export function slotsWithinBookingPreferences(slots, preferences = {}) {
  const inWindow = (slots || []).filter(slot => (!preferences.dates || preferences.dates.includes(slot.date))
    && (!preferences.fromDate || slot.date >= preferences.fromDate)
    && (!preferences.toDate || slot.date <= preferences.toDate)
    && (!preferences.dayGroup || slotDayGroup(slot.date) === preferences.dayGroup)
    && (!preferences.afterTime || (preferences.strictAfter ? slot.time > preferences.afterTime : slot.time >= preferences.afterTime))
    && (!preferences.beforeTime || (preferences.strictBefore ? slot.time < preferences.beforeTime : slot.time <= preferences.beforeTime)));
  // An exact requested time is a preference: if it is gone, offer alternatives
  // on the requested date for the client to choose. Explicit bounds stay firm.
  const exact = preferences.times ? inWindow.filter(slot => preferences.times.includes(slot.time)) : [];
  return exact.length ? exact : inWindow;
}
