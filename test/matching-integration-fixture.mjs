import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createContext, runInContext, runInNewContext } from 'node:vm';

const script = name => readFileSync(new URL('../extension/' + name, import.meta.url), 'utf8');
export const local = 'http://127.0.0.1:47229';
const extension = 'chrome-extension://' + 'a'.repeat(32) + '/';
export const search = 'https://businessplatform.unisg.ch/csp?id=wsd_search';
export const details = search.replace('wsd_search', 'wsd_reservation');
export const receipt = details + '_summary';
export const seat = 'T-01-A09';

export async function assistant(t, initialTime = '2030-01-07T07:00:00Z') {
  const folder = mkdtempSync(join(tmpdir(), 'book-it-test-'));
  const clockFile = join(folder, 'clock');
  const preload = join(folder, 'clock.cjs');
  let now = Date.parse(initialTime);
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
  async function request(path, method = 'GET', input, status = 200) {
    const response = await fetch(base + '/api/' + path, {
      method, body: input && JSON.stringify(input),
      headers: input ? { 'Content-Type': 'application/json' } : {},
    });
    assert.equal(response.status, status, path);
    return response.json();
  }
  return {
    now: () => now,
    advance(ms) { now += ms; updateClock(); },
    setTime(instant) { now = Date.parse(instant); updateClock(); },
    seedState(state) {
      assert.equal(child, undefined, 'Seed only before the test service first starts');
      writeFileSync(join(folder, 'assistant.json'), JSON.stringify(state));
    },
    start, stop, request,
    bridge(url, init) {
      assert.ok(url.startsWith(local + '/api/bridge/'), 'Never fetch outside the test bridge');
      return fetch(base + url.slice(local.length), init);
    },
  };
}

export function browser(server, onPortal) {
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
        const reply = onPortal?.(input);
        if (reply !== undefined) return reply;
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
    class FixtureDate extends Date {
      constructor(...args) { super(...(args.length ? args : [server.now()])); }
      static now() { return server.now(); }
    }
    const context = createContext({
      chrome, URL, URLSearchParams, AbortSignal, console, crypto: { randomUUID },
      fetch(url, init) {
        requests.push(new URL(url).pathname);
        if (oldServer) return Promise.resolve(Response.json({ bridgeVersion: 4, job: null }));
        return server.bridge(url, init);
      },
      Date: FixtureDate,
      importScripts(...files) {
        if (files.includes('seat-preferences.js')) runInContext(script('seat-preferences.js'), context);
      }, privateStorage: storage(privateState), migratePrivateStorage: async () => {},
      setTimeout, clearTimeout, setInterval, clearInterval,
    });
    runInContext(script('worker.js'), context);
  }
  function dashboardEvent(action, detail = {}) {
    const document = new EventTarget();
    document.documentElement = { dataset: {} };
    runInNewContext(script('pair-local.js'), { document, chrome, location: new URL(local + '/'), CustomEvent });
    const name = 'hsg-book-it-' + action;
    const result = once(document, name + '-result', { signal: AbortSignal.timeout(2000) });
    document.dispatchEvent(new CustomEvent(name, { detail: { requestId: 'synthetic-' + action, ...detail } }));
    return result.then(([event]) => event.detail);
  }
  reloadWorker();
  return { active, calls, dashboardEvent, dashboardOpen: () => dashboardEvent('open'),
    localState, message, notifications, privateState, reloadWorker, requests, tabs,
    set oldServer(value) { oldServer = value; },
    set ready(value) { probe = value ? 'ready' : 'loading'; },
    set nextTab(value) { newTabUrl = value; },
    set selected(value) { selected = value; },
    get created() { return created; },
  };
}

export async function setup(t, { automatic = false, scheduled = false } = {}) {
  const server = await assistant(t);
  await server.start();
  const { settings } = await server.request('state');
  settings.mode = 'hsg';
  if (automatic || scheduled) {
    settings.releaseVerified = true;
    settings.libraryAutomationAllowed = true;
  }
  settings.auto = scheduled;
  settings.profiles[0].autoSubmit = automatic;
  settings.profiles[0].seats = [seat];
  const { status } = await server.request('settings', 'PUT', settings);
  if (automatic) await server.request('scan', 'POST');
  const chrome = browser(server);
  assert.equal((await chrome.message({ kind: 'pair', token: status.bridgeCode })).ok, true);
  return { server, chrome, code: status.bridgeCode };
}

