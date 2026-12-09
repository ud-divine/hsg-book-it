import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import { assistant, local, seat } from './matching-integration-fixture.mjs';

const date = '2030-01-07';
const slot = { date, start: '09:00', end: '12:00', seat };

test('pre-submit rechecks intervening local bookings without losing a verified receipt', async t => {
  const server = await assistant(t);
  await server.start();
  const { settings } = await server.request('state');
  settings.mode = 'hsg';
  settings.releaseVerified = true;
  settings.libraryAutomationAllowed = true;
  const profile = settings.profiles[0];
  profile.seats = [seat];
  profile.autoSubmit = true;
  const { status } = await server.request('settings', 'PUT', settings);
  const bridge = async (path, input) => {
    const method = input ? 'POST' : 'GET';
    const response = await server.bridge(local + '/api/bridge/' + path, {
      method, body: input ? JSON.stringify(input) : undefined,
      headers: { Authorization: 'Bearer ' + status.bridgeCode, ...(input ? { 'Content-Type': 'application/json' } : {}) },
    });
    assert.equal(response.status, 200, path);
    return response.json();
  };
  await server.request('scan', 'POST', { date, start: slot.start, end: slot.end });
  const { job } = await bridge('next?version=3&seatTypes=2&portal=ready');
  const result = await bridge('result', { id: job.id, status: 'prepared', seat });
  assert.equal(result.autoSubmit, true);
  await server.request('record', 'POST', { date, start: '09:00', end: '10:00', seat: '002-01-A09' });
  assert.equal((await bridge('submit', { id: job.id, ...slot })).allowed, false);
  const confirmed = { id: job.id, ...slot, reference: 'WRES20300107' };
  assert.equal((await bridge('confirmed', confirmed)).ok, true);
  assert.equal((await bridge('confirmed', confirmed)).ok, true);
  const state = await server.request('state');
  assert.equal(state.status.prepared, null);
  assert.equal(state.bookings.length, 2);
  assert.equal(state.bookings.find(item => item.preparedId === job.id)?.reference, confirmed.reference);
});

test('a known HSG reference cannot be manually recorded a second time in another profile', async t => {
  const server = await assistant(t);
  await server.start();
  const { settings } = await server.request('state');
  settings.mode = 'hsg';
  settings.releaseVerified = true;
  settings.libraryAutomationAllowed = true;
  settings.profiles.push({ ...settings.profiles[0], id: 'other', name: 'Other profile' });
  await server.request('settings', 'PUT', settings);
  await server.request('record', 'POST', { ...slot, end: '11:00', id: 'wres20300107' });
  settings.activeProfileId = 'other';
  await server.request('settings', 'PUT', settings);
  const second = await server.request('record', 'POST', { ...slot, end: '11:00', id: 'WRES20300107' });
  assert.deepEqual(second.bookings, []);
  assert.deepEqual(second.status.searchCoverage[date], [
    { confirmed: [['09:00', '11:00']], remaining: [['11:00', '12:00']] },
  ]);
  assert.match(second.status.message, /already/i);
});

test('dashboard sends only the date and explicitly selected saved window', () => {
  const script = readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8');
  const nodes = new Map();
  const element = () => ({
    value: '', dataset: {}, disabled: false,
    classList: { toggle() {} }, listeners: {},
    addEventListener(event, handler) { this.listeners[event] = handler; },
    replaceChildren(...children) { this.children = children; },
  });
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, element());
    return nodes.get(id);
  };
  const requests = [];
  const context = createContext({
    document: { getElementById: get, createElement: element },
    fetch: () => new Promise(() => {}), setInterval() {}, requests,
  });
  runInContext(script, context);
  runInContext(`
    state = {
      settings: { activeProfileId: 'test', profiles: [{ id: 'test' }] },
      status: { searchWindows: {
        '2030-01-07': [['09:00', '12:00']],
        '2030-01-08': [],
        '2030-01-09': [['09:00', '12:00']],
      }, searchCoverage: {
        '2030-01-07': [{ confirmed: [['09:00', '10:00']], remaining: [['10:00', '12:00']] }],
      } },
    };
    runAction = (path, payload) => requests.push(JSON.stringify([path, payload]));
    renderWindowSearch();
  `, context);
  assert.equal(get('find-window').disabled, true);
  get('search-date').value = date;
  get('search-date').listeners.change();
  assert.equal(get('find-window').disabled, true);
  get('search-window').value = '09:00/12:00';
  get('search-window').listeners.change();
  assert.equal(get('window-coverage').textContent, 'Confirmed in local journal: 09:00–10:00. Uncovered: 10:00–12:00.');
  get('find-window').listeners.click();
  assert.deepEqual(requests, [JSON.stringify(['/api/scan', { date, start: slot.start, end: slot.end }])]);
  runInContext('state.status.message = "No match found for the remainder"; renderWindowSearch();', context);
  assert.equal(get('window-coverage').textContent, 'Confirmed in local journal: 09:00–10:00. Uncovered: 10:00–12:00.');

  get('search-date').value = '2030-01-08';
  get('search-date').listeners.change();
  assert.equal(get('find-window').disabled, true);
  assert.equal(get('search-window').children[0].textContent, 'No saved windows');
  get('search-date').value = '2030-01-09';
  get('search-date').listeners.change();
  assert.equal(get('search-window').value, '');
  get('find-window').listeners.click();
  assert.equal(requests.length, 1);
});
