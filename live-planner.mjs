import { withinLimits } from './planner.mjs';

const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const quarter = 15;
const minutes = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
const ceilQuarter = value => Math.ceil(value / quarter) * quarter;
const floorQuarter = value => Math.floor(value / quarter) * quarter;
const hhmm = value => [Math.floor(value / 60), value % 60]
  .map(part => String(part).padStart(2, '0')).join(':');

function alternatives(start, end, minimum) {
  const lengths = [...new Set([end - start, Math.max(minimum, floorQuarter((end - start) / 2)), minimum])];
  const ranges = [];
  for (const duration of lengths) {
    if (duration > end - start) continue;
    for (const offset of new Set([start, end - duration, floorQuarter((start + end - duration) / 2)])) {
      ranges.push([hhmm(offset), hhmm(offset + duration)]);
    }
  }
  return ranges;
}

export function liveWindows(profile, now, bookings, releaseTime) {
  const latest = now.time >= releaseTime ? 6 : 5;
  const checks = [];
  for (let offset = latest; offset >= 0; offset--) {
    const day = new Date(now.date + 'T00:00:00Z');
    day.setUTCDate(day.getUTCDate() + offset);
    const date = day.toISOString().slice(0, 10);
    const existing = bookings.filter(booking => booking.date === date);
    const remaining = 480 - existing.reduce((total, booking) =>
      total + minutes(booking.end) - minutes(booking.start), 0);
    const minimum = ceilQuarter(profile.minMinutes);
    if (existing.length >= 3 || remaining < minimum) continue;
    const windows = profile.overrides[date] ?? profile.weekly[weekdays[day.getUTCDay()]] ?? [];
    const fullSlots = [];
    const shorterSlots = [];
    for (const [from, to] of windows) {
      const first = minutes(from);
      const last = minutes(to);
      if (existing.some(booking => Math.min(last, minutes(booking.end))
        - Math.max(first, minutes(booking.start)) >= minimum)) continue;
      const start = ceilQuarter(Math.max(first, offset === 0 ? minutes(now.time) + 1 : first));
      const end = floorQuarter(last);
      for (const [startTime, endTime] of alternatives(start, end, minimum)) {
        const slot = { date, start: startTime, end: endTime };
        if (!withinLimits(slot, existing)) continue;
        const fullLength = minutes(startTime) === start && minutes(endTime) === end;
        (fullLength ? fullSlots : shorterSlots).push(slot);
      }
    }
    checks.push(...fullSlots, ...shorterSlots);
  }
  return checks;
}
