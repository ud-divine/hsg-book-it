import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SHIFT_TIERS, shiftedSlot, matchTiers, candidatesFor, bestMatch, dayScanSlices, seatDayTimeline,
} from '../extension-app/matcher.mjs';

const slot = { date: '2026-12-10', start: '09:00', end: '12:00' };
const A = '001-EG-A09', B = '002-EG-A09', C = '003-EG-A09';
const done = (seats, checkedAt = 'T') => ({ coverage: 'complete', seats: seats.map((s) => (typeof s === 'string' ? { seat: s } : s)), checkedAt });
const err = { error: 'x', code: 'rate-limit' };
const prof = (o = {}) => ({ seats: [A, B], excludedTypes: [], fallback: false, ...o });
const run = (o) => bestMatch({ slot, profile: prof(), results: {}, ...o });

test('shiftedSlot keeps duration and drops out-of-day shifts', () => {
  assert.deepEqual(shiftedSlot(slot, 15), { date: slot.date, start: '09:15', end: '12:15', shift: 15 });
  assert.equal(shiftedSlot({ ...slot, start: '00:00', end: '01:00' }, -15), null);
  assert.equal(shiftedSlot({ ...slot, start: '23:00', end: '23:45' }, 30), null);
});

test('matchTiers: tiers, exactOnly, past slots dropped', () => {
  assert.deepEqual(SHIFT_TIERS, [[0], [-15, 15], [-30, 30]]);
  assert.equal(matchTiers(slot).length, 3);
  assert.equal(matchTiers(slot, { exactOnly: true }).length, 1);
  const now = { date: slot.date, time: '08:50' };
  const t = matchTiers(slot, { now });
  assert.deepEqual(t[2].map((s) => s.shift), [30]); // 08:30 start is past
  assert.deepEqual(t[1].map((s) => s.shift), [15]); // 08:45 start is past
  const early = matchTiers({ ...slot, start: '00:00', end: '01:00' }, {});
  assert.deepEqual(early[1].map((s) => s.shift), [15]);
  assert.deepEqual(early[2].map((s) => s.shift), [30]);
});

test('time slot wins: alternate at exact time beats favourite shifted +15', () => {
  const r = run({
    profile: prof({ fallback: true }),
    results: { 0: done([C]), 15: done([A]) },
  });
  assert.equal(r.status, 'match');
  assert.equal(r.match.seat, C);
  assert.equal(r.match.kind, 'alternate');
  assert.equal(r.match.shift, 0);
});

test('pending until the tier is complete, then decides tier by tier', () => {
  assert.deepEqual(run({ results: {} }), { status: 'pending', needsTier: 0 });
  assert.deepEqual(run({ results: { 0: done([C]) } }), { status: 'pending', needsTier: 1 });
  assert.deepEqual(run({ results: { 0: done([C]), '-15': done([C]) } }), { status: 'pending', needsTier: 1 });
  const r = run({ results: { 0: done([C]), '-15': done([C]), 15: done([B]) } });
  assert.equal(r.status, 'match');
  assert.equal(r.match.start, '09:15');
  assert.equal(r.match.reason, 'Favourite #2 15 minutes later than requested');
});

test('favourite exact time: reason, rank, checkedAt', () => {
  const r = run({ results: { 0: done([B, A], 'CK') } });
  assert.equal(r.match.seat, A);
  assert.equal(r.match.kind, 'favourite');
  assert.equal(r.match.favouriteRank, 1);
  assert.equal(r.match.reason, 'Favourite #1 at your exact time');
  assert.equal(r.match.checkedAt, 'CK');
  assert.deepEqual([r.match.start, r.match.end], ['09:00', '12:00']);
});

test('favourite order, then earlier start within a tier', () => {
  const r = run({ results: { 0: done([C]), '-15': done([B]), 15: done([A]) } });
  assert.equal(r.match.seat, A); // rank 1 beats rank 2 at equal |shift|
  const same = run({ results: { 0: done([]), '-15': done([A]), 15: done([A]) } });
  assert.equal(same.match.shift, -15);
});

test('exactOnly only checks tier 0', () => {
  const r = run({ exactOnly: true, results: { 0: done([C]) } });
  assert.equal(r.status, 'no-match');
  assert.equal(run({ exactOnly: true, results: {} }).needsTier, 0);
});

test('past slots are not requested or matched', () => {
  const now = { date: slot.date, time: '08:50' };
  const r = run({ now, results: { 0: done([]), '-15': done([]), 15: done([]), 30: done([A]) } });
  assert.equal(r.match.shift, 30);
});

