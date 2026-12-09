import { InputError } from './state.mjs';

export const DAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];

export function upcomingWindows({ weekly, overrides }, now) {
  const limit = 8;
  const slots = [];
  const add = (date, windows) => {
    for (const [start, end] of windows) {
      if (date !== now.date || end > now.time) slots.push({ date, start, end });
    }
  };
  if (DAYS.some((day) => weekly[day].length)) {
    const date = new Date(now.date + 'T00:00:00Z');
    // Each override can only suppress one date, so this terminates once the weekly pattern resumes.
    for (; slots.length < limit; date.setUTCDate(date.getUTCDate() + 1)) {
      const weekday = DAYS[(date.getUTCDay() + 6) % 7];
      const key = date.toISOString().slice(0, 10);
      if (!Object.hasOwn(overrides, key)) add(key, weekly[weekday]);
    }
  }
  for (const [date, windows] of Object.entries(overrides)) {
    if (date >= now.date) add(date, windows);
  }
  return slots.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start)).slice(0, limit);
}

// Dates are 'YYYY-MM-DD' handled in UTC so DST and local time never shift a day.
export function addDays(date, n) {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const weekdayOf = (date) => DAYS[(new Date(date + 'T00:00:00Z').getUTCDay() + 6) % 7];
export const weekStart = (date) => addDays(date, -DAYS.indexOf(weekdayOf(date)));
export const weekDates = (date) => Array.from({ length: 7 }, (_, i) => addDays(weekStart(date), i));

export const isDateSpecific = (profile, date) => Object.hasOwn(profile.overrides, date);

export function windowsOn(profile, date) {
  const repeat = isDateSpecific(profile, date) ? 'date' : 'weekly';
  const slots = repeat === 'date' ? profile.overrides[date] : profile.weekly[weekdayOf(date)];
  return slots.map(([start, end]) => ({ start, end, repeat })).sort((a, b) => a.start.localeCompare(b.start));
}

export function upcomingDays(profile, now, count = 6) {
  return Array.from({ length: count }, (_, i) => {
    const date = addDays(now.date, i);
    return {
      date,
      dateSpecific: isDateSpecific(profile, date),
      windows: windowsOn(profile, date).map((w) => ({ ...w, past: date === now.date && w.start <= now.time })),
    };
  });
}

const QUARTER = /^([01]\d|2[0-3]):(00|15|30|45)$/;
const copy = (profile) => ({
  weekly: Object.fromEntries(DAYS.map((d) => [d, (profile.weekly[d] ?? []).map((w) => [...w])])),
  overrides: Object.fromEntries(Object.entries(profile.overrides).map(([d, ws]) => [d, ws.map((w) => [...w])])),
});
const same = (w, o) => w[0] === o.start && w[1] === o.end;
const without = (list, o) => (o ? list.filter((w) => !same(w, o)) : list);

function checked(list, where = 'on that day') {
  if (list.length > 3) throw new InputError('Use up to three study windows per day.');
  const sorted = [...list].sort((a, b) => a[0].localeCompare(b[0]));
  if (sorted.some((w, i) => i && w[0] < sorted[i - 1][1])) throw new InputError(`This window overlaps another one ${where}.`);
  return sorted;
}

export function saveWindow(profile, { date, start, end, repeat, original }) {
  if (!QUARTER.test(start ?? '') || !QUARTER.test(end ?? '')) throw new InputError('Use 15-minute steps.');
  if (start >= end) throw new InputError('A study window must end after it starts.');
  if (repeat !== 'weekly' && repeat !== 'date') throw new InputError('Choose every week or one date.');
  const out = copy(profile);
  const day = weekdayOf(date);
  const add = (list, where) => checked([...without(list, original), [start, end]], where);
  if (repeat === 'weekly') {
    // On a date-only day the weekly windows are hidden, so name them in the error.
    out.weekly[day] = add(out.weekly[day], isDateSpecific(out, date) ? 'in your weekly hours' : undefined);
    if (isDateSpecific(out, date)) out.overrides[date] = add(out.overrides[date]);
  } else {
    // Editing one occurrence of a weekly block copies the weekday first; the weekly block stays.
    out.overrides[date] = add(isDateSpecific(out, date) ? out.overrides[date] : out.weekly[day]);
  }
  return out;
}

export function deleteWindow(profile, { date, start, end, scope }) {
  const out = copy(profile);
  const day = weekdayOf(date);
  const target = { start, end };
  const has = (list) => list.some((w) => same(w, target));
  if (scope === 'date') {
    const base = isDateSpecific(out, date) ? out.overrides[date] : out.weekly[day];
    if (!has(base)) throw new InputError('That study window no longer exists.');
    out.overrides[date] = without(base, target); // [] means no study on this date
  } else if (scope === 'weekly') {
    const inOverride = isDateSpecific(out, date) && has(out.overrides[date]);
    if (!has(out.weekly[day]) && !inOverride) throw new InputError('That study window no longer exists.');
    out.weekly[day] = without(out.weekly[day], target);
    if (isDateSpecific(out, date)) out.overrides[date] = without(out.overrides[date], target);
  } else {
    throw new InputError('Choose every week or one date.');
  }
  return out;
}

export function resetDate(profile, date) {
  const out = copy(profile);
  delete out.overrides[date];
  return out;
}
