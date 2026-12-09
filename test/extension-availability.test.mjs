import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

import {
  HORIZON_DAYS,
  MAX_DAILY_BOOKINGS,
  MAX_DAILY_MINUTES,
  availabilityScopeKey,
  classifySnapshotSeats,
  effectiveWindows,
  snapshotStatusForSeat,
  validateAvailabilityWindow,
  validatePortalSnapshot,
  withinAccountLimits,
  zurichNow,
} from '../extension-app/availability.mjs';
import {
  AVAILABILITY_KEY,
  PORTAL_URL,
  STATE_KEY,
  installWorker,
} from '../extension-app/worker.mjs';

const readAppFile = file => readFileSync(new URL('../extension-app/' + file, import.meta.url), 'utf8');

const DEFAULT_SLOT = { date: '2030-01-07', start: '09:00', end: '12:00' };
const FIXED_NOW_MS = Date.parse('2030-01-07T07:00:00Z'); // 2030-01-07 08:00 Europe/Zurich (Monday)
const EXT_ROOT = 'chrome-extension://fixture/';
const APP_URL = EXT_ROOT + 'index.html';
const APP_SENDER = { id: 'fixture', url: APP_URL, frameId: 0, tab: { id: 100 } };

function makeProfile(overrides = {}) {
  return {
    id: 'default',
    name: 'Study Plan',
    weekly: {
      mon: [['09:00', '12:00']],
      tue: [['09:00', '12:00']],
      wed: [],
      thu: [],
      fri: [],
      sat: [],
      sun: [],
    },
    overrides: {},
    seats: [],
    excludedTypes: [],
    fallback: false,
    minMinutes: 60,
    ...overrides,
  };
}

