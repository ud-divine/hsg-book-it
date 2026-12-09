import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { setup, details, local, receipt, search } from './matching-integration-fixture.mjs';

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
  chrome.ready = chrome.selected = true;
  await chrome.message({ kind: 'check' });
  assert.deepEqual(chrome.calls.filter(call => call.kind === 'prepare').map(call => call.tabId), [11]);
  const resumed = (await server.request('state')).status;
  assert.equal(resumed.busy, false);
  assert.equal(resumed.prepared?.phase, 'manual');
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
