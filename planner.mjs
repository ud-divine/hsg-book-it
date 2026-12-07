const maxDailyMinutes = 480;
const maxDailyBookings = 3;
const weekdays = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const minutePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

const demoSeats = [
  { id: 'D-01', open: [['08:00', '12:00'], ['13:00', '18:00']] },
  { id: 'D-02', open: [['09:00', '15:00'], ['16:00', '22:00']] },
  { id: 'D-03', open: [['08:00', '11:00'], ['11:30', '22:00']] },
];

function minutes(time) {
  if (time === '24:00') return 24 * 60;
  if (!minutePattern.test(time)) return NaN;
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function clock(minute) {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
}

function dateOffset(date, offset) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

function dailyBookings(date, bookings) {
  return bookings.filter(booking => booking.date === date).map(booking => ({
    start: minutes(booking.start),
    end: minutes(booking.end),
  }));
}

function validInterval({ start, end }) {
  return Number.isFinite(start) && Number.isFinite(end) && start < end;
}

function overlap(a, b) {
  return Math.max(0, Math.min(a.end, b.end) - Math.max(a.start, b.start));
}

function remainingMinutes(intervals) {
  return maxDailyMinutes - intervals.reduce((used, interval) => used + interval.end - interval.start, 0);
}

export function withinLimits(candidate, existing) {
  const requested = { start: minutes(candidate.start), end: minutes(candidate.end) };
  const booked = dailyBookings(candidate.date, existing);
  return validInterval(requested)
    && booked.length < maxDailyBookings
    && booked.every(interval => validInterval(interval) && overlap(interval, requested) === 0)
    && requested.end - requested.start <= remainingMinutes(booked);
}

function freeRanges(range, booked) {
  const free = [];
  let start = range.start;
  for (const interval of booked) {
    if (interval.start >= range.end) break;
    if (interval.end <= start) continue;
    if (interval.start > start) free.push({ start, end: interval.start });
    start = interval.end;
  }
  if (start < range.end) free.push({ start, end: range.end });
  return free;
}

function chooseSlot(window, seats, preferredCount, booked, opening, closing, minimum, remaining) {
  const options = [];
  for (const [seatRank, seat] of seats.entries()) {
    for (const [start, end] of seat.open) {
      const range = {
        start: Math.max(minutes(start), opening, window.start),
        end: Math.min(minutes(end), closing, window.end),
      };
      if (!validInterval(range)) continue;

      for (const free of freeRanges(range, booked)) {
        const duration = Math.min(free.end - free.start, remaining);
        if (duration < minimum) continue;
        const slotEnd = free.start + duration;
        options.push({
          start: free.start,
          end: slotEnd,
          seat: seat.id,
          seatRank: Math.min(seatRank, preferredCount),
          duration,
          full: free.start === window.start && slotEnd === window.end,
        });
      }
    }
  }
  options.sort((a, b) => Number(b.full) - Number(a.full)
    || a.seatRank - b.seatRank
    || b.duration - a.duration
    || a.start - b.start);
  return options[0];
}

export function demoCandidates(profile, now, bookings, targetDate) {
  const dates = Array.from({ length: 7 }, (_, index) => dateOffset(now.date, index));
  const preferred = [...new Set(profile.seats)].map(id => demoSeats.find(seat => seat.id === id)).filter(Boolean);
  const alternativeSeats = demoSeats.filter(seat => !preferred.includes(seat));
  const seats = profile.fallback || profile.seats.length === 0 ? [...preferred, ...alternativeSeats] : preferred;
  const matches = [];

  for (const date of dates) {
    if (targetDate && date !== targetDate) continue;
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday === 0) continue;

    const opening = Math.max(weekday === 6 ? 540 : 480, date === now.date ? minutes(now.time) : 0);
    const closing = weekday === 6 ? 960 : 1320;
    const booked = dailyBookings(date, bookings).sort((a, b) => a.start - b.start);
    if (!booked.every(validInterval)) continue;
    const windows = profile.overrides[date] ?? profile.weekly[weekdays[weekday]] ?? [];

    for (const [start, end] of windows) {
      const remaining = remainingMinutes(booked);
      if (booked.length >= maxDailyBookings || remaining < profile.minMinutes) break;

      const window = { start: minutes(start), end: minutes(end) };
      if (!validInterval(window) || booked.some(interval => overlap(window, interval) >= profile.minMinutes)) continue;

      const match = chooseSlot(window, seats, preferred.length, booked, opening, closing, profile.minMinutes, remaining);
      if (!match) continue;
      const slotStart = clock(match.start);
      const slotEnd = clock(match.end);
      matches.push({ id: `${date}/${slotStart}/${slotEnd}/${match.seat}`, date, start: slotStart, end: slotEnd, seat: match.seat });
      booked.push({ start: match.start, end: match.end });
      booked.sort((a, b) => a.start - b.start);
    }
  }

  return matches;
}