/** Minimal fake DOM node supporting tree traversal, visibility, and selector matching for portal-readonly.js. */
function createFakeDom(initialUrl = PORTAL_URL) {
  const observers = new Set();
  let currentUrl = initialUrl;

  class FakeNode {
    constructor(tagName = 'DIV', props = {}) {
      this.tagName = String(tagName).toUpperCase();
      this.id = props.id ?? '';
      this.className = props.className ?? '';
      this.attrs = { ...(props.attrs ?? {}) };
      if (this.id) this.attrs.id ??= this.id;
      if (this.className) this.attrs.class ??= this.className;
      if (props.type) this.attrs.type ??= props.type;
      this.value = props.value ?? '';
      this.type = props.type ?? '';
      this.disabled = Boolean(props.disabled);
      this.readOnly = Boolean(props.readOnly);
      this.hidden = Boolean(props.hidden);
      this.ownText = props.ownText ?? '';
      this._explicitInnerText = props.innerText;
      this.parentElement = null;
      this.children = [];
      this.options = props.options ?? [];
      this.selectedOptions = props.selectedOptions ?? [];
      this._onClick = props.onClick ?? null;
      this.classList = {
        contains: cls => this.classes().includes(cls),
        add: cls => {
          const list = new Set(this.classes());
          list.add(cls);
          this.className = [...list].join(' ');
          this.attrs.class = this.className;
        },
        remove: cls => {
          const list = this.classes().filter(item => item !== cls);
          this.className = list.join(' ');
          this.attrs.class = this.className;
        },
      };
    }

    classes() {
      return String(this.className || '').trim().split(/\s+/).filter(Boolean);
    }

    get cells() {
      return this.children;
    }

    get textContent() {
      if (this.children.length === 0) return this._explicitInnerText ?? this.ownText;
      return [this.ownText, ...this.children.map(child => child.textContent)].filter(Boolean).join(' ');
    }

    set textContent(value) {
      this._explicitInnerText = undefined;
      this.ownText = String(value ?? '');
      this.children = [];
    }

    get innerText() {
      if (this._explicitInnerText !== undefined) return this._explicitInnerText;
      if (this.children.length === 0) return this.ownText;
      return [this.ownText, ...this.children.map(child => child.innerText)].filter(Boolean).join('\n');
    }

    set innerText(value) {
      this._explicitInnerText = String(value ?? '');
    }

    getAttribute(name) {
      if (Object.hasOwn(this.attrs, name)) return this.attrs[name];
      if (name === 'id') return this.id || null;
      if (name === 'class') return this.className || null;
      if (name === 'type') return this.type || null;
      return null;
    }

    setAttribute(name, value) {
      this.attrs[name] = String(value);
      if (name === 'id') this.id = String(value);
      if (name === 'class') this.className = String(value);
      if (name === 'type') this.type = String(value);
    }

    getClientRects() {
      let cur = this;
      while (cur) {
        if (cur.hidden) return [];
        cur = cur.parentElement;
      }
      return [1];
    }

    appendChild(child) {
      if (child.parentElement) {
        const idx = child.parentElement.children.indexOf(child);
        if (idx >= 0) child.parentElement.children.splice(idx, 1);
      }
      child.parentElement = this;
      this.children.push(child);
      return child;
    }

    replaceChildren(...nextChildren) {
      for (const old of this.children) old.parentElement = null;
      this.children = [];
      for (const child of nextChildren) this.appendChild(child);
    }

    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }

    matches(selectorList, scopeRoot = null) {
      return splitTopLevel(selectorList, ',').some(selector => matchComplex(this, selector.trim(), scopeRoot));
    }

    closest(selectorList) {
      let cur = this;
      while (cur) {
        if (cur.matches(selectorList)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(selectorList) {
      const results = [];
      const seen = new Set();
      const branches = splitTopLevel(selectorList, ',').map(s => s.trim()).filter(Boolean);
      const walk = node => {
        for (const child of node.children) {
          if (!seen.has(child) && branches.some(sel => matchComplex(child, sel, this))) {
            seen.add(child);
            results.push(child);
          }
          walk(child);
        }
      };
      walk(this);
      return results;
    }

    querySelector(selectorList) {
      return this.querySelectorAll(selectorList)[0] ?? null;
    }

    focus() {}
    blur() {}
    dispatchEvent() { return true; }

    click() {
      if (this._onClick) return this._onClick(this);
      assert.fail(`Unexpected DOM click on <${this.tagName.toLowerCase()}> "${this.innerText || this.getAttribute('aria-label') || this.id}"`);
    }
  }

  function splitTopLevel(text, delimiter) {
    const out = [];
    let start = 0;
    let bracketDepth = 0;
    let parenDepth = 0;
    let quote = null;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quote) {
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; continue; }
      if (ch === '[') { bracketDepth += 1; continue; }
      if (ch === ']') { bracketDepth -= 1; continue; }
      if (ch === '(') { parenDepth += 1; continue; }
      if (ch === ')') { parenDepth -= 1; continue; }
      if (ch === delimiter && bracketDepth === 0 && parenDepth === 0) {
        out.push(text.slice(start, i));
        start = i + 1;
      }
    }
    out.push(text.slice(start));
    return out;
  }

  function matchCompound(node, compound, scopeRoot) {
    let rest = compound.trim();
    if (!rest) return false;
    if (rest.startsWith(':scope')) {
      if (node !== scopeRoot) return false;
      rest = rest.slice(6);
      if (!rest) return true;
    }
    const tagMatch = /^[a-zA-Z0-9-]+/.exec(rest);
    if (tagMatch) {
      if (node.tagName !== tagMatch[0].toUpperCase()) return false;
      rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length > 0) {
      if (rest.startsWith(':not(')) {
        let depth = 0;
        let end = -1;
        for (let i = 4; i < rest.length; i += 1) {
          if (rest[i] === '(') depth += 1;
          else if (rest[i] === ')') {
            depth -= 1;
            if (depth === 0) { end = i; break; }
          }
        }
        const inner = rest.slice(5, end);
        if (matchCompound(node, inner, scopeRoot)) return false;
        rest = rest.slice(end + 1);
      } else if (rest.startsWith(':disabled')) {
        if (!node.disabled) return false;
        rest = rest.slice(9);
      } else if (rest.startsWith('#')) {
        const m = /^#([A-Za-z0-9_-]+)/.exec(rest);
        if (!m || node.id !== m[1]) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith('.')) {
        const m = /^\.([A-Za-z0-9_-]+)/.exec(rest);
        if (!m || !node.classList.contains(m[1])) return false;
        rest = rest.slice(m[0].length);
      } else if (rest.startsWith('[')) {
        const m = /^\[([A-Za-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/.exec(rest);
        if (!m) return false;
        const actual = node.getAttribute(m[1]);
        const expected = m[2] ?? m[3] ?? m[4];
        if (expected === undefined) {
          if (actual === null) return false;
        } else if (actual !== expected) {
          return false;
        }
        rest = rest.slice(m[0].length);
      } else {
        return false;
      }
    }
    return true;
  }

  function matchComplex(node, selector, scopeRoot) {
    // Support simple direct-child (`>`) and descendant (` `) combinators right-to-left.
    const tokens = [];
    let buf = '';
    let bracketDepth = 0;
    let parenDepth = 0;
    let quote = null;
    for (let i = 0; i < selector.length; i += 1) {
      const ch = selector[i];
      if (quote) {
        buf += ch;
        if (ch === quote) quote = null;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; buf += ch; continue; }
      if (ch === '[') bracketDepth += 1;
      else if (ch === ']') bracketDepth -= 1;
      else if (ch === '(') parenDepth += 1;
      else if (ch === ')') parenDepth -= 1;

      if (bracketDepth === 0 && parenDepth === 0 && (ch === ' ' || ch === '>')) {
        if (buf.trim()) tokens.push({ type: 'sel', value: buf.trim() });
        buf = '';
        if (ch === '>') {
          if (tokens.at(-1)?.type === 'comb') tokens.pop();
          tokens.push({ type: 'comb', value: '>' });
        } else if (tokens.length > 0 && tokens.at(-1)?.type !== 'comb') {
          tokens.push({ type: 'comb', value: ' ' });
        }
      } else {
        buf += ch;
      }
    }
    if (buf.trim()) tokens.push({ type: 'sel', value: buf.trim() });
    if (!tokens.length) return false;

    function step(curNode, idx) {
      if (!matchCompound(curNode, tokens[idx].value, scopeRoot)) return false;
      if (idx === 0) return true;
      const comb = tokens[idx - 1].value;
      if (comb === '>') {
        return curNode.parentElement ? step(curNode.parentElement, idx - 2) : false;
      }
      let anc = curNode.parentElement;
      while (anc) {
        if (step(anc, idx - 2)) return true;
        anc = anc.parentElement;
      }
      return false;
    }

    return step(node, tokens.length - 1);
  }

  const body = new FakeNode('BODY');
  const document = {
    body,
    getElementById(id) {
      return body.querySelector(`[id="${id}"]`);
    },
    querySelector(selector) {
      return body.querySelector(selector);
    },
    querySelectorAll(selector) {
      return body.querySelectorAll(selector);
    },
  };

  class FakeMutationObserver {
    constructor(callback) {
      this._callback = callback;
      this._active = false;
    }
    observe() {
      this._active = true;
      observers.add(this);
    }
    disconnect() {
      this._active = false;
      observers.delete(this);
    }
  }

  function emitMutations(records) {
    for (const observer of observers) {
      if (observer._active) observer._callback(records);
    }
  }

  return {
    FakeNode,
    document,
    MutationObserver: FakeMutationObserver,
    emitMutations,
    getLocation: () => new URL(currentUrl),
    setLocation: url => { currentUrl = url; },
  };
}

/** Instantiate portal-readonly.js in a clean node:vm context backed by a configurable fake Book it DOM. */
function createPortalFixture(options = {}) {
  const {
    url = PORTAL_URL,
    slot = DEFAULT_SLOT,
    outcome = 'seats',
    viewMode = 'card-selected',
    initialCards = [['099-EG-A09', 'Quiet desk']],
    initialEmpty = false,
    resultCards = [
      ['006-EG-A09', 'Quiet desk'],
      ['006-OG-A09', 'Single desk'],
      ['999-EG-A09', 'Quiet desk'],
      ['010-EG-A09', 'Standing desk'],
    ],
    selectionBar = false,
    loginForm = false,
    blockedReason = 'Only released dates are visible.',
    calendar = false,
  } = options;

  const dom = createFakeDom(url);
  const { FakeNode, document, emitMutations } = dom;
  const clicks = [];
  const calls = [];
  let currentOutcome = outcome;

  const root = new FakeNode('DIV', { id: 'portal-root' });
  document.body.appendChild(root);

  const searchForm = new FakeNode('DIV', { id: 'search-form' });
  const resultsArea = new FakeNode('DIV', { id: 'results-area' });
  const resultsHeading = new FakeNode('H2', { ownText: 'Search results' });
  const statusLine = new FakeNode('DIV', { className: 'result-count' });
  const resultRecords = new FakeNode('DIV', { className: 'result-records' });
  const noResultsPane = new FakeNode('DIV', { className: 'no-results-pane', hidden: true });
  const noResultsHeader = new FakeNode('H3', { id: 'noSearchResultsHeader' });
  const noResultsMsg = new FakeNode('P', { id: 'noSearchResultsMsg' });
  noResultsPane.appendChild(noResultsHeader);
  noResultsPane.appendChild(noResultsMsg);

  resultsArea.appendChild(resultsHeading);
  resultsArea.appendChild(statusLine);
  resultsArea.appendChild(resultRecords);
  resultsArea.appendChild(noResultsPane);

  function renderResults(cards, { count = cards.length, emptyText = '', reason = '', headerText = 'No results' } = {}) {
    const previousButtons = resultRecords.querySelectorAll('button');
    const cardNodes = cards.map(([seat, seatType]) => {
      const card = new FakeNode('DIV', {
        className: 'horizontal-card__container',
        innerText: `${seat}\nSeats: 1\n${seatType}\nAdd`,
      });
      const addButton = new FakeNode('BUTTON', {
        ownText: 'Add',
        attrs: { 'aria-label': `Add select ${seat}. Can be used for: ${seatType}.` },
        onClick() {
          clicks.push(`Add:${seat}`);
          assert.fail(`Read-only portal clicked forbidden Add button for ${seat}`);
        },
      });
      card.appendChild(addButton);
      return card;
    });

    resultRecords.replaceChildren(...cardNodes);
    const oldStatus = statusLine.textContent;
    statusLine.textContent = count === undefined
      ? emptyText
      : (emptyText ? `Showing ${count} results ${emptyText}` : `Showing ${count} results`);
    if (reason) {
      noResultsPane.hidden = false;
      noResultsHeader.textContent = headerText;
      noResultsMsg.textContent = reason;
    } else {
      noResultsPane.hidden = true;
      noResultsHeader.textContent = '';
      noResultsMsg.textContent = '';
    }

    emitMutations([
      {
        type: 'childList',
        target: statusLine,
        addedNodes: [statusLine],
        removedNodes: oldStatus ? [new FakeNode('SPAN', { ownText: oldStatus })] : [],
      },
      {
        type: 'childList',
        target: resultRecords,
        addedNodes: cardNodes,
        removedNodes: previousButtons,
      },
    ]);
  }

  const timeField = (id, time) => {
    const [hour, minute] = time.split(':');
    const wrapper = new FakeNode('DIV', { id });
    wrapper.appendChild(new FakeNode('INPUT', { value: hour, attrs: { 'aria-label': 'Hour' } }));
    wrapper.appendChild(new FakeNode('INPUT', { value: minute, attrs: { 'aria-label': 'Minute' } }));
    return wrapper;
  };

  const viewToggle = new FakeNode('BUTTON', {
    id: 'viewOption_0',
    attrs: { 'aria-label': viewMode === 'map' ? 'Card' : 'Card Selected' },
    onClick() {
      clicks.push('Card');
      viewToggle.setAttribute('aria-label', 'Card Selected');
    },
  });

  const searchButton = new FakeNode('BUTTON', {
    id: 'triggerSearch',
    ownText: 'Search',
    onClick() {
      clicks.push('Search');
      if (currentOutcome === 'stale') return;
      if (currentOutcome === 'overlap') {
        renderResults([], {
          count: 0,
          emptyText: 'No results',
          reason: 'Please note: You have a reservation that overlaps with this date and time.',
        });
        return;
      }
      if (currentOutcome === 'blocked') {
        renderResults([], {
          count: 0,
          emptyText: 'No results',
          reason: blockedReason,
        });
        return;
      }
      if (currentOutcome === 'empty') {
        renderResults([], { count: 0, emptyText: 'No results' });
        return;
      }
      if (currentOutcome === 'empty-hint') {
        renderResults([], {
          count: undefined,
          emptyText: '',
          headerText: 'There are no available results for your search',
          reason: 'Sorry about that! You can search to reserve something else, or try another time or location.',
        });
        return;
      }
      const cardsToShow = currentOutcome === 'incomplete' ? resultCards.slice(0, 3) : resultCards;
      renderResults(cardsToShow, { count: currentOutcome === 'incomplete' ? 4 : cardsToShow.length });
    },
  });

  const typeWrap = new FakeNode('DIV', { id: 's2id_typeSelector' });
  typeWrap.appendChild(new FakeNode('SPAN', { className: 'select2-chosen', value: 'Reserve a Study Space', ownText: 'Reserve a Study Space' }));
  const buildingWrap = new FakeNode('DIV', { id: 's2id_s2-building-picker-input' });
  buildingWrap.appendChild(new FakeNode('SPAN', { className: 'select2-chosen', value: 'A 09 Bibliothek/Audimax', ownText: 'A 09 Bibliothek/Audimax' }));

  const dateInput = new FakeNode('INPUT', {
    id: 'sp_formfield_start_time',
    value: calendar ? '09.12.2026' : slot.date,
    attrs: { 'aria-label': calendar ? 'Required - Start date 09 December 2026 Wednesday' : slot.date },
  });
  searchForm.appendChild(dateInput);

  if (calendar) {
    const calendarPopup = new FakeNode('DIV', { className: 'datepicker-days', hidden: true });
    const table = new FakeNode('TABLE', { className: 'table-condensed' });
    const thead = new FakeNode('THEAD');
    const headRow = new FakeNode('TR');
    headRow.appendChild(new FakeNode('TH', { className: 'prev disabled', ownText: '‹' }));
    headRow.appendChild(new FakeNode('TH', { className: 'picker-switch', ownText: 'December 2026' }));
    headRow.appendChild(new FakeNode('TH', { className: 'next disabled', ownText: '›' }));
    thead.appendChild(headRow);
    const tbody = new FakeNode('TBODY');
    const daysRow = new FakeNode('TR');
    const oldDay = new FakeNode('TD', { className: 'day old disabled' });
    oldDay.appendChild(new FakeNode('DIV', { ownText: '30' }));
    const dec14 = new FakeNode('TD', {
      className: 'day',
      onClick() {
        clicks.push('Day:14');
        dateInput.value = '14.12.2026';
        dateInput.setAttribute('aria-label', 'Required - Start date 14 December 2026 Monday');
        calendarPopup.hidden = true;
      },
    });
    dec14.appendChild(new FakeNode('DIV', { ownText: '14' }));
    const dec16Disabled = new FakeNode('TD', { className: 'day disabled' });
    dec16Disabled.appendChild(new FakeNode('DIV', { ownText: '16' }));
    daysRow.appendChild(oldDay);
    daysRow.appendChild(dec14);
    daysRow.appendChild(dec16Disabled);
    tbody.appendChild(daysRow);
    table.appendChild(thead);
    table.appendChild(tbody);
    calendarPopup.appendChild(table);

    const calendarToggle = new FakeNode('BUTTON', {
      className: 'btn btn-default datepickericon',
      attrs: {
        'aria-label': 'Show Calendar for Required - Start date',
        'aria-hidden': 'true',
      },
      onClick() {
        clicks.push('Calendar');
        calendarPopup.hidden = false;
      },
    });
    searchForm.appendChild(calendarToggle);
    searchForm.appendChild(calendarPopup);
  }
  searchForm.appendChild(timeField('startTime', slot.start));
  searchForm.appendChild(timeField('endTime', slot.end));
  searchForm.appendChild(typeWrap);
  searchForm.appendChild(buildingWrap);
  searchForm.appendChild(viewToggle);
  searchForm.appendChild(searchButton);

  const footerBar = new FakeNode('FOOTER', { id: 'selection-footer', hidden: !selectionBar });
  const selectedBox = new FakeNode('DIV', { className: 'selected-items-container', ownText: '1 item selected' });
  const nextButton = new FakeNode('BUTTON', {
    ownText: 'Next',
    onClick() {
      clicks.push('Next');
      assert.fail('Read-only portal clicked forbidden Next button');
    },
  });
  footerBar.appendChild(selectedBox);
  footerBar.appendChild(nextButton);

  const loginNode = new FakeNode('DIV', { id: 'login-pane', hidden: !loginForm });
  loginNode.appendChild(new FakeNode('H1', { ownText: 'Sign in' }));
  loginNode.appendChild(new FakeNode('INPUT', { type: 'password' }));

  if (loginForm) {
    searchForm.hidden = true;
    resultsArea.hidden = true;
  }

  root.appendChild(searchForm);
  root.appendChild(resultsArea);
  root.appendChild(footerBar);
  root.appendChild(loginNode);

  if (initialEmpty) {
    renderResults([], { count: 0, emptyText: 'No results' });
  } else {
    renderResults(initialCards, { count: initialCards.length });
  }

  let listener;
  let elapsed = 0;

  const locationProxy = {
    get href() { return dom.getLocation().href; },
    get origin() { return dom.getLocation().origin; },
    get pathname() { return dom.getLocation().pathname; },
    get hostname() { return dom.getLocation().hostname; },
    get search() { return dom.getLocation().search; },
  };

  const context = createContext({
    document,
    location: locationProxy,
    URL,
    Intl,
    Event: class { constructor(type) { this.type = type; } },
    MouseEvent: class { constructor(type) { this.type = type; } },
    HTMLInputElement: class {},
    HTMLSelectElement: class {},
    Date: class extends Date {
      static now() { return FIXED_NOW_MS + elapsed; }
    },
    getComputedStyle: node => ({ visibility: node?.hidden ? 'hidden' : 'visible' }),
    MutationObserver: dom.MutationObserver,
    setTimeout(callback, ms = 0) {
      elapsed += ms;
      queueMicrotask(callback);
      return 1;
    },
    clearTimeout() {},
    MessageChannel: class {
      constructor() {
        this.port1 = { onmessage: null, close() {} };
        this.port2 = { postMessage: () => queueMicrotask(() => this.port1.onmessage?.({ data: null })) };
      }
    },
    chrome: {
      runtime: {
        id: 'fixture',
        onMessage: { addListener: handler => { listener = handler; } },
      },
    },
  });

  runInContext(readAppFile('portal-readonly.js'), context);

  return {
    clicks,
    calls,
    listener,
    setOutcome(next) { currentOutcome = next; },
    setLocation(nextUrl) { dom.setLocation(nextUrl); },
    setSelectionBar(active) { footerBar.hidden = !active; },
    setLoginForm(active) {
      loginNode.hidden = !active;
      searchForm.hidden = active;
      resultsArea.hidden = active;
    },
    rawSend(message, sender = { id: 'fixture' }) {
      calls.push(message?.kind);
      return new Promise(resolve => {
        const handled = listener(message, sender, response => {
          resolve(response === undefined ? undefined : JSON.parse(JSON.stringify(response)));
        });
        if (handled === false) resolve({ __ignored: true });
      });
    },
    async send(message, sender = { id: 'fixture' }) {
      const response = await this.rawSend(message, sender);
      assert.equal(response?.__ignored, undefined, `Unexpected unhandled message: ${message?.kind}`);
      return response;
    },
  };
}

/** Extended mockChrome supporting tabs.get and tabs.sendMessage routed to the vm portal fixture. */
function mockWorkerChrome(options = {}) {
  const { now = () => FIXED_NOW_MS, portal = null, sendInterceptor = null } = options;
  const tabList = new Map();
  const created = [];
  const focused = [];
  const sendMessageCalls = [];
  const values = {};
  const session = {};
  let writes = 0;

  const store = container => ({
    get: async key => ({ [key]: structuredClone(container[key]) }),
    set: async patch => { Object.assign(container, structuredClone(patch)); },
  });

  let clicked;
  let received;
  const local = store(values);

  const chrome = {
    action: { onClicked: { addListener: callback => { clicked = callback; } } },
    runtime: {
      id: 'fixture',
      getURL: path => EXT_ROOT + path,
      onMessage: { addListener: callback => { received = callback; } },
    },
    storage: {
      local: {
        get: local.get,
        set: async patch => {
          await local.set(patch);
          writes += 1;
        },
      },
      session: store(session),
    },
    tabs: {
      query: async () => [...tabList.values()],
      get: async id => {
        const tab = tabList.get(id);
        if (!tab) throw new Error('No tab with that id.');
        return structuredClone(tab);
      },
      create: async ({ url }) => {
        const id = created.length + 1;
        const tab = { id, windowId: 1, status: 'complete', url };
        tabList.set(id, tab);
        created.push({ id, url });
        return structuredClone(tab);
      },
      update: async (id, { active }) => {
        const tab = tabList.get(id);
        if (!tab) throw new Error('No tab with that id.');
        assert.equal(active, true);
        focused.push(id);
        return structuredClone(tab);
      },
      sendMessage: async (tabId, message, sendOptions) => {
        sendMessageCalls.push({ tabId, message, options: sendOptions });
        assert.deepEqual(sendOptions, { frameId: 0 });
        if (sendInterceptor) {
          return sendInterceptor({ tabId, message, options: sendOptions, portal });
        }
        if (!portal) throw new Error('No portal fixture attached.');
        return portal.rawSend(message, { id: 'fixture' });
      },
    },
    windows: {
      update: async (id, { focused: isFocused }) => {
        assert.equal(id, 1);
        assert.equal(isFocused, true);
      },
    },
  };

  installWorker(chrome, { now });

  return {
    chrome,
    tabList,
    created,
    focused,
    sendMessageCalls,
    values,
    session,
    writes: () => writes,
    click: () => clicked(),
    send: (message, from = APP_SENDER) => new Promise(reply => received(message, from, reply)),
    restartWithFreshSession() {
      const freshSession = {};
      chrome.storage.session = store(freshSession);
      installWorker(chrome, { now });
      return freshSession;
    },
    restartKeepingSession() {
      installWorker(chrome, { now });
    },
  };
}

// ---------------------------------------------------------------------------
// 1. Manifest & read-only boundary checks
// ---------------------------------------------------------------------------

test('manifest keeps minimal read-only permissions and loads portal-readonly.js at document_idle', () => {
  const rawManifest = readAppFile('manifest.json');
  const manifest = JSON.parse(rawManifest);

  assert.deepEqual(manifest.permissions, ['storage']);
  assert.ok(!manifest.permissions.includes('alarms'));
  assert.ok(!manifest.permissions.includes('notifications'));
  assert.deepEqual(manifest.host_permissions, ['https://businessplatform.unisg.ch/*']);
  assert.doesNotMatch(rawManifest, /localhost|127\.0\.0\.1/i);

  assert.equal(manifest.content_scripts.length, 1);
  assert.deepEqual(manifest.content_scripts[0], {
    matches: ['https://businessplatform.unisg.ch/csp*'],
    js: ['portal-readonly.js'],
    run_at: 'document_idle',
  });
});

test('portal-readonly.js rejects booking mutation message kinds and never contains mutation flows', () => {
  const source = readAppFile('portal-readonly.js');
  for (const forbidden of [
    'prepareBooking',
    'submitBooking',
    'cancelBooking',
    'confirmBooking',
    'fetch(',
    'XMLHttpRequest',
  ]) {
    assert.equal(source.includes(forbidden), false, `Forbidden symbol in portal-readonly.js: ${forbidden}`);
  }

  const portal = createPortalFixture();
  for (const kind of ['prepare', 'next', 'submit', 'cancel', 'inspect', 'confirmed', 'unknown']) {
    let responded = false;
    const result = portal.listener({ kind, ...DEFAULT_SLOT }, { id: 'fixture' }, () => { responded = true; });
    assert.equal(result, false, `Expected listener to return false for kind=${kind}`);
    assert.equal(responded, false);
  }
  assert.equal(
    portal.listener({ kind: 'search-ready' }, { id: 'wrong-extension' }, () => assert.fail('Must not respond')),
    false,
  );
  assert.deepEqual(portal.clicks, []);
});

// ---------------------------------------------------------------------------
// 2. portal-readonly.js DOM fixture tests (via node:vm)
// ---------------------------------------------------------------------------

test('portal-readonly clicks Card toggle when in non-Card view and Search, returning ALL seats without filtering', async () => {
  const portal = createPortalFixture({ viewMode: 'map' });
  const ready = await portal.send({ kind: 'search-ready' });
  assert.deepEqual(ready, { status: 'ready' });

  const snapshot = await portal.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
  assert.equal(snapshot.status, 'availability-snapshot');
  assert.equal(snapshot.coverage, 'complete');
  assert.deepEqual(snapshot.seats, [
    { seat: '006-EG-A09', seatType: 'Quiet desk' },
    { seat: '006-OG-A09', seatType: 'Single desk' },
    { seat: '999-EG-A09', seatType: 'Quiet desk' },
    { seat: '010-EG-A09', seatType: 'Standing desk' },
  ]);
  assert.deepEqual(portal.clicks, ['Card', 'Search']);
});

test('portal-readonly verifies exact empty result from both populated and already-empty initial DOM', async () => {
  const fromPopulated = createPortalFixture({ outcome: 'empty', initialEmpty: false });
  const empty1 = await fromPopulated.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
  assert.deepEqual(empty1, {
    status: 'availability-snapshot',
    coverage: 'complete',
    ...DEFAULT_SLOT,
    seats: [],
  });
  assert.deepEqual(fromPopulated.clicks, ['Search']);

  const fromEmpty = createPortalFixture({ outcome: 'empty', initialEmpty: true });
  const empty2 = await fromEmpty.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
  assert.deepEqual(empty2, {
    status: 'availability-snapshot',
    coverage: 'complete',
    ...DEFAULT_SLOT,
    seats: [],
  });
  assert.deepEqual(fromEmpty.clicks, ['Search']);

  const withHint = createPortalFixture({ outcome: 'empty-hint', initialEmpty: false });
  const empty3 = await withHint.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
  assert.deepEqual(empty3, {
    status: 'availability-snapshot',
    coverage: 'complete',
    ...DEFAULT_SLOT,
    seats: [],
  });
  assert.deepEqual(withHint.clicks, ['Search']);
});

test('portal-readonly rejects incomplete, stale, overlap, blocked-horizon, selection-bar, login, and wrong-route states', async () => {
  for (const outcome of ['incomplete', 'stale', 'overlap', 'blocked']) {
    const portal = createPortalFixture({ outcome });
    const reply = await portal.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
    assert.equal(reply.status, 'error', `Expected error for outcome=${outcome}`);
    assert.equal(reply.code, { overlap: 'overlap' }[outcome], `code for outcome=${outcome}`);
    assert.ok(reply.message);
    assert.deepEqual(portal.clicks, ['Search']);
  }

  const withSelection = createPortalFixture({ selectionBar: true });
  assert.deepEqual(await withSelection.send({ kind: 'search-ready' }), { status: 'loading' });
  const selectionReply = await withSelection.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
  assert.equal(selectionReply.status, 'error');
  assert.match(selectionReply.message, /selection/i);
  assert.equal(selectionReply.code, 'selection');
  assert.deepEqual(withSelection.clicks, []);

  const signedOut = createPortalFixture({ loginForm: true });
  assert.deepEqual(await signedOut.send({ kind: 'search-ready' }), { status: 'login' });
  signedOut.setLocation('https://businessplatform.unisg.ch/csp?id=login');
  const loginSnapshot = await signedOut.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
  assert.equal(loginSnapshot.status, 'login');
  assert.equal(loginSnapshot.code, 'login');

  const wrongRoute = createPortalFixture({ url: 'https://businessplatform.unisg.ch/csp?id=home' });
  const wrongReady = await wrongRoute.send({ kind: 'search-ready' });
  assert.equal(wrongReady.status, 'error');
  assert.match(wrongReady.message, /search page/i);
  const wrongSnapshot = await wrongRoute.send({ kind: 'availability-snapshot', ...DEFAULT_SLOT });
  assert.equal(wrongSnapshot.status, 'error');
});

test('portal-readonly selects a date via bootstrap-datetimepicker .picker-switch cells and rejects disabled dates', async () => {
  const portal = createPortalFixture({ calendar: true });
  const snapshot = await portal.send({
    kind: 'availability-snapshot',
    date: '2026-12-14',
    start: DEFAULT_SLOT.start,
    end: DEFAULT_SLOT.end,
  });
  assert.equal(snapshot.status, 'availability-snapshot');
  assert.equal(snapshot.coverage, 'complete');
  assert.equal(snapshot.date, '2026-12-14');
  assert.deepEqual(portal.clicks, ['Calendar', 'Day:14', 'Search']);

  const unavailablePortal = createPortalFixture({ calendar: true });
  const unavailable = await unavailablePortal.send({
    kind: 'availability-snapshot',
    date: '2026-12-16',
    start: DEFAULT_SLOT.start,
    end: DEFAULT_SLOT.end,
  });
  assert.equal(unavailable.status, 'unavailable');
  assert.equal(unavailable.message, 'Book it does not offer 16.12.2026 in the calendar.');
  assert.deepEqual(unavailablePortal.clicks, ['Calendar']);
});

// ---------------------------------------------------------------------------
// 3. availability.mjs rule tests
// ---------------------------------------------------------------------------

test('validateAvailabilityWindow enforces exact saved windows, overrides, skipped days, future time, and 5-day horizon', () => {
  assert.equal(HORIZON_DAYS, 5);
  const now = zurichNow(FIXED_NOW_MS); // 2030-01-07 08:00 Zurich (Monday)
  assert.deepEqual({ date: now.date, time: now.time }, { date: '2030-01-07', time: '08:00' });

  const profile = makeProfile({
    weekly: {
      mon: [['09:00', '12:00']],
      tue: [['09:00', '12:00']],
      wed: [['09:00', '12:00']],
      thu: [['09:00', '12:00']],
      fri: [['09:00', '12:00']],
      sat: [['09:00', '12:00']],
      sun: [['09:00', '12:00']],
    },
    overrides: {
      '2030-01-08': [['13:00', '16:00']], // replaces Tuesday 09:00-12:00
      '2030-01-09': [], // skipped Wednesday
    },
  });

  // Exact weekly window accepted
  assert.deepEqual(
    validateAvailabilityWindow(profile, [], { date: '2030-01-07', start: '09:00', end: '12:00' }, now),
    { date: '2030-01-07', start: '09:00', end: '12:00' },
  );

  // Non-saved interval rejected
  assert.throws(
    () => validateAvailabilityWindow(profile, [], { date: '2030-01-07', start: '09:00', end: '11:00' }, now),
    /exact study window/i,
  );

  // Date override replaces weekly hours
  assert.throws(
    () => validateAvailabilityWindow(profile, [], { date: '2030-01-08', start: '09:00', end: '12:00' }, now),
    /exact study window/i,
  );
  assert.deepEqual(
    validateAvailabilityWindow(profile, [], { date: '2030-01-08', start: '13:00', end: '16:00' }, now),
    { date: '2030-01-08', start: '13:00', end: '16:00' },
  );

  // Empty override skips the day
  assert.deepEqual(effectiveWindows(profile, '2030-01-09'), []);
  assert.throws(
    () => validateAvailabilityWindow(profile, [], { date: '2030-01-09', start: '09:00', end: '12:00' }, now),
    /exact study window/i,
  );

  // Past or current start time on same Zurich date rejected
  const laterNow = { date: '2030-01-07', time: '09:00', instant: FIXED_NOW_MS };
  assert.throws(
    () => validateAvailabilityWindow(profile, [], { date: '2030-01-07', start: '09:00', end: '12:00' }, laterNow),
    /upcoming study window/i,
  );

  // Day +5 allowed, day +6 rejected with unknown horizon message
  assert.deepEqual(
    validateAvailabilityWindow(profile, [], { date: '2030-01-12', start: '09:00', end: '12:00' }, now),
    { date: '2030-01-12', start: '09:00', end: '12:00' },
  );
  assert.throws(
    () => validateAvailabilityWindow(profile, [], { date: '2030-01-13', start: '09:00', end: '12:00' }, now),
    /unknown/i,
  );
});

test('account-wide limits enforce 3-slot cap, 480-minute cap, and zero overlap across all profiles', () => {
  assert.equal(MAX_DAILY_BOOKINGS, 3);
  assert.equal(MAX_DAILY_MINUTES, 480);

  const date = '2030-01-08';
  const profile = makeProfile({
    overrides: {
      [date]: [['16:00', '17:00'], ['16:00', '17:01'], ['12:00', '14:00'], ['10:00', '11:00']],
    },
  });
  const now = zurichNow(FIXED_NOW_MS);

  // 3 bookings across other profiles hit the 3-slot daily cap even under 480 minutes
  const threeBookings = [
    { id: 'b1', profileId: 'other-1', date, start: '08:00', end: '09:00' },
    { id: 'b2', profileId: 'other-2', date, start: '09:30', end: '10:30' },
    { id: 'b3', profileId: 'other-3', date, start: '11:00', end: '12:00' },
  ];
  assert.equal(withinAccountLimits({ date, start: '16:00', end: '17:00' }, threeBookings), false);
  assert.throws(
    () => validateAvailabilityWindow(profile, threeBookings, { date, start: '16:00', end: '17:00' }, now),
    /booking limits/i,
  );

  // 420 minutes used across another profile: 60 min fits (480), 61 min fails (481)
  const heavyBookings = [
    { id: 'b1', profileId: 'other-1', date, start: '08:00', end: '11:30' },
    { id: 'b2', profileId: 'other-2', date, start: '12:00', end: '15:30' },
  ];
  assert.equal(withinAccountLimits({ date, start: '16:00', end: '17:00' }, heavyBookings), true);
  assert.equal(withinAccountLimits({ date, start: '16:00', end: '17:01' }, heavyBookings), false);

  // Overlap with another profile's booking rejected, adjacent slot allowed
  const overlapBookings = [{ id: 'b1', profileId: 'other-1', date, start: '09:30', end: '12:00' }];
  assert.equal(withinAccountLimits({ date, start: '10:00', end: '11:00' }, overlapBookings), false);
  assert.equal(withinAccountLimits({ date, start: '12:00', end: '14:00' }, overlapBookings), true);
});

test('empty preference list is allowed, exact IDs preserve leading zeros/floors, and snapshotStatusForSeat returns exact labels', () => {
  const now = zurichNow(FIXED_NOW_MS);
  const emptyPrefProfile = makeProfile({ seats: [], fallback: false, excludedTypes: [] });
  assert.deepEqual(
    validateAvailabilityWindow(emptyPrefProfile, [], DEFAULT_SLOT, now),
    DEFAULT_SLOT,
  );

  const rawSeats = validatePortalSnapshot({
    status: 'availability-snapshot',
    coverage: 'complete',
    ...DEFAULT_SLOT,
    seats: [
      { seat: '006-EG-A09', seatType: 'Quiet desk' },
      { seat: '6-EG-A09', seatType: 'Quiet desk' },
      { seat: '006-OG-A09', seatType: 'Window desk' },
      { seat: '011-EG-A09', seatType: 'Standard desk' },
      { seat: '015-EG-A09', seatType: 'Ergonomic chair' },
      { seat: '020-EG-A09', seatType: 'Standing desk' },
    ],
  }, DEFAULT_SLOT);

  // Empty preference list -> every seat becomes outside-preferences
  const emptyClassified = classifySnapshotSeats(rawSeats, emptyPrefProfile);
  assert.deepEqual(emptyClassified.counts, {
    total: 6,
    eligible: 0,
    excluded: 0,
    outsidePreferences: 6,
  });
  assert.ok(emptyClassified.seats.every(row => row.status === 'outside-preferences'));

  // Exact favourite + broad range + broad furniture + excludedTypes + leading-zero separation
  const richProfile = makeProfile({
    seats: ['006-EG-A09', '010-EG-A09 to 012-EG-A09', 'Ergonomic chair'],
    excludedTypes: ['Standing desk'],
    fallback: false,
  });
  const richClassified = classifySnapshotSeats(rawSeats, richProfile);
  const bySeat = new Map(richClassified.seats.map(row => [row.seat, row]));

  assert.equal(bySeat.get('006-EG-A09').status, 'eligible');
  assert.equal(bySeat.get('006-EG-A09').isFavourite, true);
  assert.equal(bySeat.get('6-EG-A09').isFavourite, false);
  assert.equal(bySeat.get('6-EG-A09').status, 'outside-preferences');
  assert.equal(bySeat.get('006-OG-A09').isFavourite, false);
  assert.equal(bySeat.get('006-OG-A09').status, 'outside-preferences');
  assert.equal(bySeat.get('011-EG-A09').status, 'eligible');
  assert.deepEqual(bySeat.get('011-EG-A09').broadMatches, ['010-EG-A09 to 012-EG-A09']);
  assert.equal(bySeat.get('015-EG-A09').status, 'eligible');
  assert.deepEqual(bySeat.get('015-EG-A09').broadMatches, ['Ergonomic chair']);
  assert.equal(bySeat.get('020-EG-A09').status, 'excluded');

  // Fallback makes non-excluded seats eligible
  const fallbackProfile = makeProfile({ seats: [], fallback: true, excludedTypes: ['Standing desk'] });
  const fallbackClassified = classifySnapshotSeats(rawSeats, fallbackProfile);
  assert.equal(fallbackClassified.counts.eligible, 5);
  assert.equal(fallbackClassified.counts.excluded, 1);

  const snapshot = {
    coverage: 'complete',
    checkedAt: '2030-01-07T07:05:00.000Z',
    ...richClassified,
  };
  assert.equal(snapshotStatusForSeat('006-EG-A09', null).label, 'Availability not checked');
  assert.equal(snapshotStatusForSeat('006-EG-A09', snapshot).label, 'Returned by Book it at last check');
  assert.equal(snapshotStatusForSeat('020-EG-A09', snapshot).label, 'Returned by Book it · excluded by your profile');
  assert.equal(snapshotStatusForSeat('006-OG-A09', snapshot).label, 'Returned by Book it · outside your preferences');
  assert.equal(snapshotStatusForSeat('999-OG-A09', snapshot).label, 'Not returned / availability unknown');
});

// ---------------------------------------------------------------------------
// 4. End-to-end worker.mjs tests with extended mockChrome + portal fixture
// ---------------------------------------------------------------------------

test('worker rejects non-app/non-top-frame senders and unknown actions without touching portal or tabs', async () => {
  const portal = createPortalFixture();
  const mock = mockWorkerChrome({ portal });

  for (const badSender of [
    { ...APP_SENDER, id: 'other-ext' },
    { ...APP_SENDER, url: EXT_ROOT + 'worker.mjs' },
    { ...APP_SENDER, frameId: 1 },
    { ...APP_SENDER, frameId: undefined },
    { ...APP_SENDER, tab: undefined },
  ]) {
    assert.equal((await mock.send({ type: 'portal-status' }, badSender)).ok, false);
    assert.equal((await mock.send({ type: 'check-availability', ...DEFAULT_SLOT }, badSender)).ok, false);
  }

  for (const unknown of ['prepare', 'next', 'submit', 'cancel', 'book']) {
    const res = await mock.send({ type: unknown, ...DEFAULT_SLOT });
    assert.equal(res.ok, false);
    assert.equal(res.error, 'Unknown action.');
  }

  assert.deepEqual(mock.created, []);
  assert.deepEqual(mock.sendMessageCalls, []);
  assert.deepEqual(portal.clicks, []);
});

test('worker portal-status never creates/navigates tabs and reports none, loading, login, wrong-page, and ready', async () => {
  const portal = createPortalFixture();
  const mock = mockWorkerChrome({ portal });
  mock.chrome.tabs.create = async () => assert.fail('portal-status must not create tabs');
  mock.chrome.tabs.update = async () => assert.fail('portal-status must not navigate tabs');

  // 1. No owned tab -> 'none'
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'none');

  // Attach owned tab directly in session + tabList without calling open-portal
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'loading', url: PORTAL_URL });
  await mock.chrome.storage.session.set({ bookItPortalTab: 7 });

  // 2a. Tab loading -> 'loading'
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'loading');

  // 2b. Tab complete, but selection bar active in portal -> 'loading'
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'complete', url: PORTAL_URL });
  portal.setSelectionBar(true);
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'loading');
  portal.setSelectionBar(false);

  // 3a. Wrong origin -> 'login'
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'complete', url: 'https://login.unisg.ch/auth' });
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'login');

  // 3b. Portal login form on /csp -> 'login'
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'complete', url: 'https://businessplatform.unisg.ch/csp?id=login' });
  portal.setLocation('https://businessplatform.unisg.ch/csp?id=login');
  portal.setLoginForm(true);
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'login');
  portal.setLoginForm(false);

  // 4a. Non-/csp path on unisg origin -> 'wrong-page'
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'complete', url: 'https://businessplatform.unisg.ch/home' });
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'wrong-page');

  // 4b. Wrong /csp route -> 'wrong-page'
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'complete', url: 'https://businessplatform.unisg.ch/csp?id=home' });
  portal.setLocation('https://businessplatform.unisg.ch/csp?id=home');
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'wrong-page');

  // 5. Ready search page -> 'ready'
  mock.tabList.set(7, { id: 7, windowId: 1, status: 'complete', url: PORTAL_URL });
  portal.setLocation(PORTAL_URL);
  assert.equal((await mock.send({ type: 'portal-status' })).portal, 'ready');
  assert.deepEqual(portal.clicks, []);
});

