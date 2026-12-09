import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const worker = readFileSync(new URL('../extension/worker.js', import.meta.url), 'utf8');
const searchUrl = 'https://businessplatform.unisg.ch/csp?id=wsd_search';
const detailsUrl = 'https://businessplatform.unisg.ch/csp?id=wsd_reservation';
const receiptUrl = 'https://businessplatform.unisg.ch/csp?id=wsd_reservation_summary';
const popup = 'chrome-extension://test/popup.html';
const dashboard = 'http://localhost:47229/';

function harness(options = {}) {
  const url = Object.hasOwn(options, 'url') ? options.url : searchUrl;
  const role = options.role ?? 'search';
  const api = { portal: options.portal ?? 'ready', transport: 0, version: 5, reply: {}, calls: [] };
  const tracking = options.tracking;
  const storage = (values = {}) => ({
    values,
    get: async keys => Object.fromEntries([keys].flat().map(key => [key, values[key]])),
    set: async updates => Object.assign(values, updates),
    remove: async keys => [keys].flat().forEach(key => delete values[key]),
  });
  const local = storage({ paired: true });
  const session = storage({ owned: { id: 7, role } });
  const privateStorage = storage({ token: 'test-not-a-secret-123', pairingVersion: 5, tracking });
  const tab = { id: 7, windowId: 2, url, status: 'complete' };
  const listener = { addListener() {} };
  let action;
  const chrome = {
    alarms: { get: async () => ({}), onAlarm: listener },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    notifications: {
      create: async () => api.calls.push('notification'),
      clear: async () => {}, onClicked: listener,
    },
    runtime: {
      id: 'test', getURL: file => 'chrome-extension://test/' + file,
      onInstalled: listener, onStartup: listener,
      onMessage: { addListener: handler => { action = handler; } },
    },
    storage: { local, session },
    tabs: {
      onUpdated: listener,
      get: async () => tab,
      create: async input => {
        api.calls.push(['create', input]);
        return { id: 8, windowId: 2, ...input };
      },
      update: async (id, input) => { api.calls.push(['update', id, input]); return Object.assign(tab, input); },
      query: async () => [tab],
      sendMessage: async (id, message) => {
        api.calls.push(['portal', id, message.kind]);
        if (message.kind === 'search-ready') return { status: api.portal };
        return { status: 'unavailable' };
      },
    },
    windows: { update: async () => {} },
  };
  const fetch = async input => {
    const { pathname, searchParams } = new URL(input);
    const path = pathname.split('/').at(-1);
    api.calls.push([path, searchParams.get('portal')]);
    if (api.transport === -1) throw new Error('offline');
    if (api.transport) return { ok: false, status: api.transport };
    return { ok: true, json: async () => ({ ok: true, bridgeVersion: api.version, ...api.reply }) };
  };
  runInNewContext(worker, {
    chrome, fetch, privateStorage, importScripts() {}, migratePrivateStorage: async () => {},
    console, URL, AbortSignal, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  api.tab = tab;
  api.local = local.values;
  api.private = privateStorage.values;
  api.send = (kind, from = popup) => new Promise(resolve => {
    const active = action({ kind, token: privateStorage.values.token }, { id: 'test', url: from, frameId: 0 }, resolve);
    if (!active) resolve(null);
  });
  return api;
}

test('login keeps check-ins alive without claiming a job, reminds once, then resumes using the verified form', async () => {
  const browser = harness({ url: undefined, role: 'login' });
  for (let minute = 0; minute < 4; minute++) await browser.send('check');
  assert.deepEqual(browser.calls.filter(call => call[0] === 'next'), Array(4).fill(['next', 'login']));
  assert.equal(browser.calls.filter(call => call === 'notification').length, 1);
  assert.equal(browser.calls.some(call => call[0] === 'portal'), false);
  browser.tab.url = searchUrl;
  browser.portal = 'loading';
  await browser.send('check');
  assert.deepEqual(browser.calls.filter(call => call[0] === 'next').at(-1), ['next', 'unchecked']);
  browser.portal = 'ready';
  browser.reply = { job: { id: 'test-search' } };
  await browser.send('check');
  assert.deepEqual(browser.calls.filter(call => call[0] === 'next').at(-1), ['next', 'ready']);
  assert.ok(browser.calls.some(call => call[0] === 'portal' && call[2] === 'prepare'));
});

test('dashboard and popup focus the same owned tab without navigating it', async () => {
  const browser = harness({ url: receiptUrl, role: 'prepared' });
  assert.equal((await browser.send('open-local', dashboard))?.ok, true);
  assert.equal((await browser.send('open'))?.ok, true);
  const updates = browser.calls.filter(call => call[0] === 'update');
  assert.deepEqual(updates.map(call => [call[1], call[2].active, call[2].url]), [
    [7, true, undefined], [7, true, undefined],
  ]);
  assert.equal(await browser.send('open-local', dashboard + 'untrusted'), null);
});

test('local outage and rejected pairing are distinct and a successful check clears both', async () => {
  const browser = harness();
  for (const [transport, status] of [[-1, 'offline'], [403, 'rejected']]) {
    browser.transport = transport;
    await browser.send('check');
    assert.equal(browser.local.connection.status, status);
  }
  browser.transport = 0;
  await browser.send('check');
  assert.equal(browser.local.connection.status, 'ready');
});

test('an unchecked portal never submits, but a durable receipt can still be reconciled', async () => {
  const browser = harness({ url: receiptUrl, role: 'prepared', tracking: { id: 'job', proof: { id: 'job' } } });
  browser.reply = { hold: true, autoSubmit: true, submissionPhase: 'submitting' };
  await browser.send('check');
  assert.ok(browser.calls.some(call => call[0] === 'confirmed'));
  assert.equal(browser.calls.some(call => call[0] === 'submit'), false);
  assert.equal(browser.private.tracking, undefined);
});

test('an uncertain submit never gets another submit or a navigation on check/open', async () => {
  const browser = harness({ url: detailsUrl, role: 'prepared', tracking: { id: 'job' } });
  browser.reply = { hold: true, autoSubmit: true, submissionPhase: 'check' };
  await browser.send('check');
  await browser.send('open');
  assert.equal(browser.local.view.status, 'error');
  assert.equal(browser.calls.some(call => call[0] === 'submit' || call[2]?.url), false);
});

test('a dismissed slot or recorded receipt returns the owned tab to search only after the hold clears', async () => {
  for (const [url, role, tracking] of [[detailsUrl, 'prepared', { id: 'job' }], [receiptUrl, 'done']]) {
    const browser = harness({ url, role, tracking });
    browser.reply = { hold: true };
    await browser.send('check');
    assert.equal(browser.tab.url, url);
    browser.reply = { hold: false };
    await browser.send('check');
    assert.equal(browser.tab.url, searchUrl);
    await browser.send('check');
    assert.deepEqual(browser.calls.filter(call => call[0] === 'next').at(-1), ['next', 'ready']);
  }
});

test('clearing an uncertain hold leaves the old details tab intact', async () => {
  const browser = harness({ url: detailsUrl, role: 'prepared', tracking: { id: 'job', submitAttempted: true } });
  browser.reply = { hold: false };
  await browser.send('check');
  assert.equal(browser.tab.url, detailsUrl);
  assert.equal(browser.calls.filter(call => call[0] === 'create').length, 1);
  assert.equal(browser.calls.some(call => call[0] === 'submit' || call[0] === 'update'), false);
});

test('an old assistant must not receive a next poll', async () => {
  const browser = harness({ role: 'login', url: undefined });
  browser.version = 4;
  await browser.send('check');
  assert.equal(browser.calls.some(call => call[0] === 'pair'), true);
  assert.equal(browser.calls.some(call => call[0] === 'next'), false);
});

test('the real DOM probe does not treat the search URL alone as ready', async () => {
  const portal = readFileSync(new URL('../extension/portal.js', import.meta.url), 'utf8');
  const fields = new Map();
  let showPassword = false;
  const control = extra => ({ getClientRects: () => [1], closest: () => null, ...extra });
  const document = {
    querySelector: key => fields.get(key),
    querySelectorAll: selector => selector === 'input[type=password]' && showPassword ? [control()] : [],
  };
  let listener;
  runInNewContext(portal, {
    document, URL, location: new URL(searchUrl), getComputedStyle: () => ({ visibility: 'visible' }),
    chrome: { runtime: { id: 'test', onMessage: { addListener: handler => { listener = handler; } } } },
  });
  const probe = async () => (await new Promise(resolve => listener({ kind: 'search-ready' }, { id: 'test' }, resolve))).status;
  assert.equal(await probe(), 'loading');
  showPassword = true;
  assert.equal(await probe(), 'login');
  showPassword = false;
  for (const selector of ['#triggerSearch', '#sp_formfield_start_time', '#s2id_typeSelector .select2-chosen',
    '#s2id_s2-building-picker-input .select2-chosen']) fields.set(selector, control());
  for (const id of ['startTime', 'endTime']) fields.set('#' + id, control({ id, querySelector: () => control() }));
  assert.equal(await probe(), 'ready');
});

test('dashboard content script forwards open without passing a token', async () => {
  const script = readFileSync(new URL('../extension/pair-local.js', import.meta.url), 'utf8');
  const handlers = new Map();
  const sent = [];
  const events = [];
  runInNewContext(script, {
    location: new URL(dashboard),
    CustomEvent: class {
      constructor(type, { detail }) { this.type = type; this.detail = detail; }
    },
    document: {
      addEventListener: (type, handler) => handlers.set(type, handler),
      dispatchEvent: event => events.push(event),
      documentElement: { dataset: {} },
    },
    chrome: { runtime: {
      sendMessage: async input => { sent.push(input); return { ok: true }; },
      getManifest: () => ({ version: 'test' }),
    } },
  });
  await handlers.get('hsg-book-it-open')({ detail: { requestId: 'one', token: 'ignore' } });
  assert.deepEqual(sent.map(input => Object.keys(input)), [['kind'], ['kind']]);
  assert.equal(sent[1].kind, 'open-local');
  assert.equal(events[0].type, 'hsg-book-it-open-result');
  assert.equal(events[0].detail.requestId, 'one');
  assert.equal(events[0].detail.ok, true);
});