test('crossing 00:00 drops shift, 24:00 end dropped', () => {
  const s = { date: slot.date, start: '23:00', end: '23:30' };
  const r = bestMatch({ slot: s, profile: prof(), results: { 0: done([]), '-15': done([]), 15: done([]), '-30': done([A]) } });
  assert.equal(r.match.shift, -30);
});

test('excluded types never match, even in desk mode', () => {
  const p = prof({ excludedTypes: ['Sofa'], fallback: true });
  const r = run({ profile: p, results: { 0: done([{ seat: A, seatType: 'Sofa' }, { seat: C, seatType: 'Desk' }]) } });
  assert.equal(r.match.seat, C);
  const d = run({ profile: p, mode: 'desk', desk: A, results: { 0: done([{ seat: A, seatType: 'Sofa' }]), '-15': done([]), 15: done([]), '-30': done([]), 30: done([]) } });
  assert.equal(d.status, 'no-match');
});

test('fallback off ignores unlisted seats; on allows them', () => {
  const results = { 0: done([C]), '-15': done([C]), 15: done([C]), '-30': done([C]), 30: done([C]) };
  assert.equal(run({ results }).status, 'no-match');
  assert.equal(run({ profile: prof({ fallback: true }), results }).match.kind, 'alternate');
});

test('broad rule counts as allowed, after exact favourites', () => {
  const p = prof({ seats: [A, 'Window desk'] });
  const rows = [{ seat: C, seatType: 'Window desk' }, { seat: A }];
  const r = run({ profile: p, results: { 0: done(rows) } });
  assert.equal(r.match.seat, A);
  const only = run({ profile: p, results: { 0: done([rows[0]]) } });
  assert.equal(only.match.kind, 'rule');
  assert.equal(only.match.seat, C);
  assert.deepEqual(candidatesFor(p), [A, '*rule']);
});

test('needs-desk with no favourites, rules or fallback', () => {
  assert.deepEqual(run({ profile: prof({ seats: [] }) }), { status: 'needs-desk' });
  assert.deepEqual(run({ profile: prof({ seats: ['  '] }) }), { status: 'needs-desk' });
  assert.deepEqual(candidatesFor(prof({ seats: [], fallback: true })), ['*alternate']);
  assert.deepEqual(run({ mode: 'desk' }), { status: 'needs-desk' });
});

test('desk mode: exact desk, same table, adjacent, tie by ID; neighbours optional', () => {
  const nb = () => ({ sameTable: ['005-EG-A09', C], adjacent: [B] });
  const all = { 0: done([B, '005-EG-A09', C]), '-15': done([]), 15: done([]), '-30': done([]), 30: done([]) };
  const r = run({ mode: 'desk', desk: A, nearby: true, neighbours: nb, results: all });
  assert.equal(r.match.seat, C);
  assert.equal(r.match.kind, 'same-table');
  assert.deepEqual(candidatesFor(prof(), { mode: 'desk', desk: A, nearby: true, neighbours: nb }), [A, C, '005-EG-A09', B]);
  // exact desk wins at equal shift
  assert.equal(run({ mode: 'desk', desk: A, nearby: true, neighbours: nb, results: { 0: done([A, C]) } }).match.kind, 'desk');
  // adjacent
  assert.equal(run({ mode: 'desk', desk: A, nearby: true, neighbours: nb, results: { 0: done([B]) } }).match.kind, 'adjacent');
  // nearby off, neighbours missing or empty
  assert.equal(run({ mode: 'desk', desk: A, nearby: false, neighbours: nb, results: all }).status, 'no-match');
  assert.equal(run({ mode: 'desk', desk: A, nearby: true, results: all }).status, 'no-match');
  assert.equal(run({ mode: 'desk', desk: A, nearby: true, neighbours: () => null, results: all }).status, 'no-match');
  // a shifted exact desk beats an exact-time neighbour? No: shift wins.
  const sh = run({ mode: 'desk', desk: A, nearby: true, neighbours: nb, results: { 0: done([C]), '-15': done([A]), 15: done([]) } });
  assert.equal(sh.match.seat, C);
});

