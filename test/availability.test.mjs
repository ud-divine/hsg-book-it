import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const script = file => readFileSync(new URL('../extension/' + file, import.meta.url), 'utf8');
const portal = new URL('https://businessplatform.unisg.ch/csp?id=wsd_search');
const assistant = new URL('http://127.0.0.1:47229/');
const slot = { date: '2030-01-07', start: '09:00', end: '12:00' };

function storage(values = {}) {
  return {
    get: async keys => Object.fromEntries([keys].flat().map(key => [key, values[key]])),
    set: async updates => Object.assign(values, updates),
  };
}

function portalFixture({ outcome = 'seats' } = {}) {
  const calls = [];
  const clicks = [];
  const selectButtons = 'button, input[type=button], input[type=submit], a, [role=button]';
  const labels = 'label, legend, [aria-label], h1, h2, h3, h4, strong, small, dt, dd, p, span, div, [role=status]';
  const node = (properties = {}) => ({
    getAttribute(name) { return this.attrs?.[name] ?? null; },
    getClientRects: () => [1], closest: () => null, matches: () => false,
    querySelectorAll: () => [], querySelector: () => null,
    click() { clicks.push(this.innerText); assert.fail('Unexpected DOM click: ' + this.innerText); },
    contains(child) {
      while (child) {
        if (child === this) return true;
        child = child.parentElement;
      }
      return false;
    },
    ...properties,
  });
  const root = node();
  let area;
  let heading;
  function show(cards, message = '', reason = '', count = cards.length) {
    const buttons = cards.map(([seat, type]) => {
      const container = node({ innerText: seat + '\nSeats: 1\n' + type + '\nAdd' });
      return node({ innerText: 'Add', parentElement: container,
        closest: selector => selector === '.horizontal-card__container' ? container : null });
    });
    area = node({
      innerText: 'Showing ' + count + ' results ' + message,
      parentElement: root,
      querySelectorAll: selector => selector === selectButtons ? buttons : [],
      querySelector: selector => {
        if (selector === ':scope > .result-records') return node();
        if (selector === '.no-results-pane #noSearchResultsMsg' && reason) return node({ innerText: reason });
        return null;
      },
    });
    buttons.forEach(button => { button.parentElement.parentElement = area; });
    heading = node({ innerText: 'Search results', parentElement: area });
  }
  show([['099-EG-A09', 'Quiet desk']]); // Deliberately stale initial inventory.
  const search = node({
    innerText: 'Search',
    click() {
      clicks.push('Search');
      if (outcome === 'stale') return;
      if (outcome === 'overlap') return show([], 'No results', 'Please note: You have a reservation that overlaps with this date and time.');
      if (outcome === 'blocked') return show([], 'No results', 'Only released dates are visible.');
      if (outcome === 'empty') return show([], 'No results');
      show([['001-EG-A09', 'Quiet desk'], ['002-EG-A09', 'Standing desk'], ['003-EG-A09', 'Quiet desk']],
        '', '', outcome === 'incomplete' ? 4 : 3);
    },
  });
  const timeField = (id, time) => node({
    id,
    querySelector: selector => node({ value: time.split(':')[selector.includes('Hour') ? 0 : 1] }),
  });
  const fields = new Map([
    ['#triggerSearch', search],
    ['#sp_formfield_start_time', node({ id: 'sp_formfield_start_time', value: slot.date, attrs: { 'aria-label': slot.date } })],
    ['#s2id_typeSelector .select2-chosen', node({ value: 'Reserve a Study Space' })],
    ['#s2id_s2-building-picker-input .select2-chosen', node({ value: 'A 09 Bibliothek/Audimax' })],
    ['#startTime', timeField('startTime', slot.start)],
    ['#endTime', timeField('endTime', slot.end)],
  ]);
  let listener;
  let elapsed = 0;
  const context = createContext({
    document: {
      body: root,
      getElementById: id => fields.get('#' + id) ?? null,
      querySelector: selector => fields.get(selector) ?? null,
      querySelectorAll: selector => selector === labels ? [heading] : selector === selectButtons ? [search] : [],
    },
    Date: class extends Date { static now() { return Date.parse('2030-01-07T07:00:00Z') + elapsed; } },
    Intl, URL, location: portal, getComputedStyle: () => ({ visibility: 'visible' }),
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout(callback, ms) { elapsed += ms; queueMicrotask(callback); },
    chrome: { runtime: { id: 'test', onMessage: { addListener: handler => { listener = handler; } } } },
  });
  runInContext(script('seat-preferences.js'), context);
  runInContext(script('portal.js'), context);
  return {
    calls, clicks,
    send(message) {
      calls.push(message.kind);
      assert.ok(['search-ready', 'availability-preview'].includes(message.kind), 'No booking handler can be sent');
      return new Promise(resolve => { if (!listener(message, { id: 'test' }, resolve)) resolve(null); });
    },
  };
}

