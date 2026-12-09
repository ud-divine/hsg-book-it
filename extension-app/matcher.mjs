// Pure dry-run desk matcher and per-desk day timeline helpers. Read-only: never books.
import { analyzeSeat, isExactSeatId, normalizeKey, normalizeSeatId } from './seat-utils.mjs';

export const SHIFT_TIERS = [[0], [-15, 15], [-30, 30]];
const KIND_RANK = { favourite: 0, rule: 1, alternate: 2, desk: 0, 'same-table': 1, adjacent: 2 };

const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const toTime = (n) => `${String(Math.floor(n / 60)).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}`;

/** Shift a slot by whole minutes; null when it leaves 00:00-24:00 (a 24:00 end is not representable, so it is dropped too). */
export function shiftedSlot(slot, shift) {
  const start = toMin(slot.start) + shift;
  const end = toMin(slot.end) + shift;
  if (!(start >= 0 && end > start && end < 1440)) return null;
  return { date: slot.date, start: toTime(start), end: toTime(end), shift };
}

function isPast(date, start, now) {
  return Boolean(now) && (date < now.date || (date === now.date && start <= now.time));
}

/** Tiers of shifted slots; invalid and past slots are dropped, tier indexes stay stable (a tier may be empty). */
export function matchTiers(slot, { exactOnly = false, now } = {}) {
  return (exactOnly ? SHIFT_TIERS.slice(0, 1) : SHIFT_TIERS).map((shifts) =>
    shifts.map((s) => shiftedSlot(slot, s)).filter((s) => s && !isPast(s.date, s.start, now)));
}

function exactFavourites(profile) {
  return (Array.isArray(profile?.seats) ? profile.seats : []).filter(isExactSeatId).map(normalizeSeatId);
}

function hasBroadRules(profile) {
  return (Array.isArray(profile?.seats) ? profile.seats : []).some((e) => normalizeKey(e) && !isExactSeatId(e));
}

function deskGroups(desk, nearby, neighbours) {
  const groups = nearby && typeof neighbours === 'function' ? neighbours(desk) : null;
  const seen = new Set([desk]);
  const clean = (list) => [...new Set((Array.isArray(list) ? list : []).filter(isExactSeatId).map(normalizeSeatId))]
    .filter((id) => !seen.has(id)).sort();
  const sameTable = clean(groups?.sameTable);
  sameTable.forEach((id) => seen.add(id));
  return { sameTable, adjacent: clean(groups?.adjacent) };
}

/** Ordered candidate list: seat IDs, with '*rule' / '*alternate' markers in favourites mode. */
export function candidatesFor(profile, { mode = 'favourites', desk, nearby = false, neighbours } = {}) {
  if (mode === 'desk') {
    if (!isExactSeatId(desk)) return [];
    const id = normalizeSeatId(desk);
    const { sameTable, adjacent } = deskGroups(id, nearby, neighbours);
    return [id, ...sameTable, ...adjacent];
  }
  return [
    ...exactFavourites(profile),
    ...(hasBroadRules(profile) ? ['*rule'] : []),
    ...(profile?.fallback === true ? ['*alternate'] : []),
  ];
}

const resultFor = (results, shift) =>
  results instanceof Map ? results.get(shift) : results?.[shift];

function describe(kind, rank, shift) {
  const label = {
    favourite: `Favourite #${rank}`, rule: 'Seat matching your preferences', alternate: 'Allowed alternate desk',
    desk: 'Your chosen desk', 'same-table': 'Desk at the same table', adjacent: 'Desk at an adjacent table',
  }[kind];
  const when = shift === 0 ? 'at your exact time'
    : `${Math.abs(shift)} minutes ${shift < 0 ? 'earlier' : 'later'} than requested`;
  return `${label} ${when}`;
}

