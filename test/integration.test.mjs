import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { runInNewContext } from 'node:vm';

const script = name => readFileSync(new URL('../extension/' + name, import.meta.url), 'utf8');
const local = 'http://127.0.0.1:47229';
const extension = 'chrome-extension://' + 'a'.repeat(32) + '/';
const search = 'https://businessplatform.unisg.ch/csp?id=wsd_search';
const details = search.replace('wsd_search', 'wsd_reservation');
const receipt = details + '_summary';
const seat = 'T-01-A09';

async function assistant(t) {
  const folder = mkdtempSync(join(tmpdir(), 'book-it-test-'));
  const clockFile = join(folder, 'clock');
  const preload = join(folder, 'clock.cjs');
  let now = Date.parse('2030-01-07T07:00:00Z');
  function updateClock() {
    const next = clockFile + '.next';
    writeFileSync(next, String(now));
    renameSync(next, clockFile);
  }
  updateClock();
  writeFileSync(preload, `
    const { readFileSync } = require('node:fs');
    Date.now = () => Number(readFileSync(process.env.TEST_CLOCK, 'utf8'));
    const interval = setInterval;
    global.setInterval = (callback, time, ...args) => interval(callback, time === 5000 ? 20 : time, ...args);
  `);
  const probe = createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const base = 'http://127.0.0.1:' + port;
  let child;
  async function stop() {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    child = null;
  }
  t.after(async () => {
    await stop();
    rmSync(folder, { recursive: true, force: true });
  });
  async function start() {
    child = spawn(process.execPath, ['--require', preload, 'app.mjs'], {
      cwd: new URL('..', import.meta.url),
      env: { HSG_PORT: String(port), HSG_DATA_DIR: folder, TEST_CLOCK: clockFile },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      child.stdout.once('data', () => {
        child.removeListener('exit', onExit);
        resolve();
      });
      child.once('error', reject);
      child.stderr.on('data', data => t.diagnostic(String(data)));
      function onExit(code) {
        child = null;
        reject(new Error('Local server exited: ' + code));
      }
      child.once('exit', onExit);
    });
  }
  async function request(path, method = 'GET', input) {
    const response = await fetch(base + '/api/' + path, {
      method, body: input && JSON.stringify(input),
      headers: input ? { 'Content-Type': 'application/json' } : {},
    });
    assert.equal(response.status, 200, path);
    return response.json();
  }
  return {
    now: () => now,
    advance(ms) { now += ms; updateClock(); },
    start, stop, request,
    bridge(url, init) {
      assert.ok(url.startsWith(local + '/api/bridge/'), 'Never fetch outside the test bridge');
      return fetch(base + url.slice(local.length), init);
    },
  };
}

