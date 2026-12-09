import { analyzeSeat, normalizeKey, normalizeSeatId, SEAT_ID_RE } from './seat-utils.mjs';
import { InputError } from './state.mjs';

export const HORIZON_DAYS = 5;
export const MAX_DAILY_MINUTES = 480;
export const MAX_DAILY_BOOKINGS = 3;

const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const ZURICH_CLOCK = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Europe/Zurich',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

function isValidDate(value) {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

function isValidTime(value) {
  return typeof value === 'string' && TIME_RE.test(value);
}

function minutes(time) {
  if (!isValidTime(time)) return NaN;
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function offsetDate(date, offset) {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + offset);
  return day.toISOString().slice(0, 10);
}

/** Return current Europe/Zurich wall date, HH:MM time, and instant. */
export function zurichNow(instant = Date.now()) {
  const [date, time] = ZURICH_CLOCK.format(instant).split(' ');
  return { date, time, instant };
}

/** Return the active profile's scheduled [start, end] windows for a YYYY-MM-DD date. */
export function effectiveWindows(profile, date) {
  if (!isValidDate(date)) return [];
  if (profile?.overrides && Object.hasOwn(profile.overrides, date)) {
    return profile.overrides[date] ?? [];
  }
  const weekday = WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()];
  if (profile?.weekly && Object.hasOwn(profile.weekly, weekday)) {
    return profile.weekly[weekday] ?? [];
  }
  return [];
}

/** Check account-wide daily limits (< 3 bookings, zero overlap, <= 480 minutes) on slot.date. */
export function withinAccountLimits(slot, allBookings = []) {
  if (!slot || !isValidDate(slot.date) || !isValidTime(slot.start) || !isValidTime(slot.end)) {
    return false;
  }
  const reqStart = minutes(slot.start);
  const reqEnd = minutes(slot.end);
  if (!Number.isFinite(reqStart) || !Number.isFinite(reqEnd) || reqStart >= reqEnd) {
    return false;
  }
  const dayBookings = (Array.isArray(allBookings) ? allBookings : [])
    .filter(booking => booking?.date === slot.date);
  if (dayBookings.length >= MAX_DAILY_BOOKINGS) return false;

  let usedMinutes = 0;
  for (const booking of dayBookings) {
    const bStart = minutes(booking?.start);
    const bEnd = minutes(booking?.end);
    if (!Number.isFinite(bStart) || !Number.isFinite(bEnd) || bStart >= bEnd) return false;
    if (Math.max(bStart, reqStart) < Math.min(bEnd, reqEnd)) return false;
    usedMinutes += bEnd - bStart;
  }
  return usedMinutes + (reqEnd - reqStart) <= MAX_DAILY_MINUTES;
}

/** Validate a read-only availability check window against profile schedule, horizon, and account limits. */
export function validateAvailabilityWindow(profile, allBookings, slot, now = zurichNow()) {
  if (!profile || typeof profile !== 'object') {
    throw new InputError('Select an active profile.');
  }
  const date = typeof slot?.date === 'string' ? slot.date.trim() : '';
  const start = typeof slot?.start === 'string' ? slot.start.trim() : '';
  const end = typeof slot?.end === 'string' ? slot.end.trim() : '';
  if (!isValidDate(date) || !isValidTime(start) || !isValidTime(end) || start >= end) {
    throw new InputError('Select a valid date and time window.');
  }
  const matchesWindow = effectiveWindows(profile, date)
    .some(window => Array.isArray(window) && window[0] === start && window[1] === end);
  if (!matchesWindow) {
    throw new InputError('Select an exact study window from your active profile.');
  }
  if (!(date > now.date || (date === now.date && start > now.time))) {
    throw new InputError('Select an upcoming study window.');
  }
  if (date > offsetDate(now.date, HORIZON_DAYS)) {
    throw new InputError('The release time is unverified. Availability outside the five-day horizon is unknown.');
  }
  if (!withinAccountLimits({ date, start, end }, allBookings)) {
    throw new InputError('This exact interval is not eligible under your local booking limits.');
  }
  return { date, start, end };
}

/** Build a deterministic scope key binding a snapshot to a profile's preferences and window. */
export function availabilityScopeKey(profile, slot) {
  return JSON.stringify([profile?.id ?? '', slot?.date ?? '', slot?.start ?? '', slot?.end ?? ''])
    + '|'
    + JSON.stringify([profile?.seats ?? [], profile?.excludedTypes ?? [], profile?.fallback, profile?.minMinutes]);
}