/** Dry-run: propose the best desk from read-only results. Never books. */
export function bestMatch({ slot, profile, mode = 'favourites', desk, nearby = false, neighbours, results = {}, now, exactOnly = false } = {}) {
  let deskId = null;
  let groups = null;
  if (mode === 'desk') {
    if (!isExactSeatId(desk)) return { status: 'needs-desk' };
    deskId = normalizeSeatId(desk);
    groups = deskGroups(deskId, nearby, neighbours);
  } else if (!exactFavourites(profile).length && !hasBroadRules(profile) && profile?.fallback !== true) {
    return { status: 'needs-desk' };
  }

  // Returns { kind, order } for an allowed seat, else null. Hard exclusions always apply.
  const classify = (row) => {
    const id = normalizeSeatId(row.seat);
    if (!isExactSeatId(id)) return null;
    const analysis = analyzeSeat({ id, furniture: row.seatType ?? '' }, profile, []);
    if (analysis.isExcluded) return null;
    if (mode === 'desk') {
      if (id === deskId) return { kind: 'desk', order: 0 };
      if (groups.sameTable.includes(id)) return { kind: 'same-table', order: 0 };
      return groups.adjacent.includes(id) ? { kind: 'adjacent', order: 0 } : null;
    }
    if (analysis.isExactFavourite) return { kind: 'favourite', order: analysis.favouriteIndex, rank: analysis.favouriteRank };
    if (analysis.broadMatches.length) return { kind: 'rule', order: 0 };
    return profile?.fallback === true ? { kind: 'alternate', order: 0 } : null;
  };

  const tiers = matchTiers(slot, { exactOnly, now });
  for (let i = 0; i < tiers.length; i += 1) {
    if (!tiers[i].length) continue;
    const found = [];
    let pending = false;
    let errored = false;
    for (const shifted of tiers[i]) {
      const res = resultFor(results, shifted.shift);
      if (!res) { pending = true; continue; }
      if (res.error || res.coverage !== 'complete' || !Array.isArray(res.seats)) { errored = true; continue; }
      const seen = new Set();
      for (const row of res.seats) {
        const c = row && classify(row);
        const id = c && normalizeSeatId(row.seat);
        if (c && !seen.has(id)) { seen.add(id); found.push({ ...c, seat: id, shifted, checkedAt: res.checkedAt }); }
      }
    }
    if (pending) return { status: 'pending', needsTier: i };
    if (found.length) {
      found.sort((a, b) => Math.abs(a.shifted.shift) - Math.abs(b.shifted.shift)
        || KIND_RANK[a.kind] - KIND_RANK[b.kind]
        || (mode === 'desk' ? 0 : a.order - b.order)
        || (mode === 'desk' ? a.seat.localeCompare(b.seat) : 0)
        || a.shifted.start.localeCompare(b.shifted.start)
        || a.seat.localeCompare(b.seat));
      const w = found[0];
      const match = {
        seat: w.seat, date: w.shifted.date, start: w.shifted.start, end: w.shifted.end, shift: w.shifted.shift,
        kind: w.kind, ...(w.rank ? { favouriteRank: w.rank } : {}),
        reason: describe(w.kind, w.rank, w.shifted.shift), checkedAt: w.checkedAt,
      };
      // partial: another slot in this tier failed to verify; only this slot is verified.
      return { status: 'match', match, ...(errored ? { partial: true } : {}) };
    }
    if (errored) return { status: 'unverified' };
  }
  return { status: 'no-match' };
}

/** Hourly { date, start, end } slices for a day; slices starting at or before now.time on today are dropped. */
export function dayScanSlices(date, now, { from = '08:00', to = '22:00' } = {}) {
  const out = [];
  for (let m = toMin(from); m + 60 <= toMin(to); m += 60) {
    const start = toTime(m);
    if (!isPast(date, start, now)) out.push({ date, start, end: toTime(m + 60) });
  }
  return out;
}

const overlaps = (aStart, aEnd, bStart, bEnd) => aStart < bEnd && bStart < aEnd;

/**
 * Per-slice state of one desk for a day. scan = { date, now, slices: [{ start, end, status, seats, code? }], from?, to? }.
 * Returns { slices: [{ start, end, state }], bookings, windows } covering the whole day, past slices included.
 */
export function seatDayTimeline(seatId, scan, { bookings = [], windows = [] } = {}) {
  const { date, now, from, to } = scan ?? {};
  const id = normalizeSeatId(seatId);
  const all = dayScanSlices(date, undefined, { from, to });
  const live = new Set(dayScanSlices(date, now, { from, to }).map((s) => s.start));
  const mine = (Array.isArray(bookings) ? bookings : []).filter((b) => b?.date === date);
  const ownSeat = mine.filter((b) => normalizeSeatId(b.seat) === id);
  const byStart = new Map((scan?.slices ?? []).map((s) => [s.start, s]));

  const slices = all.map(({ start, end }) => {
    const hit = (list) => list.some((b) => overlaps(toMin(b.start), toMin(b.end), toMin(start), toMin(end)));
    const res = byStart.get(start);
    let state;
    if (hit(ownSeat)) state = 'mine';
    else if (!live.has(start) && !res) state = 'past';
    else if (!res || res.status === 'pending') state = 'pending';
    else if (res.status === 'complete') state = Array.isArray(res.seats) && res.seats.some((s) => normalizeSeatId(s) === id) ? 'returned' : 'not-returned';
    else state = 'unknown'; // error, including 'overlap' on another seat's booking
    return { start, end, state };
  });
  return { slices, bookings: ownSeat, windows };
}