function browser(server) {
  const calls = [];
  const requests = [];
  let oldServer = false;
  const tabs = new Map([[10, { id: 10, url: search, status: 'complete', windowId: 1 }]]);
  const active = [];
  const notifications = [];
  const session = {};
  const localState = {};
  const privateState = {};
  let newTabUrl = 'https://login.invalid/mfa';
  let created = 0;
  let probe = 'loading';
  let selected = false;
  const workerOrigin = kind => ({ id: chrome.runtime.id, url: kind === 'popup' ? extension + 'popup.html' : local + '/', frameId: 0 });
  const storage = values => ({
    get: async keys => Object.fromEntries([keys].flat().filter(key => key in values).map(key => [key, structuredClone(values[key])])),
    set: async next => Object.assign(values, structuredClone(next)),
    remove: async keys => { for (const key of [keys].flat()) delete values[key]; },
  });
  const signal = () => ({ addListener(fn) { this.emit = fn; } });
  const chrome = {
    storage: { local: storage(localState), session: storage(session) },
    runtime: {
      id: 'a'.repeat(32), getURL: file => extension + file,
      getManifest: () => ({ version: '0.0-test' }),
      onMessage: signal(), onStartup: signal(), onInstalled: signal(),
      sendMessage: input => message(input, 'dashboard'),
    },
    action: { setBadgeText: async () => {}, setBadgeBackgroundColor: async () => {} },
    alarms: { get: async () => ({}), onAlarm: signal() },
    notifications: { create: async (_, entry) => notifications.push(entry), clear: async () => {}, onClicked: signal() },
    windows: { update: async () => {} },
    tabs: {
      get: async id => { if (!tabs.has(id)) throw new Error('Unknown tab'); return { ...tabs.get(id) }; },
      query: async () => [...tabs.values()].map(tab => ({ ...tab })),
      create: async options => {
        if (options.active) active.push(11 + created);
        const tab = { id: 11 + created++, url: newTabUrl, status: 'complete', windowId: 1 };
        tabs.set(tab.id, tab);
        return { ...tab };
      },
      update: async (id, change) => {
        if (change.active) active.push(id);
        if (change.url) tabs.get(id).url = change.url;
        return { ...tabs.get(id) };
      },
      onUpdated: signal(), onRemoved: signal(),
      sendMessage: async (id, input) => {
        calls.push({ ...input, tabId: id });
        switch (input.kind) {
          case 'search-ready': return { status: probe };
          case 'prepare': return selected ? { ...input, seat, status: 'selected' } : { status: 'unavailable' };
          case 'next': tabs.get(id).url = details; return { status: 'opening' };
          case 'inspect': return { ...input, status: 'prepared' };
          case 'confirmed':
            if (tabs.get(id).url !== receipt || input.ownership !== privateState.tracking?.ownership) return null;
            return { ...input, state: 'confirmed', ok: true, reference: 'WRES0001' };
          case 'submit': throw new Error('Navigation disconnected before an acknowledgement');
          default: throw new Error('Unexpected message: ' + input.kind);
        }
      },
    },
  };
  function message(input, kind = 'popup') {
    return new Promise((resolve, reject) => {
      const accepts = chrome.runtime.onMessage.emit(input, workerOrigin(kind), resolve);
      if (!accepts) reject(new Error('Worker rejected message: ' + input.kind));
    });
  }
  function reloadWorker() {
    runInNewContext(script('worker.js'), {
      chrome, URL, AbortSignal, console, crypto: { randomUUID },
      fetch(url, init) {
        requests.push(new URL(url).pathname);
        if (oldServer) return Promise.resolve(Response.json({ bridgeVersion: 4, job: null }));
        return server.bridge(url, init);
      },
      Date: { now: server.now },
      importScripts() {}, privateStorage: storage(privateState), migratePrivateStorage: async () => {},
      setTimeout, clearTimeout, setInterval, clearInterval,
    });
  }
  function dashboardOpen() {
    const document = new EventTarget();
    document.documentElement = { dataset: {} };
    runInNewContext(script('pair-local.js'), { document, chrome, location: new URL(local + '/'), CustomEvent });
    const result = once(document, 'hsg-book-it-open-result', { signal: AbortSignal.timeout(2000) });
    document.dispatchEvent(new CustomEvent('hsg-book-it-open', { detail: { requestId: 'synthetic-open' } }));
    return result.then(([event]) => event.detail);
  }
  reloadWorker();
  return { active, calls, dashboardOpen, localState, message, notifications, privateState, reloadWorker, requests, tabs,
    set oldServer(value) { oldServer = value; },
    set ready(value) { probe = value ? 'ready' : 'loading'; },
    set nextTab(value) { newTabUrl = value; },
    set selected(value) { selected = value; },
    get created() { return created; },
  };
}

async function setup(t, { automatic = false, scheduled = false } = {}) {
  const server = await assistant(t);
  await server.start();
  const { settings } = await server.request('state');
  settings.mode = 'hsg';
  settings.auto = scheduled;
  settings.profiles[0].autoSubmit = automatic;
  settings.profiles[0].seats = [seat];
  const { status } = await server.request('settings', 'PUT', settings);
  if (automatic) await server.request('scan', 'POST');
  const chrome = browser(server);
  assert.equal((await chrome.message({ kind: 'pair', token: status.bridgeCode })).ok, true);
  return { server, chrome, code: status.bridgeCode };
}

test('one owned tab survives five minutes of MFA; old clients and unchecked forms cannot claim', { timeout: 8000 }, async t => {
  const { server, chrome, code } = await setup(t, { scheduled: true });
  assert.equal((await chrome.dashboardOpen()).ok, true);
  assert.equal((await chrome.message({ kind: 'open' })).ok, true);
  assert.equal(chrome.created, 1);
  assert.deepEqual(chrome.active, [11, 11]);
  for (let minute = 0; minute <= 5; minute++) {
    await chrome.message({ kind: 'check' });
    await delay(50);
    assert.equal((await server.request('state')).status.connected, true);
    assert.equal((await server.request('state')).status.busy, true);
    assert.equal(chrome.calls.filter(call => call.kind === 'prepare').length, 0);
    server.advance(60_000);
    await delay(30);
  }
  // Simulate Chrome sleeping while the local service keeps ticking.
  server.advance(240_000);
  await delay(50);
  const asleep = (await server.request('state')).status;
  assert.equal(asleep.connected, false);
  assert.equal(asleep.busy, true);
  await chrome.message({ kind: 'check' });
  assert.equal((await server.request('state')).status.connected, true);
  assert.equal(chrome.notifications.length, 1);
  const old = await server.bridge(local + '/api/bridge/next?version=3&seatTypes=2', {
    headers: { Authorization: 'Bearer ' + code },
  });
  assert.equal((await old.json()).job, null);
  chrome.tabs.get(11).url = search;
  await chrome.message({ kind: 'check' });
  assert.equal(chrome.calls.filter(call => call.kind === 'prepare').length, 0);
  chrome.ready = true;
  await chrome.message({ kind: 'check' });
  assert.deepEqual(chrome.calls.filter(call => call.kind === 'prepare').map(call => call.tabId), [11]);
  assert.equal((await server.request('state')).status.busy, false);
});

