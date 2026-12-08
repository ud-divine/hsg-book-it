import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { assistant, browser, local, receipt, search } from './matching-integration-fixture.mjs';

const monday = '2030-01-07';
const tuesday = '2030-01-08';
const wednesday = '2030-01-09';
const initialWindow = { date: monday, start: '09:00', end: '13:00' };
const favorite = { seat: '001-01-A09', seatType: 'Desk' };
const alternate = { seat: '002-01-A09', seatType: 'Desk' };
const selected = (request, card) => ({ ...request, ...card, status: 'selected' });
const noSeats = () => ({ status: 'unavailable' });
const extensionSource = file => readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8');
const portalContext = { chrome: { runtime: { onMessage: { addListener() {} } } } };
runInNewContext(extensionSource('seat-preferences.js'), portalContext);
// Expose only the real card selector from the closure; no live browser DOM is used.
runInNewContext(extensionSource('portal.js').replace(/\}\)\(\);\s*$/, 'globalThis.selectFixtureCard = chooseCard; })();'), portalContext);
function selectAvailable(request, cards) {
  const card = portalContext.selectFixtureCard({ cards }, request.seats, request.excludedTypes, request.fallback);
  return card ? selected(request, card) : noSeats();
}

function dashboardView(snapshot) {
  const element = () => ({
    value: '', dataset: {}, classList: { toggle() {} }, addEventListener() {}, replaceChildren() {},
  });
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  runInNewContext(readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8') + `
    state = snapshot;
    $("search-date").value = '2030-01-07';
    renderWindowSearch();
    $("search-window").value = '09:00/13:00';
    renderWindowSearch();
    renderLiveStatus(state.status, true);
  `, {
    document: { getElementById: get, createElement: element },
    fetch: () => new Promise(() => {}), setInterval() {}, snapshot,
  });
  return get;
}

async function fixture(t, { configure = () => {}, available = noSeats, beforePair } = {}) {
  const server = await assistant(t);
  await server.start();
  const { settings } = await server.request('state');
  settings.mode = 'hsg';
  const profile = settings.profiles[0];
  Object.assign(profile, {
    seats: [favorite.seat],
    fallback: false,
    minMinutes: 60,
    weekly: { mon: [['10:00', '14:00']], tue: [['09:00', '13:00']], wed: [['09:00', '13:00']] },
    overrides: { [monday]: [['09:00', '13:00']], [tuesday]: [] },
  });
  configure(profile, settings);
  const { status } = await server.request('settings', 'PUT', settings);
  if (beforePair) await beforePair(server);
  const chrome = browser(server, input => input.kind === 'prepare' ? available(input) : undefined);
  chrome.nextTab = search;
  chrome.ready = true;
  assert.equal((await chrome.message({ kind: 'pair', token: status.bridgeCode })).ok, true);
  assert.equal((await chrome.message({ kind: 'open' })).ok, true);
  async function checkUntilSettled(limit = 18) {
    for (let count = 0; count < limit; count++) {
      await chrome.message({ kind: 'check' });
      const state = await server.request('state');
      if (!state.status.busy) return state;
    }
    assert.fail('The finite search did not stop');
  }
  const calls = () => chrome.calls.filter(call => call.kind === 'prepare');
  const windows = () => calls().map(({ date, start, end }) => [date, start, end]);
  async function bridge(path, input) {
    const result = await server.bridge(local + '/api/bridge/' + path, {
      method: input ? 'POST' : 'GET',
      body: input ? JSON.stringify(input) : undefined,
      headers: {
        Authorization: 'Bearer ' + status.bridgeCode,
        ...(input ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    assert.equal(result.status, 200, path);
    return result.json();
  }
  return { server, chrome, settings, profile, status, checkUntilSettled, calls, windows, bridge };
}

test('date-scoped scan uses an effective override and never switches days', { timeout: 8000 }, async t => {
  const f = await fixture(t, {
    available: request => (
      request.start === '09:15' && request.end === '12:15' ? selected(request, favorite) : noSeats()
    ),
  });
  assert.deepEqual(f.status.searchWindows[monday], [['09:00', '13:00']]);
  assert.deepEqual(f.status.searchWindows[tuesday], []);
  assert.deepEqual(f.status.searchWindows[wednesday], [['09:00', '13:00']]);

  const invalid = [
    { date: monday, start: '10:00', end: '14:00' }, // Replaced weekly window.
    { ...initialWindow, start: '09:05' },
    { ...initialWindow, end: '08:00' },
    { ...initialWindow, date: '2030-02-31' },
    { date: tuesday, start: '09:00', end: '13:00' }, // Empty override.
    { date: monday, start: '09:00' },
    { start: '09:00', end: '13:00' },
  ];
  for (const window of invalid) await f.server.request('scan', 'POST', window, 400);
  await f.chrome.message({ kind: 'check' });
  assert.deepEqual(f.calls(), []);

  await f.server.request('scan', 'POST', initialWindow);
  const found = await f.checkUntilSettled();
  assert.deepEqual(f.windows(), [
    ['09:00', '13:00'], ['09:00', '12:45'], ['09:15', '13:00'],
    ['09:00', '12:30'], ['09:15', '12:45'], ['09:30', '13:00'],
    ['09:00', '12:15'], ['09:15', '12:30'], ['09:30', '12:45'], ['09:45', '13:00'],
    ['09:00', '12:00'], ['09:15', '12:15'],
  ].map(([start, end]) => [monday, start, end]));
  assert.equal(found.status.prepared?.start, '09:15');
  assert.equal(found.status.prepared?.end, '12:15');
  assert.equal(found.status.prepared?.seat, favorite.seat);
  assert.equal(found.status.prepared?.phase, 'manual');
  assert.ok(!f.chrome.calls.some(call => call.kind === 'submit'));
});

test('an allowed full alternate beats a shorter favorite', { timeout: 8000 }, async t => {
  const f = await fixture(t, {
    configure: profile => { profile.fallback = true; },
    available: request => selectAvailable(request, request.start === initialWindow.start && request.end === initialWindow.end
      ? [alternate] : [favorite]),
  });
  await f.server.request('scan', 'POST', initialWindow);
  const found = await f.checkUntilSettled();
  assert.deepEqual(f.windows(), [[monday, '09:00', '13:00']]);
  assert.equal(f.calls()[0].fallback, true);
  assert.deepEqual(f.calls()[0].seats, [favorite.seat]);
  assert.equal(found.status.prepared?.seat, alternate.seat);
});

test('actual portal selector ranks preferred seats and requires explicit fallback', () => {
  const denied = { seats: [], excludedTypes: [], fallback: false };
  assert.equal(selectAvailable(denied, [alternate]).status, 'unavailable');
  const favoriteFirst = { seats: [favorite.seat, alternate.seat], excludedTypes: [], fallback: true };
  assert.equal(selectAvailable(favoriteFirst, [alternate, favorite]).seat, favorite.seat);
  assert.equal(selectAvailable({ ...favoriteFirst, excludedTypes: ['Desk'] }, [favorite, alternate]).status, 'unavailable');
  assert.equal(selectAvailable({ ...denied, fallback: true }, [alternate]).seat, alternate.seat);
});

test('any known HSG booking blocks overlapping time, even from another profile', { timeout: 8000 }, async t => {
  const f = await fixture(t, {
    configure: (profile, settings) => {
      settings.profiles.push({ ...profile, id: 'other', name: 'Other test profile' });
    },
    available: request => selected(request, favorite),
  });
  f.settings.activeProfileId = 'other';
  await f.server.request('settings', 'PUT', f.settings);
  await f.server.request('record', 'POST', { date: monday, start: '09:00', end: '11:00', seat: alternate.seat });
  f.settings.activeProfileId = f.profile.id;
  await f.server.request('settings', 'PUT', f.settings);
  await f.server.request('scan', 'POST', initialWindow);
  const found = await f.checkUntilSettled();
  assert.deepEqual(f.windows(), [[monday, '11:00', '13:00']]);
  assert.equal(found.status.prepared?.start, '11:00');
  assert.ok(!f.chrome.calls.some(call => ['submit', 'cancel'].includes(call.kind)));
  assert.deepEqual(found.bookings, [], 'Other profile’s booking remains attributed to that profile');
});

test('fallback denied by final server check, even when preferred seats are empty', { timeout: 8000 }, async t => {
  const f = await fixture(t);
  await f.server.request('scan', 'POST', initialWindow);
  const lease = await f.bridge('next?version=3&seatTypes=2&portal=ready');
  assert.deepEqual(lease.job?.seats, [favorite.seat]);
  assert.equal(lease.job?.fallback, false);
  f.profile.seats = [];
  await f.server.request('settings', 'PUT', f.settings);
  const result = await f.bridge('result', { id: lease.job.id, status: 'prepared', ...alternate });
  assert.equal(result.rejected, true);
  assert.equal((await f.server.request('state')).status.prepared, null);
  await f.server.request('scan', 'POST', initialWindow, 400);
  assert.equal((await f.bridge('next?version=3&seatTypes=2&portal=ready')).job, null);
});

test('confirmed local bookings enforce account-wide eight-hour and three-slot caps', { timeout: 8000 }, async t => {
  const f = await fixture(t, {
    configure: (profile, settings) => {
      settings.profiles.push({ ...profile, id: 'other', name: 'Other test profile' });
    },
  });
  f.settings.activeProfileId = 'other';
  await f.server.request('settings', 'PUT', f.settings);
  for (const [date, start, end] of [
    [monday, '00:00', '08:00'],
    [wednesday, '00:00', '01:00'], [wednesday, '02:00', '03:00'], [wednesday, '04:00', '05:00'],
  ]) {
    await f.server.request('record', 'POST', { date, start, end, seat: alternate.seat });
  }
  f.settings.activeProfileId = f.profile.id;
  await f.server.request('settings', 'PUT', f.settings);
  for (const date of [monday, wednesday]) {
    const result = await f.server.request('scan', 'POST', { ...initialWindow, date });
    assert.equal(result.status.busy, false);
    await f.server.request('record', 'POST', { ...initialWindow, date, seat: favorite.seat }, 400);
  }
  await f.chrome.message({ kind: 'check' });
  assert.deepEqual(f.calls(), []);
});

test('a confirmed partial booking never triggers automatic seat changes; explicit remainder is review-only', { timeout: 8000 }, async t => {
  let secondPartWorks = false;
  const f = await fixture(t, {
    configure: (profile, settings) => {
      settings.releaseVerified = true;
      settings.libraryAutomationAllowed = true;
      profile.autoSubmit = true;
      profile.minMinutes = 45;
      profile.weekly = {};
      profile.overrides = { [monday]: [['09:00', '13:00']] };
    },
    beforePair: server => server.request('scan', 'POST', initialWindow),
    available: request => {
      if (request.start === '09:00' && request.end === '12:00') return selected(request, favorite);
      if (secondPartWorks && request.start === '12:00' && request.end === '12:45') return selected(request, favorite);
      return noSeats();
    },
  });
  await f.checkUntilSettled();
  assert.equal(f.chrome.calls.filter(call => call.kind === 'submit').length, 1);
  f.chrome.tabs.get(11).url = receipt;
  await f.chrome.message({ kind: 'check' });
  await f.chrome.message({ kind: 'check' });
  const confirmed = await f.server.request('state');
  assert.deepEqual(confirmed.bookings.map(({ date, start, end }) => [date, start, end]), [[monday, '09:00', '12:00']]);
  const attempts = f.calls().length;

  // Cross both the old 1-minute continuation delay and periodic automatic scanning.
  f.server.advance(16 * 60_000);
  await new Promise(resolve => setTimeout(resolve, 65));
  await f.chrome.message({ kind: 'check' });
  await f.chrome.message({ kind: 'check' });
  assert.equal(f.calls().length, attempts, 'No automatic second part should be searched');

  await f.server.request('scan', 'POST', initialWindow);
  const failed = await f.checkUntilSettled();
  assert.equal(failed.bookings.length, 1, 'Failure leaves the confirmed first part intact');
  assert.equal(failed.status.prepared, null);
  assert.deepEqual(failed.status.searchCoverage[monday], [
    { confirmed: [['09:00', '12:00']], remaining: [['12:00', '13:00']] },
  ]);
  const failedView = dashboardView(failed);
  assert.equal(failedView('window-coverage').hidden, false);
  assert.equal(failedView('window-coverage').textContent,
    'Confirmed in local journal: 09:00–12:00. Uncovered: 12:00–13:00.');
  assert.equal(failedView('find-window').disabled, false, 'The uncovered part is still searchable');
  assert.deepEqual(f.windows().slice(attempts), [
    [monday, '12:00', '13:00'], [monday, '12:00', '12:45'],
  ]);

  secondPartWorks = true;
  await f.server.request('scan', 'POST', initialWindow);
  const manual = await f.checkUntilSettled();
  assert.equal(manual.status.prepared?.phase, 'manual');
  assert.equal(manual.status.prepared?.start, '12:00');
  assert.equal(manual.status.prepared?.end, '12:45');
  assert.deepEqual(manual.status.prepared?.remainingGaps, [['12:45', '13:00']]);
  const manualView = dashboardView(manual);
  assert.equal(manualView('prepared-remaining').hidden, false);
  assert.match(manualView('prepared-remaining').textContent, /Review only.*12:45–13:00/);
  await f.bridge('next?version=3&seatTypes=2&portal=ready');
  assert.equal((await f.bridge('submit', manual.status.prepared)).allowed, false);
  assert.equal(f.chrome.calls.filter(call => call.kind === 'submit').length, 1);
  assert.equal(manual.bookings.length, 1);
});