test('worker check-availability classifies seats, persists across read, and invalidates on edits or fresh session', async () => {
  const portal = createPortalFixture();
  const mock = mockWorkerChrome({ portal });

  // Configure active profile with a Monday window, empty seats initially, and one excluded type
  const initialRead = await mock.send({ type: 'read' });
  const baseProfile = initialRead.state.profiles[0];
  const configured = {
    ...baseProfile,
    weekly: { ...baseProfile.weekly, mon: [['09:00', '12:00']] },
    seats: [],
    excludedTypes: ['Standing desk'],
    fallback: false,
  };
  assert.equal((await mock.send({ type: 'save-profile', baseProfile, profile: configured })).ok, true);
  assert.equal((await mock.send({ type: 'open-portal' })).ok, true);

  // Check succeeds even with empty preference list
  const check1 = await mock.send({ type: 'check-availability', ...DEFAULT_SLOT });
  assert.equal(check1.ok, true);
  assert.equal(check1.snapshot.coverage, 'complete');
  assert.deepEqual(check1.snapshot.counts, {
    total: 4,
    eligible: 0,
    excluded: 1,
    outsidePreferences: 3,
  });

  // Verify { frameId: 0 } was enforced on all tabs.sendMessage calls
  assert.ok(mock.sendMessageCalls.length >= 2);
  for (const call of mock.sendMessageCalls) {
    assert.deepEqual(call.options, { frameId: 0 });
  }

  // Snapshot persists across read and worker restart with the same session
  assert.deepEqual((await mock.send({ type: 'read' })).snapshot, check1.snapshot);
  mock.restartKeepingSession();
  assert.deepEqual((await mock.send({ type: 'read' })).snapshot, check1.snapshot);

  // save-profile clears snapshot
  const withFavourite = { ...configured, seats: ['006-EG-A09'] };
  assert.equal((await mock.send({ type: 'save-profile', baseProfile: configured, profile: withFavourite })).ok, true);
  assert.equal(mock.session[AVAILABILITY_KEY], null);
  assert.equal((await mock.send({ type: 'read' })).snapshot, null);

  // Run second check with favourite '006-EG-A09' -> 006-EG-A09 eligible, 006-OG-A09 & 999-EG-A09 outside, 010-EG-A09 excluded
  const check2 = await mock.send({ type: 'check-availability', ...DEFAULT_SLOT });
  assert.equal(check2.ok, true);
  assert.deepEqual(check2.snapshot.counts, {
    total: 4,
    eligible: 1,
    excluded: 1,
    outsidePreferences: 2,
  });
  const bySeat = new Map(check2.snapshot.seats.map(row => [row.seat, row]));
  assert.equal(bySeat.get('006-EG-A09').status, 'eligible');
  assert.equal(bySeat.get('006-OG-A09').status, 'outside-preferences');
  assert.equal(bySeat.get('999-EG-A09').status, 'outside-preferences');
  assert.equal(bySeat.get('010-EG-A09').status, 'excluded');

  // record-booking clears snapshot
  assert.equal((await mock.send({
    type: 'record-booking',
    profileId: withFavourite.id,
    booking: { seat: '006-EG-A09', date: '2030-01-08', start: '09:00', end: '10:00' },
  })).ok, true);
  assert.equal((await mock.send({ type: 'read' })).snapshot, null);

  // Create second profile, re-check, then activate-profile clears snapshot
  const createdProfile = await mock.send({ type: 'create-profile', name: 'Second' });
  assert.equal(createdProfile.ok, true);
  assert.equal((await mock.send({ type: 'activate-profile', id: withFavourite.id })).ok, true);
  const check3 = await mock.send({ type: 'check-availability', ...DEFAULT_SLOT });
  assert.equal(check3.ok, true);
  assert.equal((await mock.send({ type: 'activate-profile', id: createdProfile.state.activeProfileId })).ok, true);
  assert.equal((await mock.send({ type: 'read' })).snapshot, null);

  // Switch back, check again, then simulate worker restart with fresh session -> snapshot null
  assert.equal((await mock.send({ type: 'activate-profile', id: withFavourite.id })).ok, true);
  assert.equal((await mock.send({ type: 'check-availability', ...DEFAULT_SLOT })).ok, true);
  mock.restartWithFreshSession();
  assert.equal((await mock.send({ type: 'read' })).snapshot, null);
});

