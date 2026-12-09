import assert from 'node:assert/strict';
import test from 'node:test';
import { installWorker, PORTAL_URL, STATE_KEY } from '../extension-app/worker.mjs';

const root = 'chrome-extension://fixture/';
const app = root + 'index.html';
const sender = { id: 'fixture', url: app, frameId: 0, tab: { id: 100 } };

const NOW = Date.parse('2030-01-07T07:00:00Z'); // Monday 08:00 in Zurich
const defaultPortal = message => message.kind === 'search-ready'
  ? { status: 'ready' }
  : { status: 'availability-snapshot', coverage: 'complete', date: message.date, start: message.start,
    end: message.end, seats: [{ seat: '006-EG-A09', seatType: 'Desk' }] };

function mockChrome(workerOptions = {}) {
  const tabList = new Map();
  const created = [];
  const focused = [];
  const values = {};
  const session = {};
  let writes = 0;
  const store = container => ({
    get: async key => ({ [key]: structuredClone(container[key]) }),
    set: async patch => { Object.assign(container, structuredClone(patch)); },
  });
  let clicked;
  let received;
  const listeners = { updated: [], removed: [] };
  const broadcasts = [];
  const portal = { inFlight: 0, maxInFlight: 0, searches: [], handler: null };
  const local = store(values);
  const chrome = {
    action: { onClicked: { addListener: callback => { clicked = callback; } } },
    runtime: { id: 'fixture', getURL: path => root + path,
      onMessage: { addListener: callback => { received = callback; } },
      sendMessage: async message => { broadcasts.push(message); throw new Error('Receiving end does not exist.'); } },
    storage: { local: { get: local.get, set: async patch => { await local.set(patch); writes++; } }, session: store(session) },
    tabs: {
      query: async () => [...tabList.values()],
      create: async ({ url, active }) => {
        const id = created.length + 1;
        // Chrome exposes the extension's own URL, not the external portal URL.
        const tab = { id, windowId: 1, ...(url.startsWith(root) && { url }) };
        tabList.set(id, tab);
        created.push({ id, url, active });
        return tab;
      },
      get: async id => {
        if (!tabList.has(id)) throw new Error('No tab with that id.');
        return tabList.get(id);
      },
      onUpdated: { addListener: callback => listeners.updated.push(callback) },
      onRemoved: { addListener: callback => listeners.removed.push(callback) },
      sendMessage: async (id, message) => {
        portal.inFlight++;
        portal.maxInFlight = Math.max(portal.maxInFlight, portal.inFlight);
        try {
          await new Promise(resolve => setTimeout(resolve, 2));
          if (message.kind === 'availability-snapshot') portal.searches.push(message);
          return await (portal.handler ?? defaultPortal)(message);
        } finally { portal.inFlight--; }
      },
      update: async (id, { active }) => {
        const tab = tabList.get(id);
        if (!tab) throw new Error('No tab with that id.');
        assert.equal(active, true);
        focused.push(id);
        return tab;
      },
    },
    windows: { update: async (id, { focused }) => { assert.equal(id, 1); assert.equal(focused, true); } },
  };
  installWorker(chrome, { now: () => NOW, probeDelay: 0, maxProbes: 3, ...workerOptions });
  return { chrome, tabList, created, focused, values, writes: () => writes, session, listeners, broadcasts, portal,
    click: () => clicked(), send: (message, from = sender) => new Promise(reply => received(message, from, reply)) };
}

test('uses one app tab even across overlapping toolbar clicks and worker restart', async () => {
  const mock = mockChrome();
  await Promise.all([mock.click(), mock.click()]);
  assert.deepEqual(mock.created.map(tab => tab.url), [app]);
  assert.deepEqual(mock.focused, [1]);
  installWorker(mock.chrome);
  await mock.click();
  assert.deepEqual(mock.focused, [1, 1]);
  mock.tabList.set(1, { id: 1, windowId: 1 });
  await mock.click();
  assert.deepEqual(mock.created.map(tab => tab.url), [app, app]);
  mock.tabList.delete(2);
  await mock.click();
  assert.deepEqual(mock.created.map(tab => tab.url), [app, app, app]);
});

test('rejects wrong sender contexts and unknown actions without storage or tabs', async () => {
  const mock = mockChrome();
  for (const from of [{ ...sender, id: 'other' }, { ...sender, url: root + 'worker.mjs?next=index.html' },
    { ...sender, frameId: 1 }, { ...sender, frameId: undefined }, { ...sender, tab: undefined }]) {
    assert.equal((await mock.send({ type: 'open-portal' }, from)).ok, false);
  }
  assert.equal((await mock.send({ type: 'book' })).ok, false);
  assert.equal((await mock.send(null)).ok, false);
  assert.deepEqual(mock.created, []);
  assert.equal(mock.writes(), 0);
});