test('unverified vs no-match', () => {
  const empty = { 0: done([]), '-15': done([]), 15: done([]), '-30': done([]), 30: done([]) };
  assert.equal(run({ results: empty }).status, 'no-match');
  assert.equal(run({ results: { ...empty, 0: err } }).status, 'unverified');
  assert.equal(run({ results: { ...empty, '-15': err } }).status, 'unverified');
  // error in a later tier after a complete empty tier 0 still unverified
  assert.equal(run({ results: { ...empty, '-30': err, 30: done([]) } }).status, 'unverified');
  // equal-shift match beside an error: matched, flagged partial
  const r = run({ results: { 0: done([]), '-15': err, 15: done([A]) } });
  assert.equal(r.status, 'match');
  assert.equal(r.partial, true);
  assert.equal(r.match.shift, 15);
  // a pending slot still blocks
  assert.equal(run({ results: { 0: done([]), '-15': err } }).needsTier, 1);
});

test('same number on different floors never matches', () => {
  const p = prof({ seats: ['006-EG-A09'] });
  assert.equal(run({ profile: p, results: { 0: done(['006-OG-A09']), '-15': done([]), 15: done([]), '-30': done([]), 30: done([]) } }).status, 'no-match');
  assert.equal(run({ profile: p, results: { 0: done(['006-EG-A09', '006-OG-A09']) } }).match.seat, '006-EG-A09');
  const d = run({ mode: 'desk', desk: '006-OG-A09', results: { 0: done(['006-EG-A09']), '-15': done([]), 15: done([]), '-30': done([]), 30: done([]) } });
  assert.equal(d.status, 'no-match');
});

test('dayScanSlices', () => {
  const full = dayScanSlices('2026-12-10', { date: '2026-12-09', time: '23:00' });
  assert.equal(full.length, 14);
  assert.deepEqual(full[0], { date: '2026-12-10', start: '08:00', end: '09:00' });
  assert.equal(full[13].end, '22:00');
  const today = dayScanSlices('2026-12-10', { date: '2026-12-10', time: '10:00' });
  assert.equal(today[0].start, '11:00');
  assert.equal(dayScanSlices('2026-12-10', { date: '2026-12-10', time: '23:00' }).length, 0);
  assert.equal(dayScanSlices('2026-12-10', { date: '2026-12-10', time: '07:00' }, { from: '09:00', to: '11:00' }).length, 2);
});

test('seatDayTimeline states', () => {
  const date = '2026-12-10';
  const now = { date, time: '09:30' };
  const slices = [
    { start: '10:00', end: '11:00', status: 'complete', seats: [A] },
    { start: '11:00', end: '12:00', status: 'complete', seats: [B] },
    { start: '12:00', end: '13:00', status: 'error', code: 'rate-limit' },
    { start: '13:00', end: '14:00', status: 'pending', seats: [] },
    { start: '14:00', end: '15:00', status: 'error', code: 'overlap' },
  ];
  const bookings = [{ seat: A, date, start: '14:30', end: '15:30' }, { seat: B, date, start: '16:00', end: '17:00' }];
  const t = seatDayTimeline('001-eg-a09', { date, now, slices }, { bookings, windows: [['10:00', '12:00']] });
  const by = Object.fromEntries(t.slices.map((s) => [s.start, s.state]));
  assert.equal(t.slices.length, 14);
  assert.equal(by['08:00'], 'past');
  assert.equal(by['09:00'], 'past');
  assert.equal(by['10:00'], 'returned');
  assert.equal(by['11:00'], 'not-returned');
  assert.equal(by['12:00'], 'unknown');
  assert.equal(by['13:00'], 'pending');
  assert.equal(by['15:00'], 'mine'); // booking runs to 15:30
  assert.equal(by['17:00'], 'pending');
  assert.equal(by['14:00'], 'mine'); // overlap error on own booked seat
  assert.equal(by['16:00'], 'pending'); // seat B's booking is not A's
  assert.deepEqual(t.bookings, [bookings[0]]);
  assert.deepEqual(t.windows, [['10:00', '12:00']]);
  const other = seatDayTimeline(B, { date, now, slices }, { bookings });
  assert.equal(other.slices.find((s) => s.start === '14:00').state, 'unknown');
  assert.equal(other.slices.find((s) => s.start === '16:00').state, 'mine');
  // exact ID only
  const floors = seatDayTimeline('006-OG-A09', { date, slices: [{ start: '10:00', end: '11:00', status: 'complete', seats: ['006-EG-A09'] }] });
  assert.equal(floors.slices.find((s) => s.start === '10:00').state, 'not-returned');
  assert.equal(floors.slices.find((s) => s.start === '08:00').state, 'pending'); // no now: nothing is past
});