function harness(options = {}) {
  const { outcome, tracking, pending, authOk = true, hold = false, responseVersion = 5, ready = true,
    ownedRole = 'search', preferences = { seats: ['001-EG-A09', '002-EG-A09'], fallback: false, excludedTypes: ['Standing desk'] },
    } = options;
  const fakePortal = portalFixture({ outcome });
  const requests = [];
  const events = [];
  const contentHandlers = new Map();
  const listener = { addListener() {} };
  let workerListener;
  const chrome = {
    alarms: { get: async () => ({}), onAlarm: listener },
    notifications: { onClicked: listener },
    runtime: {
      id: 'test', getURL: file => 'chrome-extension://test/' + file,
      onInstalled: listener, onStartup: listener,
      onMessage: { addListener: handler => { workerListener = handler; } },
    },
    storage: { local: storage(), session: storage({ owned: { id: 4, role: ownedRole } }) },
    tabs: {
      get: async () => ({ id: 4, url: portal.href, status: ready ? 'complete' : 'loading' }),
      onUpdated: listener,
      sendMessage: async (_id, message) => fakePortal.send(message),
      create: async () => assert.fail('Preview must not create a tab'),
      update: async () => assert.fail('Preview must not navigate a tab'),
    },
  };
  const privateStorage = storage({ token: 'test-only', pairingVersion: 5, tracking, pending });
  const context = createContext({
    chrome, privateStorage, console: { warn() {} }, URL, URLSearchParams, AbortSignal,
    setTimeout, clearTimeout, setInterval, clearInterval,
    migratePrivateStorage: async () => {},
    fetch: async (input, request) => {
      const url = new URL(input);
      requests.push({ pathname: url.pathname, method: request.method, date: url.searchParams.get('date'),
        start: url.searchParams.get('start'), end: url.searchParams.get('end') });
      assert.equal(url.origin, assistant.origin);
      assert.equal(url.pathname, '/api/bridge/preview', 'Never call /next or a mutating bridge path');
      assert.equal(request.method, 'GET');
      assert.equal(request.body, undefined);
      assert.equal(request.headers.Authorization, 'Bearer test-only');
      if (!authOk) return { ok: false, status: 403 };
      if (hold) return { ok: false, status: 409, json: async () => ({ error: 'Resolve the current booking first.' }) };
      return { ok: true, json: async () => ({ ok: true, bridgeVersion: responseVersion, preview: { ...slot, ...preferences } }) };
    },
    importScripts(...files) {
      if (files.includes('seat-preferences.js')) runInContext(script('seat-preferences.js'), context);
    },
  });
  runInContext(script('worker.js'), context);
  const send = (message, url = assistant.href) => new Promise(resolve => {
    if (!workerListener(message, { id: 'test', url, frameId: 0 }, resolve)) resolve(null);
  });
  runInContext(script('pair-local.js'), createContext({
    document: {
      addEventListener: (type, handler) => contentHandlers.set(type, handler),
      dispatchEvent: event => events.push(event), documentElement: { dataset: {} },
    },
    location: assistant,
    CustomEvent: class { constructor(type, { detail }) { Object.assign(this, { type, detail }); } },
    chrome: { runtime: { sendMessage: send, getManifest: () => ({ version: 'test' }) } },
  }));
  return {
    requests, ...fakePortal, send,
    async preview(overrides) {
      await contentHandlers.get('hsg-book-it-preview')({ detail: { requestId: 'preview-1', ...slot, ...overrides } });
      return JSON.parse(JSON.stringify(events.at(-1)));
    },
  };
}

test('actual dashboard, worker and portal preview only click Search and return verified eligible seats', async () => {
  const app = harness();
  const event = await app.preview({ token: 'ignore', fallback: true, seats: ['003-EG-A09'] });
  assert.equal(event.type, 'hsg-book-it-preview-result');
  assert.equal(event.detail.requestId, 'preview-1');
  assert.equal(event.detail.ok, true, event.detail.message);
  assert.deepEqual(event.detail.result, { ...slot, checkedAt: event.detail.result.checkedAt, source: 'Book it',
    seats: [{ seat: '001-EG-A09', seatType: 'Quiet desk' }] });
  assert.ok(Number.isFinite(Date.parse(event.detail.result.checkedAt)));
  assert.deepEqual(app.calls, ['search-ready', 'availability-preview']);
  assert.deepEqual(app.clicks, ['Search']);
  assert.deepEqual(app.requests, [{ pathname: '/api/bridge/preview', method: 'GET', ...slot }]);
});

test('only fresh empty results or verified seat exclusion can produce no eligible seats', async () => {
  for (const app of [harness({ outcome: 'empty' }), harness({ preferences: { seats: [], fallback: false, excludedTypes: [] } })]) {
    const { detail } = await app.preview();
    assert.equal(detail.ok, true, detail.message);
    assert.deepEqual(detail.result.seats, []);
    assert.deepEqual(app.clicks, ['Search']);
  }
  for (const outcome of ['overlap', 'stale', 'incomplete', 'blocked']) {
    const app = harness({ outcome });
    const { detail } = await app.preview();
    assert.equal(detail.ok, false, outcome);
    assert.equal(detail.result, undefined, outcome);
    assert.ok(detail.message);
    assert.deepEqual(app.clicks, ['Search']);
  }
});

test('worker blocks unauthorized senders, invalid dates, held or unready tabs, and mixed versions', async () => {
  for (const [options, payload] of [
    [{ tracking: { submitAttempted: true } }], [{ pending: { id: 'old' } }], [{ ready: false }],
    [{ hold: true }], [{ responseVersion: 4 }], [{ authOk: false }], [{ ownedRole: 'prepared' }],
    [{}, { date: '2030-02-31' }], [{}, { end: '11:00' }],
  ]) {
    const app = harness(options);
    assert.equal((await app.preview(payload)).detail.ok, false);
    assert.deepEqual(app.clicks, []);
    assert.ok(!app.calls.includes('availability-preview'));
  }
  const app = harness();
  assert.equal(await app.send({ kind: 'preview-local', ...slot }, assistant.href + 'untrusted'), null);
  assert.deepEqual(app.requests, []);
});
