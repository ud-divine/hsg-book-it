import assert from 'node:assert/strict';
import test from 'node:test';
import { liveWindows } from '../live-planner.mjs';
import { createQueue } from '../live-queue.mjs';

const date = '2026-12-07';
const tomorrow = '2026-12-08';
const now = { date, time: '08:00' };
const window = { start: '09:00', end: '13:00' };
const range = (start, end, day = date) => ({ date: day, start, end });
const savedProfile = () => ({
  id: 'active', seats: ['D-01'], fallback: true, excludedTypes: [], autoSubmit: true, minMinutes: 60,
  weekly: { mon: [['08:00', '09:00']], tue: [['09:00', '13:00']] },
  overrides: { [date]: [['09:00', '13:00']] },
});
const hsg = (start, end) => ({ ...range(start, end), profileId: 'another', source: 'hsg' });

test('date overrides replace weekly windows and an empty override skips the day', () => {
  const profile = savedProfile();
  assert.equal(liveWindows(profile, now, [], '00:00', date).some(s => s.start < '09:00'), false);
  profile.overrides[date] = [];
  assert.deepEqual(liveWindows(profile, now, [], '00:00', date), []);
});

test('ranks every quarter-hour interval by length, then earlier start', () => {
  const slots = liveWindows(savedProfile(), now, [], '00:00', date, window);
  assert.deepEqual(slots.slice(0, 3), [
    range('09:00', '13:00'), range('09:00', '12:45'), range('09:15', '13:00'),
  ]);
  assert.ok(slots.some(s => s.start === '10:00' && s.end === '13:00'));
  assert.ok(slots.every(s => s.date === date && s.start >= '09:00' && s.end <= '13:00'));
});

test('subtracts confirmed intervals and obeys total time, slot count and minimum', () => {
  const profile = savedProfile();
  const slots = bookings => liveWindows(profile, now, bookings, '00:00', date, window);
  assert.deepEqual(slots([range('09:00', '11:00')])[0], range('11:00', '13:00'));
  assert.ok(slots([range('10:10', '11:20')]).every(s => s.end <= '10:00' || s.start >= '11:30'));
  assert.deepEqual(slots([range('00:00', '07:00')])[0], range('09:00', '10:00'));
  assert.deepEqual(slots([range('00:00', '08:00')]), []);
  assert.deepEqual(slots([range('00:00', '01:00'), range('02:00', '03:00'), range('04:00', '05:00')]), []);
  assert.deepEqual(slots([range('09:50', '12:10')]), []);
});

function fixture() {
  const profile = savedProfile();
  const data = {
    settings: { mode: 'hsg', auto: true, activeProfileId: profile.id, profiles: [profile], releaseTime: '00:00',
      releaseVerified: true, libraryAutomationAllowed: true },
    bookings: [], prepared: null,
  };
  const messages = [];
  const queue = createQueue({
    read: () => data, clock: () => now, ready: slot => { data.prepared = slot; },
    status: text => messages.push(text),
    requireInput: (value, message) => assert.ok(value, message),
  });
  return { profile, data, queue, messages, poll: () => queue.poll(false, true, true, 'ready').job };
}

test('a pinned search requires the exact saved window and does not switch dates', () => {
  const { queue, data, poll } = fixture();
  assert.throws(() => queue.queue(true, date, { start: '08:00', end: '09:00' }), /saved window/i);
  assert.throws(() => queue.queue(true, tomorrow, { start: '09:15', end: '13:00' }), /saved window/i);
  assert.throws(() => queue.queue(true, date), /saved window/i);
  data.bookings.push(hsg('09:00', '13:00'));
  queue.queue(true, date, window);
  assert.equal(poll(), null);
});

test('walks ranked candidates only in the requested window, stops incomplete at budget, then resumes there', () => {
  const { queue, poll, messages } = fixture();
  queue.queue(true, date, window);
  let first;
  const visited = new Set();
  for (let job; (job = poll()); ) {
    first ??= job;
    assert.equal(job.date, date);
    assert.ok(!visited.has(job.start + job.end));
    visited.add(job.start + job.end);
    assert.ok(visited.size <= 16);
    queue.result({ id: job.id, status: 'unavailable' });
  }
  assert.equal(first.end, '13:00');
  assert.ok(visited.size > 1);
  assert.match(messages.at(-1), /incomplete/i);
  queue.queue(true, date, window);
  const resumed = poll();
  assert.equal(resumed.date, date);
  assert.ok(!visited.has(resumed.start + resumed.end));
});

test('remainder from another profile is review only and does not start another lease after a match', () => {
  const { profile, queue, data, poll } = fixture();
  data.bookings.push(hsg('09:00', '11:00'));
  queue.queue(true, date, window);
  const job = poll();
  assert.equal(job.start, '11:00');
  assert.equal(job.end, '13:00');
  assert.equal(profile.autoSubmit, true);
  queue.result({ id: job.id, status: 'prepared', seat: '01-D01-A09' });
  assert.equal(data.prepared.autoSubmit, false);
  assert.equal(data.prepared.reviewOnly, true);
  assert.deepEqual(data.prepared.remainingGaps, []);
  assert.equal(poll(), null);
});

test('a remainder must touch a confirmed booking and shows any gap left after the review candidate', () => {
  const { queue, data, poll } = fixture();
  data.bookings.push(hsg('09:00', '11:00'));
  queue.queue(true, date, window);
  queue.result({ id: poll().id, status: 'unavailable' });
  const short = poll();
  assert.deepEqual([short.start, short.end], ['11:00', '12:45']);
  queue.result({ id: short.id, status: 'unavailable' });
  const shorter = poll();
  assert.deepEqual([shorter.start, shorter.end], ['11:00', '12:30']);
  queue.result({ id: shorter.id, status: 'prepared', seat: '01-D01-A09' });
  assert.deepEqual(data.prepared.remainingGaps, [['12:30', '13:00']]);
});

test('a non-quarter boundary cannot create a gapped remainder', () => {
  const { queue, data, poll, messages } = fixture();
  data.bookings.push(hsg('09:00', '11:05'));
  queue.queue(true, date, window);
  assert.equal(poll(), null);
  assert.match(messages.at(-1), /touches a confirmed booking/i);
});

test('review-only request does not become an automatic submission if the prior booking is removed', () => {
  const { queue, data, poll } = fixture();
  data.bookings.push(hsg('09:00', '11:00'));
  queue.queue(true, date, window);
  data.bookings = [];
  const job = poll();
  queue.result({ id: job.id, status: 'prepared', seat: '01-D01-A09' });
  assert.equal(data.prepared.autoSubmit, false);
});

test('automatic searches skip remainders but can use another independently saved window', () => {
  const { profile, queue, data, poll } = fixture();
  profile.weekly = {};
  profile.overrides[date] = [['09:00', '13:00'], ['14:00', '15:00']];
  data.bookings.push(hsg('09:00', '11:00'));
  poll();
  queue.tick();
  assert.equal(poll().start, '14:00');
});

test('no preferred seats and no fallback means no portal lease', () => {
  const { profile, queue, poll } = fixture();
  profile.seats = [];
  profile.fallback = false;
  assert.throws(() => queue.queue(true, date, window), /seat/i);
  assert.equal(poll(), null);
});
