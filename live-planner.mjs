import { withinLimits } from './planner.mjs';

const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const quarter = 15;
const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const ceilQuarter = value => Math.ceil(value / quarter) * quarter;
const floorQuarter = value => Math.floor(value / quarter) * quarter;
const hhmm = value => [Math.floor(value / 60), value % 60]
  .map(part => String(part).padStart(2, '0')).join(':');
const zurich = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
let lastRelease;

export function zurichClock(instant) {
  const [date, time] = zurich.format(instant).split(' ');
  return { date, time, instant };
}

export function zurichRelease(date, time) {
  if (lastRelease?.date === date && lastRelease.time === time) return lastRelease.instant;
  let wallMinute = Date.parse(date + 'T' + time + ':00Z');
  // Use the later occurrence in autumn; use the first real wall minute after a spring gap.
  for (let minute = 0; minute <= 60; minute++, wallMinute += 60_000) {
    const wallTime = new Date(wallMinute).toISOString().slice(0, 16).replace('T', ' ');
    for (const hours of [1, 2]) {
      const instant = wallMinute - hours * 3_600_000;
      if (zurich.format(instant) !== wallTime) continue;
      lastRelease = { date, time, instant };
      return instant;
    }
  }
  return Infinity;
}

export const releaseReached = (now, time) => Boolean(time) && (now.instant === undefined
  ? now.time >= time : now.instant >= zurichRelease(now.date, time));
export const verifiedReleaseTime = settings => settings.releaseVerified === true ? settings.releaseTime : null;
export const automationAllowed = settings => Boolean(verifiedReleaseTime(settings)) && settings.libraryAutomationAllowed === true;
const horizon = (now, releaseTime) => releaseReached(now, releaseTime) ? 6 : 5;

function offsetDate(date, offset) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

export const inBookingHorizon = (date, now, releaseTime) =>
  date >= now.date && date <= offsetDate(now.date, horizon(now, releaseTime));

export function effectiveWindows(profile, date) {
  return profile.overrides[date] ?? profile.weekly[weekdays[new Date(date + 'T00:00:00Z').getUTCDay()]] ?? [];
}

export function containingWindow(profile, { date, start, end }) {
  const bounds = effectiveWindows(profile, date).find(([from, to]) => from <= start && end <= to);
  return bounds ? { date, start: bounds[0], end: bounds[1] } : null;
}

export function windowHasBooking(window, bookings) {
  return bookings.some(booking => booking.date === window.date && booking.start < window.end && window.start < booking.end);
}

export function freeTimeRanges(window, bookings) {
  const free = [];
  let start = window.start;
  for (const booking of bookings.filter(item => item.date === window.date).sort((a, b) => a.start.localeCompare(b.start))) {
    if (booking.start >= window.end) break;
    if (booking.end <= start) continue;
    if (booking.start > start) free.push([start, booking.start]);
    start = booking.end;
  }
  if (start < window.end) free.push([start, window.end]);
  return free;
}

export function validLiveSlot(profile, now, bookings, releaseTime, slot) {
  const { date, start, end } = slot;
  return inBookingHorizon(date, now, releaseTime)
    && (date !== now.date || start > now.time)
    && minutes(start) % quarter === 0 && minutes(end) % quarter === 0
    && minutes(end) - minutes(start) >= profile.minMinutes
    && Boolean(containingWindow(profile, slot)) && withinLimits(slot, bookings);
}

export function liveWindows(profile, now, bookings, releaseTime, targetDate = null, targetWindow = null) {
  const checks = [];
  for (let offset = horizon(now, releaseTime); offset >= 0; offset--) {
    const date = offsetDate(now.date, offset);
    if (targetDate && date !== targetDate) continue;
    const existing = bookings.filter(booking => booking.date === date);
    if (existing.length >= 3) continue;
    const minimum = ceilQuarter(profile.minMinutes);
    const windows = effectiveWindows(profile, date);
    for (const [from, to] of windows) {
      if (targetWindow && (from !== targetWindow.start || to !== targetWindow.end)) continue;
      const intervals = [];
      for (const [freeStart, freeEnd] of freeTimeRanges({ date, start: from, end: to }, existing)) {
        const first = ceilQuarter(Math.max(minutes(freeStart), offset === 0 ? minutes(now.time) + 1 : 0));
        const last = floorQuarter(minutes(freeEnd));
        for (let duration = Math.min(last - first, 480); duration >= minimum; duration -= quarter) {
          for (let start = first; start + duration <= last; start += quarter) {
            const slot = { date, start: hhmm(start), end: hhmm(start + duration) };
            if (withinLimits(slot, existing)) intervals.push({ slot, duration });
          }
        }
      }
      intervals.sort((a, b) => b.duration - a.duration || a.slot.start.localeCompare(b.slot.start));
      checks.push(...intervals.map(({ slot }) => slot));
    }
  }
  return checks;
}