test('opens only the fixed portal manually, then refocuses its tab across worker restart', async () => {
  const mock = mockChrome();
  await mock.send({ type: 'read' });
  assert.deepEqual(mock.created, []);
  await Promise.all([mock.send({ type: 'open-portal', url: 'https://example.invalid/' }), mock.send({ type: 'open-portal' })]);
  assert.deepEqual(mock.created.map(tab => tab.url), [PORTAL_URL]);
  assert.deepEqual(mock.focused, [1]);
  installWorker(mock.chrome);
  assert.equal((await mock.send({ type: 'open-portal' })).ok, true);
  assert.deepEqual(mock.focused, [1, 1]);
  mock.tabList.delete(1);
  await mock.send({ type: 'open-portal' });
  assert.deepEqual(mock.created.map(tab => tab.url), [PORTAL_URL, PORTAL_URL]);
});

test('previews without writing, aborts malformed imports and makes one atomic import write', async () => {
  const mock = mockChrome();
  const name = { ...((await mock.send({ type: 'read' })).state.profiles[0]), name: 'Fixture' };
  const legacy = { settings: { profiles: [name], activeProfileId: name.id }, bookings: [] };
  const invalid = { ...legacy, bookings: [{ source: 'hsg' }] };
  assert.deepEqual(await mock.send({ type: 'preview-import', legacy }),
    { ok: true, counts: { profiles: 1, bookings: 0, overrides: 0, windows: 0 } });
  assert.equal((await mock.send({ type: 'import', legacy: invalid })).ok, false);
  assert.equal(mock.writes(), 0);
  const results = await Promise.all([mock.send({ type: 'import', legacy }), mock.send({ type: 'import', legacy })]);
  assert.deepEqual(results.map(result => result.ok), [true, false]);
  assert.equal(mock.writes(), 1);
  assert.match((await mock.send({ type: 'preview-import', legacy })).error, /already imported/);
  installWorker(mock.chrome);
  assert.equal((await mock.send({ type: 'read' })).state.profiles[0].name, 'Fixture');
  assert.equal(mock.writes(), 1);
});

test('serializes edits, rejects a stale whole-profile submission, and keeps stored data on errors', async () => {
  const mock = mockChrome();
  const baseProfile = (await mock.send({ type: 'read' })).state.profiles[0];
  const save = name => ({ type: 'save-profile', baseProfile, profile: { ...baseProfile, name } });
  const results = await Promise.all([mock.send(save('First')), mock.send(save('Second'))]);
  assert.deepEqual(results.map(result => result.ok), [true, false]);
  assert.equal(mock.values[STATE_KEY].profiles[0].name, 'First');
  assert.equal(mock.writes(), 1);
  const legacy = { settings: { profiles: [baseProfile], activeProfileId: baseProfile.id }, bookings: [] };
  assert.match((await mock.send({ type: 'preview-import', legacy })).error, /before you add or change/);

  const before = structuredClone(mock.values[STATE_KEY]);
  mock.chrome.storage.local.set = async () => { throw new Error('Sensitive storage error'); };
  const failed = await mock.send({ type: 'create-profile', name: 'Another' });
  assert.equal(failed.ok, false);
  assert.doesNotMatch(failed.error, /Sensitive/);
  assert.deepEqual(mock.values[STATE_KEY], before);

  mock.values[STATE_KEY].version = 2;
  const wrongVersion = await mock.send({ type: 'create-profile', name: 'Another' });
  assert.equal(wrongVersion.ok, false);
  assert.match(wrongVersion.error, /Unsupported/);
  assert.equal(mock.values[STATE_KEY].version, 2);
});

const slice = (extra = {}) => ({ type: 'check-slice', date: '2030-01-07', start: '09:00', end: '10:00', ...extra });
const ownPortal = (mock, extra = {}) => {
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'complete', url: PORTAL_URL, active: false, ...extra });
  mock.session.bookItPortalTab = 7;
};
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('auto checks are refused while the Book it tab is in front; manual ones are not', async () => {
  const mock = mockChrome();
  ownPortal(mock, { active: true });
  const refused = await mock.send(slice({ auto: true }));
  assert.deepEqual([refused.ok, refused.code], [false, 'portal-in-use']);
  assert.equal(mock.portal.searches.length, 0);
  assert.equal((await mock.send(slice())).ok, true);
  ownPortal(mock, { active: false });
  assert.equal((await mock.send(slice({ auto: true, end: '10:15' }))).ok, true);
  ownPortal(mock, { active: true });
  const refusedWindow = await mock.send({ type: 'check-availability', auto: true, date: '2030-01-07', start: '09:00', end: '10:00' });
  assert.equal(refusedWindow.code, 'portal-in-use');
});

