import assert from 'node:assert/strict';
import test from 'node:test';
import { createQueue } from '../live-queue.mjs';

function fixture(t) {
  t.mock.method(Date, 'now', () => Date.parse(time.date + 'T' + time.time + ':00Z'));
  const time = { date: '2026-12-07', time: '08:00' };
  const profile = {
    id: 'profile', seats: ['D-123'], fallback: false, autoSubmit: true,
    minMinutes: 60, weekly: {}, overrides: { '2026-12-07': [['09:00', '11:00']] },
  };
  const data = {
    settings: { mode: 'hsg', auto: true, activeProfileId: profile.id, profiles: [profile], releaseTime: '00:00',
      releaseVerified: true, libraryAutomationAllowed: true },
    bookings: [], prepared: null,
  };
  const messages = [];
  const queue = createQueue({
    read: () => data, clock: () => time,
    status: message => messages.push(message),
    requireInput: (value, message) => assert.ok(value, message),
    ready: slot => { data.prepared = slot; },
  });
  return { data, time, profile, queue, messages, poll: portal => queue.poll(false, true, true, portal) };
}

test('a scheduled search survives slow MFA, with fresh contact but no lease', t => {
  const { time, queue, poll } = fixture(t);
  assert.equal(poll('login').job, null);
  queue.tick();
  assert.equal(queue.active(), true);
  for (const minute of ['01', '02', '03', '04', '05', '06']) {
    time.time = '08:' + minute;
    assert.equal(poll('login').job, null);
    queue.tick();
    assert.equal(queue.connected(), true);
    assert.equal(queue.portalStatus(), 'login');
    assert.equal(queue.active(), true);
  }
  assert.equal(poll('ready').job?.date, time.date);
});

test('legacy, unknown and unchecked portal status cannot claim a search', t => {
  const { queue, poll } = fixture(t);
  queue.queue(true);
  for (const state of [undefined, 'bogus', 'unchecked']) {
    assert.equal(poll(state).job, null);
    assert.equal(queue.portalReady(), false);
  }
  assert.ok(poll('ready').job);
  assert.equal(queue.portalReady(), true);
});

test('a search interrupted by login can continue with a fresh lease and current preferences', t => {
  const { time, profile, queue, poll } = fixture(t);
  queue.queue(true);
  const first = poll('ready').job;
  assert.ok(first);
  queue.result({ id: first.id, status: 'login' });
  assert.equal(queue.portalReady(), false);
  time.time = '08:08';
  profile.seats = ['D-456'];
  assert.equal(poll('login').job, null);
  queue.tick();
  const resumed = poll('ready').job;
  assert.ok(resumed);
  assert.notEqual(resumed.id, first.id);
  assert.deepEqual(resumed.seats, ['D-456']);
  assert.throws(() => queue.result({ id: first.id, status: 'unavailable' }), /expired/);
});

test('a queued slot is rechecked against the current clock before claim', t => {
  const { time, queue, poll } = fixture(t);
  queue.queue(true);
  assert.equal(poll('login').job, null);
  time.time = '11:00';
  assert.equal(poll('ready').job, null);
  assert.equal(queue.active(), false);
});

test('a leased search does not time out during reported sign-in', t => {
  const { time, queue, poll } = fixture(t);
  queue.queue(true);
  const first = poll('ready').job;
  assert.ok(first);
  time.time = '08:01';
  poll('login');
  time.time = '08:07';
  poll('login');
  queue.tick();
  assert.equal(queue.active(), true);
  assert.equal(poll('ready').job, null);
  queue.tick();
  assert.equal(queue.active(), true);
  queue.result({ id: first.id, status: 'login' });
  assert.ok(poll('ready').job);
});

test('a scheduled search is dropped if automatic searching is turned off during login', t => {
  const { data, profile, queue, poll } = fixture(t);
  poll('login');
  queue.tick();
  assert.equal(queue.active(), true);
  data.settings.auto = false;
  profile.autoSubmit = false;
  assert.equal(poll('ready').job, null);
  assert.equal(queue.active(), false);
});

test('no recent portal proof means submission is not ready, even after pairing', t => {
  const { time, queue, poll } = fixture(t);
  poll('ready');
  assert.equal(queue.portalReady(), true);
  time.time = '08:03';
  queue.poll(true, true, true);
  assert.equal(queue.connected(), true);
  assert.equal(queue.portalReady(), false);
  assert.equal(queue.portalStatus(), 'unchecked');
});

test('a prepared or uncertain submission is still held across login', t => {
  const { data, queue, poll } = fixture(t);
  data.prepared = { submissionAt: Date.now() };
  assert.deepEqual(poll('login'), { job: null, hold: true });
  queue.tick();
  assert.equal(queue.active(), false);
  assert.deepEqual(poll('ready'), { job: null, hold: true });
  assert.ok(data.prepared.submissionAt);
});