test('stop/start reports loss and recovers without pairing again', { timeout: 8000 }, async t => {
  const { server, chrome } = await setup(t);
  await server.stop();
  await chrome.message({ kind: 'check' });
  assert.equal(chrome.localState.connection.status, 'offline');
  assert.match(chrome.localState.connection.message, /assistant|47229/i);
  await server.start();
  await chrome.message({ kind: 'check' });
  assert.equal((await server.request('state')).status.connected, true);
  assert.equal(chrome.localState.connection.status, 'unchecked');
  assert.doesNotMatch(JSON.stringify(chrome.localState), /start the local assistant and check port/i);
});

test('lost submission acknowledgement is not replayed after service and worker restart', { timeout: 8000 }, async t => {
  const { server, chrome } = await setup(t, { automatic: true });
  chrome.ready = chrome.selected = true;
  chrome.nextTab = search;
  assert.equal((await chrome.message({ kind: 'open' })).ok, true);
  await chrome.message({ kind: 'check' });
  assert.equal(chrome.calls.filter(call => call.kind === 'submit').length, 1);
  await server.stop();
  server.advance(120_000);
  chrome.reloadWorker();
  await server.start();
  await chrome.message({ kind: 'check' });
  await chrome.message({ kind: 'check' });
  const state = await server.request('state');
  assert.equal(state.status.prepared.phase, 'check');
  assert.equal(chrome.calls.filter(call => call.kind === 'submit').length, 1);
  assert.deepEqual(state.bookings, []);
  assert.match(JSON.stringify(chrome.localState), /check my requests/i);
  await server.stop();
  await chrome.message({ kind: 'check' });
  assert.match(JSON.stringify(chrome.localState), /check my requests/i);
  chrome.tabs.get(11).url = receipt;
  await server.start();
  await chrome.message({ kind: 'check' });
  await chrome.message({ kind: 'check' });
  const confirmed = await server.request('state');
  assert.equal(confirmed.status.prepared, null);
  assert.equal(confirmed.bookings.length, 1);
  assert.equal(chrome.calls.filter(call => call.kind === 'submit').length, 1);
  chrome.selected = false;
  server.advance(65_000);
  await delay(60);
  await chrome.message({ kind: 'check' });
  assert.equal(chrome.calls.filter(call => call.kind === 'prepare').length, 2);
  assert.equal(chrome.calls.filter(call => call.kind === 'submit').length, 1);
});

test('new worker checks compatibility before making a potentially leasing request to an old server', { timeout: 8000 }, async t => {
  const { chrome } = await setup(t);
  chrome.ready = true;
  chrome.nextTab = search;
  await chrome.message({ kind: 'open' });
  await chrome.message({ kind: 'check' });
  chrome.requests.length = 0;
  chrome.oldServer = true;
  chrome.reloadWorker();
  await chrome.message({ kind: 'check' });
  assert.ok(chrome.requests.includes('/api/bridge/pair'));
  assert.ok(!chrome.requests.includes('/api/bridge/next'));
  assert.match(JSON.stringify(chrome.localState), /restart|reload|update/i);
});

test('a dismissed review releases the workflow for another verified search', { timeout: 8000 }, async t => {
  const { server, chrome } = await setup(t);
  chrome.ready = chrome.selected = true;
  chrome.nextTab = search;
  await chrome.message({ kind: 'open' });
  await server.request('scan', 'POST');
  await chrome.message({ kind: 'check' });
  assert.equal((await server.request('state')).status.prepared.phase, 'manual');
  assert.equal(chrome.tabs.get(11).url, details);
  await chrome.message({ kind: 'open' });
  assert.equal(chrome.tabs.get(11).url, details, 'Open must leave a held review alone');

  await server.request('clear', 'POST');
  await chrome.message({ kind: 'check' });
  await chrome.message({ kind: 'open' });
  await chrome.message({ kind: 'check' });
  assert.equal((await server.request('state')).status.portal, 'ready');
  assert.equal(chrome.created, 1);
  assert.equal(chrome.tabs.get(11).url, search);
  chrome.selected = false;
  await server.request('scan', 'POST');
  await chrome.message({ kind: 'check' });
  assert.equal(chrome.calls.filter(call => call.kind === 'prepare').length, 2);
});

test('upgrading clears the older worker’s stale transport error without replacing the pairing', { timeout: 8000 }, async t => {
  const { chrome, code } = await setup(t);
  chrome.privateState.pairingVersion = 4;
  chrome.localState.view = {
    status: 'error',
    message: 'Start the local assistant on this PC and check that it is open on port 47229.',
  };
  chrome.reloadWorker();
  await chrome.message({ kind: 'check' });
  assert.equal(chrome.privateState.token, code);
  assert.doesNotMatch(JSON.stringify(chrome.localState), /start the local assistant on this pc/i);
});