test('check-slice validates date, horizon, quarter hours and length', async () => {
  const mock = mockChrome();
  ownPortal(mock);
  for (const bad of [
    { date: '2030-01-06' }, { start: '08:00', end: '09:00' }, { date: '2030-01-13' },
    { start: '09:10' }, { end: '09:00' }, { end: '17:15' }, { end: '09:00', start: '09:00' },
    { date: '2030-02-30' }, { end: '24:00' },
  ]) {
    assert.equal((await mock.send(slice(bad))).ok, false, JSON.stringify(bad));
  }
  assert.equal(mock.portal.searches.length, 0);
  const edge = await mock.send(slice({ date: '2030-01-12', start: '08:00', end: '16:00' }));
  assert.equal(edge.ok, true);
});

test('check-slice returns a verified slice, caches it, and force bypasses the cache', async () => {
  const mock = mockChrome();
  ownPortal(mock);
  const first = await mock.send(slice());
  assert.equal(first.ok, true);
  assert.deepEqual(first.slice, { date: '2030-01-07', start: '09:00', end: '10:00',
    checkedAt: new Date(NOW).toISOString(), coverage: 'complete', seats: [{ seat: '006-EG-A09', seatType: 'Desk' }] });
  assert.equal(first.cached, undefined);
  const second = await mock.send(slice());
  assert.equal(second.cached, true);
  assert.equal(mock.portal.searches.length, 1);
  assert.equal((await mock.send(slice({ force: true }))).cached, undefined);
  assert.equal(mock.portal.searches.length, 2);
  mock.portal.handler = async message => ({ ...(await defaultPortal(message)), end: '11:00' });
  assert.equal((await mock.send(slice({ end: '10:30' }))).ok, false);
});

test('check-slice allows 40 uncached searches per 10 minutes, even across a worker restart', async () => {
  let clock = NOW;
  const mock = mockChrome({ now: () => clock });
  ownPortal(mock);
  for (let i = 0; i < 20; i++) assert.equal((await mock.send(slice({ force: true }))).ok, true);
  installWorker(mock.chrome, { now: () => clock, probeDelay: 0 });
  for (let i = 0; i < 20; i++) assert.equal((await mock.send(slice({ force: true }))).ok, true);
  const limited = await mock.send(slice({ force: true }));
  assert.deepEqual([limited.ok, limited.code], [false, 'rate-limit']);
  assert.equal((await mock.send(slice())).cached, true);
  clock += 10 * 60_000 + 1;
  assert.equal((await mock.send(slice({ force: true }))).ok, true);
});

test('portal searches never overlap', async () => {
  const mock = mockChrome();
  ownPortal(mock);
  const replies = await Promise.all([slice(), slice({ end: '10:15' }), slice({ end: '10:30' })].map(m => mock.send(m)));
  assert.deepEqual(replies.map(reply => reply.ok), [true, true, true]);
  assert.equal(mock.portal.searches.length, 3);
  assert.equal(mock.portal.maxInFlight, 1);
});

test('ensure-portal creates one inactive tab, reuses it, and never focuses', async () => {
  const mock = mockChrome();
  const replies = await Promise.all([mock.send({ type: 'ensure-portal' }), mock.send({ type: 'ensure-portal' })]);
  assert.deepEqual(replies.map(reply => reply.created), [true, false]);
  assert.deepEqual(mock.created, [{ id: 1, url: PORTAL_URL, active: false }]);
  assert.deepEqual(mock.focused, []);
  installWorker(mock.chrome);
  assert.equal((await mock.send({ type: 'ensure-portal' })).created, false);
  mock.tabList.delete(1);
  assert.equal((await mock.send({ type: 'ensure-portal' })).created, true);
  assert.equal(mock.created.length, 2);
});