function cleanSeatType(value) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const cleaned = value.trim().replace(/\s+/gu, ' ');
  if (cleaned.length > 120 || CONTROL_CHAR_RE.test(cleaned)) return null;
  return cleaned;
}

/** Validate and sanitize a complete availability snapshot returned by the Book it tab. */
export function validatePortalSnapshot(raw, expectedSlot) {
  const invalidMessage = 'Book it did not return verified seats for this exact window.';
  if (
    !raw
    || typeof raw !== 'object'
    || raw.status !== 'availability-snapshot'
    || raw.coverage !== 'complete'
    || raw.date !== expectedSlot?.date
    || raw.start !== expectedSlot?.start
    || raw.end !== expectedSlot?.end
    || !Array.isArray(raw.seats)
    || raw.seats.length > 1000
  ) {
    throw new InputError(invalidMessage);
  }

  const seen = new Set();
  const sanitized = [];
  for (const row of raw.seats) {
    if (!row || typeof row !== 'object' || typeof row.seat !== 'string') {
      throw new InputError(invalidMessage);
    }
    const seat = normalizeSeatId(row.seat);
    if (!SEAT_ID_RE.test(seat)) {
      throw new InputError(invalidMessage);
    }
    const key = normalizeKey(seat);
    if (seen.has(key)) {
      throw new InputError(invalidMessage);
    }
    seen.add(key);

    const seatType = cleanSeatType(row.seatType);
    if (seatType === null) {
      throw new InputError(invalidMessage);
    }
    sanitized.push({ seat, ...(seatType ? { seatType } : {}) });
  }
  return sanitized;
}

function sortOrder(entry) {
  if (entry.status === 'eligible' && entry.isFavourite) return 0;
  if (entry.status === 'eligible') return 1;
  if (entry.status === 'outside-preferences') return 2;
  return 3;
}

/** Classify verified Book it seats against the active profile and sort by relevance. */
export function classifySnapshotSeats(rawSeats, profile) {
  let eligible = 0;
  let excluded = 0;
  let outsidePreferences = 0;

  const seats = (Array.isArray(rawSeats) ? rawSeats : []).map(row => {
    const seat = normalizeSeatId(row.seat);
    const seatType = row.seatType ?? '';
    const analysis = analyzeSeat({ id: seat, furniture: seatType }, profile, []);

    let status;
    let reason;
    if (analysis.isExcluded) {
      status = 'excluded';
      reason = 'Returned by Book it · excluded by your profile';
      excluded += 1;
    } else if (analysis.isExactFavourite || analysis.broadMatches.length > 0 || profile?.fallback === true) {
      status = 'eligible';
      reason = 'Returned by Book it at last check';
      eligible += 1;
    } else {
      status = 'outside-preferences';
      reason = 'Returned by Book it · outside your preferences';
      outsidePreferences += 1;
    }

    return {
      seat,
      seatType,
      status,
      isFavourite: analysis.isExactFavourite,
      favouriteRank: analysis.favouriteRank,
      broadMatches: analysis.broadMatches,
      reason,
    };
  });

  seats.sort((a, b) => {
    const groupDiff = sortOrder(a) - sortOrder(b);
    if (groupDiff !== 0) return groupDiff;
    if (a.isFavourite && b.isFavourite && a.status === 'eligible') {
      const rankDiff = a.favouriteRank - b.favouriteRank;
      if (rankDiff !== 0) return rankDiff;
    }
    return a.seat.localeCompare(b.seat);
  });

  return {
    seats,
    counts: {
      total: seats.length,
      eligible,
      excluded,
      outsidePreferences,
    },
  };
}

/** Return the last-checked snapshot availability status for a single seat ID. */
export function snapshotStatusForSeat(seatId, snapshot) {
  if (!snapshot || snapshot.coverage !== 'complete' || !Array.isArray(snapshot.seats)) {
    return { checked: false, returned: false, status: 'none', label: 'Availability not checked' };
  }
  const target = normalizeKey(seatId);
  const row = target ? snapshot.seats.find(item => normalizeKey(item?.seat) === target) : null;
  if (row) {
    return {
      checked: true,
      returned: true,
      status: row.status,
      label: row.reason,
      seatType: row.seatType,
      checkedAt: snapshot.checkedAt,
    };
  }
  return {
    checked: true,
    returned: false,
    status: 'unknown',
    label: 'Not returned / availability unknown',
    checkedAt: snapshot.checkedAt,
  };
}
