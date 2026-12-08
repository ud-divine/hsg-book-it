import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

test('dashboard labels snapshots by exact interval, discards stale replies, and treats future visibility as unknown', () => {
  const nodes = new Map();
  const listeners = new Map();
  const events = [];
  const node = () => ({
    value: '', dataset: {}, listeners: {}, classList: { toggle() {} },
    addEventListener(name, cb) { this.listeners[name] = cb; },
    replaceChildren(...items) { this.items = items; },
  });
  function get(id) {
    if (!nodes.has(id)) nodes.set(id, node());
    return nodes.get(id);
  }
  const context = createContext({
    document: {
      getElementById: get, createElement: node,
      addEventListener(name, cb) { listeners.set(name, cb); },
      removeEventListener(name) { listeners.delete(name); },
      dispatchEvent(event) { events.push(event); },
    },
    CustomEvent: class { constructor(type, { detail }) { Object.assign(this, { type, detail }); } },
    crypto: { randomUUID: () => String(events.length) }, fetch: () => new Promise(() => {}),
    setInterval() {}, setTimeout() {}, clearTimeout() {},
  });
  runInContext(readFileSync(new URL('../ui/app.js', import.meta.url), 'utf8'), context);
  runInContext(`
    state = { settings: { activeProfileId: "demo", profiles: [{ id: "demo" }] },
      status: { searchWindows: { "2030-01-07": [["09:00", "12:00"]], "2030-01-13": [["09:00", "12:00"]] },
        searchHorizon: ["2030-01-07"] } };
    renderDashboard = renderWindowSearch;
  `, context);
  function choose(date) {
    get('search-date').value = date;
    get('search-date').listeners.change();
    get('search-window').value = '09:00/12:00';
    get('search-window').listeners.change();
  }
  const reply = date => listeners.get('hsg-book-it-preview-result')({ detail: {
    requestId: events.at(-1).detail.requestId, ok: true,
    result: { date, start: '09:00', end: '12:00', source: 'Book it',
      checkedAt: '2030-01-07T07:15:00.000Z', seats: [{ seat: '101-01-A09', seatType: 'Desk' }] },
  } });
  choose('2030-01-13');
  assert.match(get('preview-status').textContent, /Availability unknown/);
  assert.equal(get('preview-window').disabled, true);
  choose('2030-01-07');
  get('preview-window').listeners.click();
  assert.equal(events[0].type, 'hsg-book-it-preview');
  assert.equal(events[0].detail.date, '2030-01-07');
  reply('2030-01-07');
  assert.match(get('preview-status').textContent, /Book it · 2030-01-07 · 09:00–12:00 · last checked/);
  assert.equal(get('preview-seats').items[0].textContent, '101-01-A09 · Desk');
  get('preview-window').listeners.click();
  choose('2030-01-13');
  reply('2030-01-07');
  assert.match(get('preview-status').textContent, /Availability unknown/);
  assert.deepEqual(get('preview-seats').items, []);
});
