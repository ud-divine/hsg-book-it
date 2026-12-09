import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { assistant, browser, local, search, seat } from './matching-integration-fixture.mjs';

const someDay = '2030-01-07';
const period = { start: '09:00', end: '11:00' };
const syntheticAttestations = { releaseVerified: true, libraryAutomationAllowed: true };
const bookingActions = new Set(['prepare', 'next', 'inspect', 'submit']);

function oldState(date, options = {}, preferredSeat = seat) {
  return {
    settings: {
      mode: 'hsg', activeProfileId: 'legacy', releaseTime: '06:00', auto: true,
      profiles: [{
        id: 'legacy', name: 'Synthetic profile', seats: [preferredSeat],
        excludedTypes: [], fallback: false, weekly: {}, minMinutes: 60, autoSubmit: true,
        overrides: { [date]: [[period.start, period.end]] },
      }],
      ...options,
    },
    bookings: [], events: [], lastAuto: null, prepared: null,
  };
}

async function boot(t, { date = someDay, instant, options, onPortal, ready = true, persisted = true, preferredSeat } = {}) {
  const server = await assistant(t, instant);
  if (persisted) server.seedState(oldState(date, options, preferredSeat));
  await server.start();
  if (!persisted) await server.request('settings', 'PUT', oldState(date, options, preferredSeat).settings);
  const { status } = await server.request('state');
  const chrome = browser(server, onPortal);
  chrome.ready = chrome.selected = true;
  if (ready) chrome.nextTab = search;
  assert.equal((await chrome.message({ kind: 'pair', token: status.bridgeCode })).ok, true);
  assert.equal((await chrome.message({ kind: 'open' })).ok, true);
  const check = async () => {
    await chrome.message({ kind: 'check' });
    await delay(50);
    return (await server.request('state')).status;
  };
  async function bridge(path, input, expected = 200) {
    const reply = await server.bridge(local + '/api/bridge/' + path, {
      method: input ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + status.bridgeCode,
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
      body: input ? JSON.stringify(input) : undefined,
    });
    assert.equal(reply.status, expected, path);
    return reply.json();
  }
  return { server, chrome, check, bridge, routeCalls: kind => chrome.calls.filter(call => call.kind === kind) };
}

test('saved legacy automation toggles alone cannot auto-schedule or authorize a submission', { timeout: 8000 }, async t => {
  const f = await boot(t);
  const blocked = await f.check();
  assert.equal(blocked.portal, 'ready');
  assert.equal(blocked.nextScan, null);
  assert.equal(blocked.lastAttempt, null);
  assert.ok(blocked.pauseReason);
  await f.check();
  assert.equal(f.routeCalls('prepare').length, 0);

  // Manual review remains usable inside the first five days.
  await f.server.request('scan', 'POST', { date: someDay, ...period });
  const manual = await f.check();
  assert.equal(manual.prepared?.phase, 'manual');
  assert.match(manual.lastAttempt, /^2030-01-07T07:00:00/);
  await f.bridge('next?version=3&seatTypes=2&portal=ready');
  assert.equal((await f.bridge('submit', manual.prepared)).allowed, false);
  assert.equal(f.routeCalls('submit').length, 0);
});

test('a ready portal shows the Zurich release ETA and drops verification if the time changes', { timeout: 8000 }, async t => {
  const f = await boot(t, { instant: '2030-01-07T04:59:00Z', options: syntheticAttestations });
  const before = await f.check();
  assert.equal(before.nextScan, '2030-01-07T05:00:00.000Z');
  assert.match(before.pauseReason, /Waiting for the verified Zurich release time/);
  assert.equal(f.routeCalls('prepare').length, 0);
  const { settings } = await f.server.request('state');
  settings.releaseTime = '05:00';
  const saved = await f.server.request('settings', 'PUT', settings);
  assert.equal(saved.settings.releaseVerified, false);
  assert.equal(saved.settings.libraryAutomationAllowed, true);
  assert.equal(saved.status.nextScan, null);
  await f.check();
  assert.equal(f.routeCalls('prepare').length, 0);
  settings.releaseVerified = true;
  settings.libraryAutomationAllowed = false;
  await f.server.request('settings', 'PUT', settings);
  const unauthorized = await f.check();
  assert.match(unauthorized.pauseReason, /until the library allows automation/);
  assert.equal(f.routeCalls('prepare').length, 0);
});

const crossings = [
  {
    season: 'spring', savedOn: '2030-03-01T07:00:00Z', target: '2030-04-06',
    before: '2030-03-31T03:59:00Z', opening: '2030-03-31T04:00:00Z', localDay: '2030-03-31',
  },
  {
    season: 'autumn', savedOn: '2030-10-01T07:00:00Z', target: '2030-11-02',
    before: '2030-10-27T04:59:00Z', opening: '2030-10-27T05:00:00Z', localDay: '2030-10-27',
  },
];