test('sign-in focuses the app tab once when the portal tab is ready', async () => {
  const mock = mockChrome();
  mock.tabList.set(100, { id: 100, windowId: 1, url: app });
  await mock.send({ type: 'open-portal', purpose: 'sign-in' });
  mock.tabList.set(1, { id: 1, windowId: 1, status: 'complete', url: PORTAL_URL });
  mock.focused.length = 0;
  let ready = false;
  mock.portal.handler = async () => ({ status: ready ? 'ready' : 'login' });
  const update = () => mock.listeners.updated.forEach(fn => fn(1, { status: 'complete' }));
  update();
  await settle();
  assert.deepEqual(mock.focused, []);
  ready = true;
  update();
  await settle();
  update();
  await settle();
  assert.deepEqual(mock.focused, [100]);
});

test('closing the portal tab clears sign-in return and the owned id', async () => {
  const mock = mockChrome();
  await mock.send({ type: 'open-portal', purpose: 'sign-in' });
  mock.listeners.removed.forEach(fn => fn(1));
  await settle();
  assert.equal(mock.session.bookItPortalTab, null);
  assert.equal(mock.session.bookItReturnTarget, null);
  assert.deepEqual(mock.broadcasts, [{ type: 'portal-changed' }]);
});

test('portal-changed is broadcast when the owned tab loads or changes URL, not for others', async () => {
  const mock = mockChrome();
  ownPortal(mock);
  mock.listeners.updated.forEach(fn => fn(7, { status: 'loading' }));
  mock.listeners.updated.forEach(fn => fn(8, { status: 'complete' }));
  await settle();
  assert.deepEqual(mock.broadcasts, []);
  mock.listeners.updated.forEach(fn => fn(7, { status: 'complete' }));
  mock.listeners.updated.forEach(fn => fn(7, { url: 'https://example.invalid/' }));
  await settle();
  assert.equal(mock.broadcasts.length, 2);
});

test('portal error codes and readiness codes pass through to the reply', async () => {
  const mock = mockChrome();
  ownPortal(mock);
  for (const code of ['overlap', 'quota', 'closed', 'time-rejected', 'selection', 'login']) {
    mock.portal.handler = async message => message.kind === 'search-ready'
      ? { status: 'ready' } : { status: 'error', message: `Portal says ${code}.`, code };
    const reply = await mock.send(slice({ force: true }));
    assert.deepEqual([reply.ok, reply.error, reply.code], [false, `Portal says ${code}.`, code]);
  }
  mock.portal.handler = async message => message.kind === 'search-ready'
    ? { status: 'ready' } : { status: 'error', message: 'x', code: 'made-up' };
  assert.equal((await mock.send(slice({ force: true }))).code, undefined);
  mock.portal.handler = async message => ({ status: message.kind === 'search-ready' ? 'login' : 'error' });
  assert.equal((await mock.send(slice({ force: true }))).code, 'login');
  mock.portal.handler = async () => ({ status: 'loading' });
  assert.equal((await mock.send(slice({ force: true }))).code, 'not-ready');
  mock.tabList.delete(7);
  assert.equal((await mock.send(slice({ force: true }))).code, 'not-ready');
});

test('sign-in return is stored only while sign-in is pending, cleared by a plain open, and expires', async () => {
  let clock = NOW;
  const mock = mockChrome({ now: () => clock });
  ownPortal(mock);
  await mock.send({ type: 'open-portal', purpose: 'sign-in' });
  assert.equal(mock.session.bookItReturnTarget, null, 'already signed in: nothing to return from');

  mock.portal.handler = async () => ({ status: 'login' });
  await mock.send({ type: 'open-portal', purpose: 'sign-in' });
  assert.equal(mock.session.bookItReturnTarget?.tab, sender.tab.id);
  await mock.send({ type: 'open-portal' });
  assert.equal(mock.session.bookItReturnTarget, null, 'a plain open clears an old sign-in');

  await mock.send({ type: 'open-portal', purpose: 'sign-in' });
  mock.portal.handler = null;
  clock += 10 * 60_000 + 1;
  mock.focused.length = 0;
  mock.listeners.updated.forEach(fn => fn(7, { status: 'complete' }));
  await settle();
  assert.deepEqual(mock.focused, [], 'an expired sign-in never pulls focus');
  assert.equal(mock.session.bookItReturnTarget, null);
});

test('check-slice counts a search against the limit only when Book it is ready', async () => {
  const mock = mockChrome();
  ownPortal(mock);
  mock.portal.handler = async () => ({ status: 'login' });
  assert.equal((await mock.send(slice({ force: true }))).code, 'login');
  assert.equal(mock.session.bookItSliceRate, undefined);
  mock.portal.handler = null;
  assert.equal((await mock.send(slice({ force: true }))).ok, true);
  assert.equal(mock.session.bookItSliceRate.length, 1);
});