test('worker single-flight lock rejects concurrent check-availability and discards late response after mid-flight save-profile', async () => {
  let releaseSnapshot;
  let snapshotPaused;
  let pauseNextSnapshot = true;
  const snapshotInFlight = new Promise(resolve => { snapshotPaused = resolve; });

  const portal = createPortalFixture();
  const mock = mockWorkerChrome({
    portal,
    async sendInterceptor({ message }) {
      if (message.kind === 'availability-snapshot' && pauseNextSnapshot) {
        pauseNextSnapshot = false;
        snapshotPaused();
        await new Promise(resolve => { releaseSnapshot = resolve; });
      }
      return portal.rawSend(message, { id: 'fixture' });
    },
  });

  const initial = await mock.send({ type: 'read' });
  const baseProfile = initial.state.profiles[0];
  const activeProfile = {
    ...baseProfile,
    weekly: { ...baseProfile.weekly, mon: [['09:00', '12:00']] },
    seats: ['006-EG-A09'],
  };
  assert.equal((await mock.send({ type: 'save-profile', baseProfile, profile: activeProfile })).ok, true);
  assert.equal((await mock.send({ type: 'open-portal' })).ok, true);

  // Start first check and wait until portal availability-snapshot request is in flight
  const firstPromise = mock.send({ type: 'check-availability', ...DEFAULT_SLOT });
  await snapshotInFlight;

  // Concurrent check-availability must be rejected cleanly by single-flight lock
  const concurrent = await mock.send({ type: 'check-availability', ...DEFAULT_SLOT });
  assert.equal(concurrent.ok, false);
  assert.match(concurrent.error, /already in progress/i);

  // Mutate preferences mid-flight via save-profile
  const editedProfile = { ...activeProfile, seats: ['007-EG-A09'] };
  assert.equal((await mock.send({ type: 'save-profile', baseProfile: activeProfile, profile: editedProfile })).ok, true);

  // Release the portal's late snapshot response -> worker must discard it
  releaseSnapshot();
  const firstResult = await firstPromise;
  assert.equal(firstResult.ok, false);
  assert.equal(firstResult.error, 'Your study plan changed while checking Book it. Check again.');
  assert.equal(mock.session[AVAILABILITY_KEY], null);
  assert.equal((await mock.send({ type: 'read' })).snapshot, null);

  // Lock must be released so a subsequent check succeeds
  const nextCheck = await mock.send({ type: 'check-availability', ...DEFAULT_SLOT });
  assert.equal(nextCheck.ok, true);
  assert.equal(nextCheck.snapshot.counts.eligible, 0);
});