for (const { season, savedOn, target, before, opening, localDay } of crossings) {
  test(`weeks-ahead plan becomes eligible at the verified Zurich release across ${season} DST`, { timeout: 8000 }, async t => {
    const f = await boot(t, {
      date: target, instant: savedOn, options: syntheticAttestations, ready: false, persisted: false,
    });
    let current = await f.check();
    assert.equal(f.routeCalls('prepare').length, 0);
    const saved = await f.server.request('state');
    assert.deepEqual(saved.settings.profiles[0].overrides[target], [[period.start, period.end]]);

    f.server.setTime(before);
    current = await f.check();
    assert.equal(current.portal, 'login');
    assert.equal(f.routeCalls('prepare').length, 0);
    await f.server.request('scan', 'POST', { date: target, ...period });
    assert.equal((await f.server.request('state')).status.busy, false);

    f.server.setTime(opening);
    await f.check();
    current = await f.check();
    assert.equal(current.portal, 'login');
    assert.equal(f.routeCalls('submit').length, 0);
    assert.equal(f.routeCalls('prepare').length, 0);
    assert.equal(current.missedRelease, null);
    f.server.advance(60_000);
    assert.equal((await f.check()).missedRelease, localDay);

    // Wake and complete login on the same tab; no intervening search-ready proof existed.
    f.server.advance(5 * 60_000);
    f.chrome.tabs.get(11).url = search;
    for (let i = 0; i < 4 && !f.routeCalls('submit').length; i++) current = await f.check();
    assert.deepEqual(f.routeCalls('prepare').map(({ date, start, end }) => [date, start, end]),
      [[target, period.start, period.end]]);
    assert.equal(f.routeCalls('submit').length, 1);
    assert.equal(current.prepared?.phase, 'submitting');
    assert.match(current.lastAttempt, new RegExp('^' + opening.slice(0, 14)));

    // A disconnected acknowledgement cannot cause a second submit after both components restart.
    await f.server.stop();
    f.server.advance(3 * 60_000);
    f.chrome.reloadWorker();
    await f.server.start();
    current = await f.check();
    assert.equal(current.prepared?.phase, 'check');
    assert.equal(current.missedRelease, localDay);
    assert.equal(f.routeCalls('submit').length, 1);
  });
}

test('dashboard availability preview is exact, read-only, and never calls the job poll', { timeout: 8000 }, async t => {
  let drifted = false;
  const preferredSeat = '001-EG-A09';
  const f = await boot(t, { preferredSeat, onPortal: input => input.kind === 'availability-preview' ? {
    status: 'availability', date: drifted ? '2030-01-08' : input.date,
    start: input.start, end: input.end, seats: [{ seat: preferredSeat, seatType: 'Desk' }],
  } : undefined });
  const query = { date: someDay, ...period };
  await f.server.request('bridge/preview?' + new URLSearchParams(query), 'GET', undefined, 403);
  f.chrome.requests.length = 0;
  const out = await f.chrome.dashboardEvent('preview', query);
  assert.equal(out.ok, true, out.message);
  assert.equal(out.requestId, 'synthetic-preview');
  assert.deepEqual(JSON.parse(JSON.stringify(out.result)), {
    ...query, checkedAt: new Date(f.server.now()).toISOString(), source: 'Book it',
    seats: [{ seat: preferredSeat, seatType: 'Desk' }],
  });
  assert.deepEqual(f.chrome.requests, ['/api/bridge/preview']);
  assert.ok(f.chrome.calls.every(call => !bookingActions.has(call.kind)));
  let snapshot = await f.server.request('state');
  assert.equal(snapshot.status.busy, false);
  assert.equal(snapshot.status.lastAttempt, null);
  assert.equal(snapshot.status.prepared, null);
  assert.deepEqual(snapshot.bookings, []);

  drifted = true;
  assert.equal((await f.chrome.dashboardEvent('preview', query)).ok, false, 'Wrong-date results must not be displayed');
  f.chrome.tabs.get(11).url = 'https://login.invalid/mfa';
  assert.equal((await f.chrome.dashboardEvent('preview', query)).ok, false, 'Signed-out availability is unknown');
  assert.ok(f.chrome.calls.every(call => !bookingActions.has(call.kind)));
  snapshot = await f.server.request('state');
  assert.equal(snapshot.status.lastAttempt, null);
});

test('a planned interval beyond established visibility does not produce an availability snapshot', { timeout: 8000 }, async t => {
  const date = '2030-01-13';
  const f = await boot(t, { date });
  const query = { date, ...period };
  const before = f.routeCalls('availability-preview').length;
  const reply = await f.chrome.dashboardEvent('preview', query);
  assert.equal(reply.ok, false);
  assert.match(reply.message, /release|visib/i);
  assert.equal(reply.result, undefined);
  assert.equal(f.routeCalls('availability-preview').length, before);
  assert.ok(f.chrome.calls.every(call => !bookingActions.has(call.kind)));
  const saved = await f.server.request('state');
  assert.deepEqual(saved.settings.profiles[0].overrides[date], [[period.start, period.end]]);
  assert.equal(saved.status.lastAttempt, null);
});
