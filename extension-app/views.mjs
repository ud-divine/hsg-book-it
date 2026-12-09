import {
  availabilityScopeKey,
  snapshotStatusForSeat,
  validateAvailabilityWindow,
  zurichNow,
} from './availability.mjs';
import {
  addDays,
  deleteWindow,
  isDateSpecific,
  resetDate,
  saveWindow,
  upcomingDays,
  weekDates,
  weekStart,
  windowsOn,
} from './schedule.mjs';
import { bestMatch, dayScanSlices, matchTiers, seatDayTimeline } from './matcher.mjs';
import { createA09Map } from './map.mjs';
import { createWeekCalendar, createWindowForm, nextWindowDraft, positionEditor } from './week-calendar.mjs';
import { renderDayTimeline } from './day-timeline.mjs';
import {
  analyzeSeat,
  buildNeighbours,
  collectUnmappedSeats,
  filterCatalog,
  floorFromSeatId,
  isExactSeatId,
  MAX_FAVOURITES,
  moveFavouriteSeat,
  normalizeKey,
  normalizeSeatId,
  toggleFavouriteSeat,
} from './seat-utils.mjs';

const $ = (id) => document.getElementById(id);
const clock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const utcFormat = (options) => {
  const format = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
  return (date) => format.format(new Date(date + 'T00:00:00Z'));
};
const weekdayShort = utcFormat({ weekday: 'short' });
const monthShort = utcFormat({ month: 'short' });
const stripName = utcFormat({ weekday: 'short', day: 'numeric' }); // Thu 10
const shortDay = utcFormat({ weekday: 'short', day: 'numeric', month: 'short' }); // Thu 10 Dec
const dayLabel = (date) => shortDay(date) + ' ' + date.slice(0, 4); // Thu 10 Dec 2026
const interval = (start, end) => start + '–' + end;
const periodText = ({ date, start, end }) => dayLabel(date) + ' · ' + interval(start, end);
const byStart = (a, b) => (a.date + a.start).localeCompare(b.date + b.start);
const profile = () => state.profiles.find(({ id }) => id === state.activeProfileId);
const activeBookingsFor = (active) => state.bookings.filter(({ profileId }) => profileId === active.id).sort(byStart);
const inputOf = (form, name) => form.elements.namedItem(name);
const textElement = (tag, text, className) => {
  const el = document.createElement(tag);
  el.textContent = text;
  if (className) el.className = className;
  return el;
};
const buttonElement = (label, className, onclick) => {
  const el = Object.assign(document.createElement('button'), { type: 'button', className, textContent: label });
  el.onclick = onclick;
  return el;
};
const windowKey = ({ date, start, end }) => date + '/' + start + '/' + end;
const MINUTE = 60 * 1000;

let state;
let importCandidate;
let importCheck = 0;
let suppressHashRoute = false;

let currentView = 'map';
let mapReady = false;
let catalog = { version: 1, floors: {}, spots: [], byId: new Map() };
let catalogKeySet = new Set();
let selectedSpot = null;
let selectedUnmappedId = null;
let nextUpcomingBooking = null;

// Time bar selection: one day of the Book it horizon and optionally one of its windows ('HH:MM/HH:MM').
let selDate = null;
let selWin = null;
let stripDays = [];
let weekAnchor = null;

let currentSnapshot = null;
let availabilityFilter = 'all';
let favouriteMode = false; // "Favourite spots": a desk click adds or removes it as favourite
let favouriteQueue = Promise.resolve(); // saves run one after another, so quick clicks are never dropped
let portalStatus = 'none';
let portalNote = '';
let activeCheckCount = 0;
let availabilityEpoch = 0;
let lastAvailabilityError = null; // { message, code }
let lastPortalStatusAt = 0;
let portalStatusPromise = null;
let portalRetryTimer = null;
let portalRetryCount = 0;
const attempted = new Set(); // scope keys already auto-checked; never retried after a failure
const refusedInUse = new Set(); // keys refused only because Book it was in front
let sawLogin = false; // Book it asked for sign-in since the last successful status

// Suggestion state, all in memory.
const deskChoice = new Map(); // windowKey -> seat id
const exactOnly = new Set(); // windowKey
const nearbyOn = new Set(); // windowKey: a chosen desk may fall back to its table, then the next tables
let neighbourIndex = null;

/** Built on first use (about 0.2 s), from the map's desk outlines. */
function neighboursOf(id) {
  if (!neighbourIndex && catalog.spots.length) neighbourIndex = buildNeighbours(catalog.spots);
  return neighbourIndex?.neighbours(id) ?? null;
}
const shiftStore = new Map(); // windowKey -> { [shift]: result }
const shiftFetching = new Set();

// Day scans per date.
const scans = new Map();
let scanActive = null;

function clearPortalRetry() {
  if (portalRetryTimer !== null) {
    clearTimeout(portalRetryTimer);
    portalRetryTimer = null;
  }
}

const isCheckingAvailability = () => activeCheckCount > 0;

function nowInZurich() {
  const parts = Object.fromEntries(clock.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return { date: [parts.year, parts.month, parts.day].join('-'), time: parts.hour + ':' + parts.minute };
}

function setMessage(id, message, error = false) {
  const el = $(id);
  if (!el) return;
  el.textContent = message;
  el.dataset.error = String(error);
}

async function request(type, data = {}) {
  const reply = await chrome.runtime.sendMessage({ type, ...data });
  if (!reply?.ok) {
    throw Object.assign(
      new Error(reply?.error || 'The extension did not respond. Reload this tab and try again.'),
      { code: reply?.code },
    );
  }
  return reply;
}

const busy = new Set();
async function action(message, run) {
  if (busy.has(message)) return;
  busy.add(message);
  setMessage(message, '');
  try {
    await run();
  } catch (error) {
    setMessage(message, error.message, true);
  } finally {
    busy.delete(message);
  }
}

function route(focus) {
  const pages = [...document.querySelectorAll('[data-page]')];
  const name = location.hash.slice(1);
  const shown = pages.find((page) => page.dataset.page === name) ?? pages[0];
  for (const page of pages) page.hidden = page !== shown;
  for (const link of document.querySelectorAll('[data-route]')) {
    if (link.dataset.route === shown.dataset.page) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = shown.querySelector('h1').textContent + ' | Book it';
  closeSeatsEditor(false);
  if (shown.dataset.page === 'schedule' && state) renderSchedule();
  if (shown.dataset.page === 'seats' && state) maybeAutoCheck();
  if (focus) shown.querySelector('h1').focus();
}

/** Replace a container's buttons and keep keyboard focus on the same position. */
function rebuild(container, children) {
  const index = [...container.children].indexOf(document.activeElement);
  container.replaceChildren(...children);
  if (index >= 0) container.children[index]?.focus({ preventScroll: true });
}

function floorParts(floor, fallbackLabel) {
  const meta = floor && catalog.floors?.[floor];
  const label = (meta && typeof meta === 'object' && meta.label)
    || (floor === 'eg' ? 'Ground floor' : floor === 'og' ? 'Upper floor' : fallbackLabel || '');
  const code = (meta && typeof meta === 'object' && meta.code) || (floor ? floor.toUpperCase() : '');
  return [label, code].filter(Boolean);
}

function deskKind(spot) {
  if (spot.unmapped) return 'Position not mapped';
  return spot.bookable ? spot.furniture || 'Desk' : 'Not bookable';
}

// ---------------------------------------------------------------------------------------------
// Time bar: day strip and window choices

function selectedStudySlot() {
  if (!selDate || !selWin) return null;
  const [start, end] = selWin.split('/');
  return { date: selDate, start, end };
}

const upcomingOf = (day) => day.windows.filter((w) => !w.past);
const winKey = (w) => w.start + '/' + w.end;

/** Keep the selection when still valid, else the first upcoming window in the strip, else today. */
function ensureSelection(active, now) {
  stripDays = upcomingDays(active, now, 6);
  const day = stripDays.find((d) => d.date === selDate);
  const valid = day && (selWin ? upcomingOf(day).some((w) => winKey(w) === selWin) : upcomingOf(day).length === 0);
  if (valid) return false;
  const before = selDate + '|' + selWin;
  const first = stripDays.find((d) => upcomingOf(d).length);
  selDate = (first ?? stripDays[0]).date;
  selWin = first ? winKey(upcomingOf(first)[0]) : null;
  return before !== selDate + '|' + selWin;
}

function renderTimeBar() {
  if (!state) return;
  const active = profile();
  stripDays = upcomingDays(active, nowInZurich(), 6);

  rebuild($('day-strip'), stripDays.map((day, index) => {
    const upcoming = upcomingOf(day);
    const detail = upcoming.length === 0 ? 'No study'
      : upcoming.length === 1 ? interval(upcoming[0].start, upcoming[0].end)
        : upcoming.length + ' windows';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.title = dayLabel(day.date);
    btn.setAttribute('aria-pressed', String(day.date === selDate));
    if (upcoming.length === 0) btn.dataset.empty = 'true';
    btn.append(
      textElement('span', index === 0 ? 'Today' : stripName(day.date), 'day-name'),
      textElement('span', detail, 'day-detail'),
    );
    btn.onclick = () => {
      if (day.date === selDate) return;
      selDate = day.date;
      selWin = upcoming.length ? winKey(upcoming[0]) : null;
      selectionChanged();
    };
    return btn;
  }));

  const day = stripDays.find((d) => d.date === selDate);
  const windows = day?.windows ?? [];
  rebuild($('window-choices'), windows.map((w) => {
    const selected = winKey(w) === selWin;
    // A second click on the chosen window opens the time editor, so changing it is one click away.
    const btn = buttonElement(interval(w.start, w.end), '', (event) => {
      if (selected) { openSeatsEditor(event.currentTarget, w); return; }
      selWin = winKey(w);
      selectionChanged();
    });
    btn.dataset.repeat = w.repeat;
    const kind = w.repeat === 'weekly' ? 'every week' : 'this date only';
    btn.setAttribute('aria-label', interval(w.start, w.end) + ', ' + kind);
    btn.title = kind[0].toUpperCase() + kind.slice(1) + (selected ? ' · click to change the time' : '');
    btn.setAttribute('aria-pressed', String(selected));
    btn.disabled = w.past;
    return btn;
  }));

  const chosen = windows.find((w) => winKey(w) === selWin && !w.past);
  const edit = $('edit-window');
  edit.hidden = !chosen;
  edit.onclick = () => chosen && openSeatsEditor(edit, chosen);

  const add = $('add-window');
  const full = windows.length >= 3;
  add.disabled = full;
  add.classList.toggle('icon-only', windows.length > 0);
  add.setAttribute('aria-label', 'Add a study window on ' + shortDay(selDate));
  add.title = full ? 'Up to three study windows per day' : 'Add a study window on ' + shortDay(selDate);
  add.onclick = () => openSeatsEditor(add, null);

  const note = $('no-window-note');
  const hasUpcoming = day ? upcomingOf(day).length > 0 : false;
  note.hidden = hasUpcoming;
  if (!hasUpcoming) {
    note.textContent = windows.length === 0
      ? 'No study window on ' + shortDay(selDate) + '.'
      : 'No upcoming study window on ' + shortDay(selDate) + '.';
  }
}

// Seats: change or add a study window in place, with the same form as the Schedule page.
let seatsEditor = null; // { dom, opener, cleanup }

function closeSeatsEditor(returnFocus) {
  if (!seatsEditor) return;
  const { dom, opener, cleanup } = seatsEditor;
  seatsEditor = null;
  cleanup();
  dom.remove();
  if (returnFocus && opener?.isConnected) opener.focus();
}

/** Windows still ahead on a date, by the same rule as the day strip. */
function upcomingOn(active, date) {
  const now = nowInZurich();
  return windowsOn(active, date).filter((w) => !(date === now.date && w.start <= now.time));
}

function openSeatsEditor(opener, win) {
  const reopen = seatsEditor?.opener === opener;
  closeSeatsEditor(false);
  if (reopen || !state || !selDate) return; // a second click on the same button closes it
  const date = selDate;
  // The selection follows the edit; restore it if the save fails.
  const withSelection = async (next, run) => {
    const before = [selDate, selWin];
    [selDate, selWin] = next;
    try { await run(); } catch (error) { [selDate, selWin] = before; throw error; }
  };
  const form = createWindowForm({
    date,
    win,
    draftTimes: win ? undefined : nextWindowDraft(windowsOn(profile(), date), date, nowInZurich()),
    onSave: ({ start, end, repeat, original }) => {
      const { weekly, overrides } = saveWindow(profile(), { date, start, end, repeat, original });
      return withSelection([date, start + '/' + end], () =>
        saveProfile({ weekly, overrides }, 'window-message', 'Study window saved.'));
    },
    onDelete: ({ start, end, scope }) => {
      const { weekly, overrides } = deleteWindow(profile(), { date, start, end, scope });
      const rest = upcomingOn({ ...profile(), weekly, overrides }, date);
      return withSelection([date, rest[0] ? winKey(rest[0]) : null], () =>
        saveProfile({ weekly, overrides }, 'window-message', 'Study window removed.'));
    },
    onClose: (reason) => {
      closeSeatsEditor(reason === 'cancel');
      // Save and delete rebuild the pills, so focus the chosen one (or Add) instead of losing it.
      if (reason !== 'cancel') (document.querySelector('#window-choices button[aria-pressed="true"]') ?? $('add-window')).focus();
    },
  });
  const { dom } = form;
  document.body.append(dom);
  const place = () => {
    if (!opener.isConnected) return;
    const a = opener.getBoundingClientRect();
    const box = dom.getBoundingClientRect();
    const bounds = { left: 8, top: 8, right: innerWidth - 8, bottom: innerHeight - 8 };
    // Below the time bar when it fits, like a menu; otherwise beside it.
    const p = a.bottom + 8 + box.height <= bounds.bottom
      ? { left: Math.max(bounds.left, Math.min(a.left, bounds.right - box.width)), top: a.bottom + 8 }
      : positionEditor({ anchor: a, size: { width: box.width, height: box.height }, bounds });
    dom.style.left = p.left + 'px';
    dom.style.top = p.top + 'px';
  };
  const onOutside = (e) => { if (!dom.contains(e.target) && !opener.contains(e.target)) closeSeatsEditor(false); };
  const onKey = (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    e.stopPropagation(); // Escape closes the editor only, not the map selection too
    closeSeatsEditor(true);
  };
  document.addEventListener('pointerdown', onOutside, true);
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', place);
  seatsEditor = {
    dom,
    opener,
    cleanup: () => {
      document.removeEventListener('pointerdown', onOutside, true);
      document.removeEventListener('keydown', onKey, true);
      window.removeEventListener('resize', place);
    },
  };
  place();
  form.focus();
}

/** The shown snapshot no longer applies; show the new scope and check it automatically. */
function selectionChanged() {
  closeSeatsEditor(false);
  availabilityEpoch += 1;
  lastAvailabilityError = null;
  portalNote = '';
  availabilityFilter = 'all';
  renderTimeBar();
  syncAvailabilityUI();
  maybeAutoCheck();
}

// ---------------------------------------------------------------------------------------------
// Availability snapshot and the automatic check

function snapshotMatchesSelection() {
  if (!state || !currentSnapshot || currentSnapshot.coverage !== 'complete') return false;
  const active = profile();
  const slot = selectedStudySlot();
  if (!active || !slot) return false;
  return currentSnapshot.profileId === active.id
    && currentSnapshot.date === slot.date
    && currentSnapshot.start === slot.start
    && currentSnapshot.end === slot.end
    && currentSnapshot.scopeKey === availabilityScopeKey(active, slot);
}

function activeSnapshotForView() {
  return snapshotMatchesSelection() ? currentSnapshot : null;
}

function selectedWindowEligibility() {
  const slot = selectedStudySlot();
  if (!state || !slot) return { ok: false, slot: null, reason: null };
  try {
    return { ok: true, slot: validateAvailabilityWindow(profile(), state.bookings, slot, zurichNow()), reason: null };
  } catch (error) {
    return { ok: false, slot, reason: error?.message || 'Select an upcoming study window.' };
  }
}

function formatZurichTime(isoTimestamp) {
  const parsed = Date.parse(isoTimestamp);
  if (!Number.isFinite(parsed)) return '--:--';
  return zurichNow(parsed).time;
}

function hasCatalogSeat(seatId) {
  const key = normalizeKey(seatId);
  return catalog.byId.has(seatId) || catalogKeySet.has(key);
}

function unmappedSnapshotEntries(snapshot) {
  if (!snapshot || snapshot.coverage !== 'complete' || !Array.isArray(snapshot.seats)) return [];
  return snapshot.seats.filter((entry) => entry?.seat && !hasCatalogSeat(entry.seat));
}

function clearSnapshotState() {
  availabilityEpoch += 1;
  currentSnapshot = null;
  lastAvailabilityError = null;
  availabilityFilter = 'all';
  shiftStore.clear();
}

/** Failed shifted checks may succeed later (Book it was in front, rate limit); successful ones stay. */
function dropShiftErrors() {
  for (const results of shiftStore.values()) {
    for (const shift of Object.keys(results)) if (results[shift].error) delete results[shift];
  }
}

function renderAvailabilityControls() {
  if (!state) return;
  const eligibility = selectedWindowEligibility();
  const checking = isCheckingAvailability();
  const snapshot = activeSnapshotForView();

  let text = '';
  let tone = 'idle';
  let actionLabel = '';
  let kind = '';
  if (portalNote) {
    text = portalNote;
    tone = 'error';
  } else if (checking) {
    text = 'Checking Book it…';
    tone = 'checking';
  } else if (portalStatus === 'login' && !snapshot) {
    // Shown even on a day without a study window, so a signed-out state is never hidden.
    text = 'Sign in needed';
    actionLabel = 'Sign in to Book it';
    kind = 'sign-in';
  } else if (!eligibility.ok) {
    text = '';
  } else if (snapshot) {
    text = 'Checked ' + formatZurichTime(snapshot.checkedAt);
    tone = 'ready';
  } else if (portalStatus !== 'ready') {
    text = 'Connecting to Book it…';
  } else if (lastAvailabilityError?.code === 'portal-in-use') {
    text = 'Paused while Book it is in front';
    actionLabel = 'Check now';
    kind = 'check';
  } else if (lastAvailabilityError) {
    text = lastAvailabilityError.message;
    tone = 'error';
    actionLabel = 'Try again';
    kind = 'check';
  } else {
    text = 'Not checked yet';
    actionLabel = 'Check now';
    kind = 'check';
  }

  const stateEl = $('portal-state');
  stateEl.textContent = text;
  stateEl.dataset.state = tone;
  const act = $('portal-action');
  act.hidden = !actionLabel;
  act.textContent = actionLabel;
  act.dataset.kind = kind;
  // "Sign in to Book it" already opens Book it; a second button would do the same.
  $('open-portal').hidden = !act.hidden && kind === 'sign-in';
  $('refresh-availability').hidden = !snapshot || checking;

  $('avail-filter-group').hidden = !snapshot;
  if (snapshot) {
    $('count-all').textContent = String(snapshot.counts?.total ?? snapshot.seats.length);
    $('count-matches').textContent = String(snapshot.counts?.eligible
      ?? snapshot.seats.filter((entry) => entry.status === 'eligible').length);
  }
  $('filter-all-returned').setAttribute('aria-pressed', String(availabilityFilter === 'all'));
  $('filter-matches-profile').setAttribute('aria-pressed', String(availabilityFilter === 'matches'));
}

function syncAvailabilityUI() {
  renderAvailabilityControls();
  syncMapWorkspace();
}

async function refreshPortalStatus({ force = false, resetRetries = true } = {}) {
  if (resetRetries) {
    clearPortalRetry();
    portalRetryCount = 0;
  }
  const nowMs = Date.now();
  if (!force && nowMs - lastPortalStatusAt < 1000) return;
  if (portalStatusPromise) return portalStatusPromise;
  lastPortalStatusAt = nowMs;
  portalStatusPromise = (async () => {
    try {
      const reply = await request('portal-status');
      const previous = portalStatus;
      portalStatus = reply.portal || 'none';
      portalNote = '';
      if (portalStatus === 'login') sawLogin = true;
      if (sawLogin && portalStatus === 'ready') {
        // Tiago just signed in (often via 'loading'): earlier failures no longer apply.
        sawLogin = false;
        attempted.clear();
        lastAvailabilityError = null;
      }
      renderAvailabilityControls();
      maybeAutoCheck();
      // A scan that stopped for sign-in resumes only when Book it becomes ready, never in a loop.
      maybeStartScan({ resumeWaiting: previous !== 'ready' && portalStatus === 'ready' });
      if (portalStatus === 'loading' && document.visibilityState === 'visible' && portalRetryCount < 8) {
        portalRetryCount += 1;
        clearPortalRetry();
        portalRetryTimer = setTimeout(() => {
          portalRetryTimer = null;
          void refreshPortalStatus({ force: true, resetRetries: false });
        }, 2000);
      } else {
        clearPortalRetry();
        portalRetryCount = 0;
      }
    } catch {
      clearPortalRetry();
      portalRetryCount = 0;
    } finally {
      portalStatusPromise = null;
    }
  })();
  return portalStatusPromise;
}

const snapshotAge = (snapshot) => Date.now() - Date.parse(snapshot.checkedAt);

/** One automatic attempt per scope, only when Book it is ready and nothing is running. */
function maybeAutoCheck() {
  if (!state || portalStatus !== 'ready' || isCheckingAvailability()) return;
  if (document.querySelector('[data-page="seats"]')?.hidden) return; // no searches while editing other pages
  const eligibility = selectedWindowEligibility();
  if (!eligibility.ok) return;
  const key = availabilityScopeKey(profile(), eligibility.slot);
  if (attempted.has(key)) return;
  const snapshot = activeSnapshotForView();
  if (snapshot && snapshotAge(snapshot) < 10 * MINUTE) return;
  void runAvailabilityCheck({ auto: true });
}

/** Tab visible again with a snapshot older than 10 minutes: one more automatic check. */
function recheckIfStale() {
  const snapshot = activeSnapshotForView();
  if (!snapshot || snapshotAge(snapshot) < 10 * MINUTE) return;
  const slot = selectedStudySlot();
  attempted.delete(availabilityScopeKey(profile(), slot));
  maybeAutoCheck();
}

async function runAvailabilityCheck({ auto = false } = {}) {
  if (isCheckingAvailability()) return;
  const eligibility = selectedWindowEligibility();
  if (!eligibility.ok) {
    if (!auto) {
      lastAvailabilityError = { message: eligibility.reason || 'Select an upcoming study window.' };
      renderAvailabilityControls();
    }
    return;
  }

  const epoch = availabilityEpoch;
  const slot = eligibility.slot;
  const expectedScope = availabilityScopeKey(profile(), slot);
  const isStale = () => {
    const current = selectedStudySlot();
    return epoch !== availabilityEpoch || !current || !state
      || availabilityScopeKey(profile(), current) !== expectedScope;
  };

  attempted.add(expectedScope);
  activeCheckCount += 1;
  lastAvailabilityError = null;
  portalNote = '';
  renderAvailabilityControls();

  try {
    const reply = await request('check-availability', { ...slot, auto });
    if (isStale()) {
      attempted.delete(expectedScope);
      return;
    }
    currentSnapshot = reply.snapshot ?? null;
    lastAvailabilityError = null;
    // Only a snapshot that answers this view frees the key; anything else keeps it, so no retry loop.
    if (snapshotMatchesSelection()) attempted.delete(expectedScope);
    dropShiftErrors();
  } catch (error) {
    if (isStale()) {
      attempted.delete(expectedScope);
    } else {
      // A refused automatic check leaves the older snapshot in place; any other failure removes it.
      if (error.code !== 'portal-in-use') currentSnapshot = null;
      else refusedInUse.add(expectedScope); // retried once the app is in front again
      lastAvailabilityError = { message: error?.message || 'Could not check availability on Book it.', code: error.code };
      void refreshPortalStatus({ force: true });
    }
  } finally {
    activeCheckCount = Math.max(0, activeCheckCount - 1);
    syncAvailabilityUI();
    maybeAutoCheck();
  }
}

async function openPortal(purpose) {
  try {
    await request('open-portal', purpose ? { purpose } : {});
  } catch (error) {
    portalNote = error.message;
    renderAvailabilityControls();
  }
}

// ---------------------------------------------------------------------------------------------
// Suggested desk

function snapshotAsResult(snapshot) {
  return {
    coverage: 'complete',
    seats: snapshot.seats.map((s) => ({ seat: s.seat, seatType: s.seatType })),
    checkedAt: snapshot.checkedAt,
  };
}

function suggestionFor(slot, snapshot) {
  const key = windowKey(slot);
  const desk = deskChoice.get(key);
  return bestMatch({
    slot,
    profile: profile(),
    mode: desk ? 'desk' : 'favourites',
    desk,
    nearby: nearbyOn.has(key),
    neighbours: neighboursOf,
    results: { ...(shiftStore.get(key) ?? {}), 0: snapshotAsResult(snapshot) },
    now: nowInZurich(),
    exactOnly: exactOnly.has(key),
  });
}

/** Fetch the next shifted tier one slot at a time, then recompute. Stops on errors. */
async function fetchShiftedTiers(slot) {
  const key = windowKey(slot);
  if (shiftFetching.has(key)) return;
  shiftFetching.add(key);
  try {
    for (;;) {
      const snapshot = activeSnapshotForView();
      if (!snapshot || windowKey(selectedStudySlot() ?? {}) !== key || exactOnly.has(key)) break;
      const result = suggestionFor(slot, snapshot);
      if (result.status !== 'pending' || !(result.needsTier > 0)) break;
      const store = shiftStore.get(key) ?? {};
      shiftStore.set(key, store);
      const missing = matchTiers(slot, { now: nowInZurich() })[result.needsTier].filter((s) => !store[s.shift]);
      if (!missing.length) break;
      let stop = false;
      for (const shifted of missing) {
        try {
          const { slice } = await request('check-slice', {
            date: shifted.date, start: shifted.start, end: shifted.end, auto: true,
          });
          store[shifted.shift] = { coverage: 'complete', seats: slice.seats, checkedAt: slice.checkedAt };
        } catch (error) {
          store[shifted.shift] = { error: error.message, code: error.code };
          if (error.code === 'portal-in-use' || error.code === 'rate-limit') {
            stop = true;
            break;
          }
        }
      }
      renderSuggestion();
      if (stop) break;
    }
  } finally {
    shiftFetching.delete(key);
  }
}

function matchTimeText(match) {
  if (match.shift === 0) return 'Exact time';
  return interval(match.start, match.end) + ' · ' + Math.abs(match.shift) + ' min ' + (match.shift < 0 ? 'earlier' : 'later');
}

function renderSuggestion() {
  const slot = selectedStudySlot();
  $('suggestion').hidden = !slot;
  if (!slot) return;
  const key = windowKey(slot);
  const desk = deskChoice.get(key);
  $('exact-only').checked = exactOnly.has(key);
  $('nearby-row').hidden = !desk; // nearby only widens a chosen desk; favourites have their own order
  $('nearby-desks').checked = nearbyOn.has(key);

  const kids = [];
  const actions = document.createElement('div');
  actions.className = 'suggestion-actions';
  if (desk) kids.push(textElement('p', 'Chosen for this window', 'caption'));

  const snapshot = activeSnapshotForView();
  if (!snapshot) {
    kids.push(textElement('p', 'Waiting for Book it.', 'caption'));
  } else {
    const result = suggestionFor(slot, snapshot);
    if (result.status === 'match') {
      const { match } = result;
      const label = match.reason.replace(/ (at your exact time|\d+ minutes (earlier|later) than requested)$/, '');
      kids.push(
        textElement('p', match.seat, 'suggestion-seat'),
        textElement('p', label + ' · ' + matchTimeText(match), 'caption'),
      );
      actions.append(
        buttonElement('Show on map', 'button', () => void locateSeat(match.seat)),
        buttonElement('Open Book it', 'button-plain', () => void openPortal()),
      );
    } else if (result.status === 'needs-desk') {
      kids.push(textElement('p', 'Star a desk as favourite, or choose a desk for this window.', 'caption'));
    } else if (result.status === 'no-match') {
      kids.push(textElement('p', 'No desk in your limits for this window.', 'caption'));
    } else if (result.status === 'unverified') {
      kids.push(textElement('p', 'Could not verify a match. Book it did not answer every check.', 'caption'));
    } else {
      kids.push(textElement('p', 'Checking nearby times…', 'caption'));
      if (portalStatus === 'ready') void fetchShiftedTiers(slot);
    }
  }
  if (desk) {
    actions.append(buttonElement('Use favourites instead', 'button-plain', () => {
      deskChoice.delete(key);
      renderInspector();
    }));
  }
  if (actions.children.length) kids.push(actions);
  $('suggestion-body').replaceChildren(...kids);
}

// ---------------------------------------------------------------------------------------------
// Day scan and timeline for the selected desk

const SCAN_STOP_CODES = new Set(['portal-in-use', 'rate-limit', 'not-ready', 'login']);

function renderTimeline() {
  const spot = activeInspectedSpot();
  if (!spot || $('seat-meta').hidden || !selDate) return;
  const active = profile();
  const now = nowInZurich();
  const windows = windowsOn(active, selDate);
  $('timeline-date').textContent = shortDay(selDate)
    + (windows.length ? ' · Study ' + windows.map((w) => `${w.start}–${w.end}`).join(', ') : '');
  const scan = scans.get(selDate) ?? { date: selDate, now, slices: [], status: 'idle' };
  const timeline = seatDayTimeline(spot.id, scan, { bookings: activeBookingsFor(active), windows });
  const running = scan.status === 'running';
  const slot = selectedStudySlot();
  renderDayTimeline($('day-timeline'), {
    from: '08:00',
    to: '22:00',
    // Slices with no answer are "Not checked" unless a scan is still working through them.
    slices: timeline.slices.map((s) => (s.state === 'pending' && !running ? { ...s, state: 'unknown' } : s)),
    bookings: timeline.bookings,
    windows,
    selectedWindow: slot ? { start: slot.start, end: slot.end } : undefined,
    now: selDate === now.date ? now.time : undefined,
  });

  const progress = $('timeline-progress');
  progress.textContent = running ? 'Checking ' + Math.min(scan.done + 1, scan.total) + ' of ' + scan.total + '…'
    : scan.status === 'done' ? 'Checked ' + formatZurichTime(scan.finishedAt)
      : scan.status === 'waiting-portal' ? 'Waiting for Book it'
        : scan.status === 'paused' || scan.status === 'rate-limit' ? 'Paused' : '';
  progress.title = scan.status === 'paused' ? 'Paused while Book it is in front'
    : scan.status === 'rate-limit' ? 'Too many Book it searches. Select a desk again in a few minutes.' : '';
}

/**
 * Start the day scan when a desk is selected. Scans paused because Book it was in front or hit the
 * rate limit restart only on a new desk selection; scans waiting for sign-in resume once Book it is ready.
 */
function maybeStartScan({ restartPaused = false, resumeWaiting = false } = {}) {
  if (scanActive || !state || portalStatus !== 'ready' || !selDate || !activeInspectedSpot()) return;
  const previous = scans.get(selDate);
  const age = previous ? Date.now() - previous.startedAt : Infinity;
  if (previous?.status === 'running') return;
  if (previous?.status === 'done' && age < 15 * MINUTE) return;
  if (previous?.status === 'rate-limit' && age < 10 * MINUTE) return;
  if (previous?.status === 'paused' && !restartPaused) return;
  if (previous?.status === 'rate-limit' && !restartPaused) return;
  if (previous?.status === 'waiting-portal' && !resumeWaiting && !restartPaused) return;
  const scan = {
    date: selDate, now: nowInZurich(), slices: [], status: 'running', done: 0, total: 0, startedAt: Date.now(),
  };
  scans.set(selDate, scan);
  scanActive = scan;
  void runDayScan(scan);
}

async function runDayScan(scan) {
  const slots = dayScanSlices(scan.date, scan.now);
  scan.total = slots.length;
  renderTimeline();
  try {
    for (const slot of slots) {
      if (selDate !== scan.date || !activeInspectedSpot()) {
        scan.status = 'cancelled'; // finished slices stay cached in the worker for 15 minutes
        return;
      }
      try {
        const { slice } = await request('check-slice', { ...slot, auto: true });
        scan.slices.push({ start: slot.start, end: slot.end, status: 'complete', seats: slice.seats.map((s) => s.seat) });
      } catch (error) {
        scan.slices.push({ start: slot.start, end: slot.end, status: 'error', code: error.code });
        if (SCAN_STOP_CODES.has(error.code)) {
          scan.status = error.code === 'rate-limit' ? 'rate-limit'
            : error.code === 'portal-in-use' ? 'paused' : 'waiting-portal';
          if (scan.status === 'waiting-portal') void refreshPortalStatus({ force: true });
          return;
        }
      }
      scan.done += 1;
      renderTimeline();
    }
    scan.status = 'done';
    scan.finishedAt = new Date().toISOString();
  } finally {
    if (scan.status === 'running') scan.status = 'cancelled';
    scanActive = null;
    renderTimeline();
    maybeStartScan();
  }
}

// ---------------------------------------------------------------------------------------------
// Seats page

function renderNextBooking(bookings, now) {
  const next = bookings.find(({ date, end }) => date > now.date || (date === now.date && end > now.time));
  nextUpcomingBooking = next ?? null;
  $('next-booking').replaceChildren(...(next ? [
    textElement('strong', next.seat), shortDay(next.date) + ' · ' + interval(next.start, next.end),
  ] : ['No upcoming booking recorded.']));
  $('locate-next-booking').hidden = !next;
}

function updateFloorButtons(mode) {
  $('btn-stack').setAttribute('aria-pressed', String(mode === 'stacked'));
  $('btn-eg').setAttribute('aria-pressed', String(mode === 'eg'));
  $('btn-og').setAttribute('aria-pressed', String(mode === 'og'));
  $('zoom-group').hidden = currentView === 'list' || mode === 'stacked';
}

function updateZoomButtons(zoom) {
  $('zoom-reset').textContent = Math.round(zoom * 100) + '%';
  $('zoom-out').disabled = zoom <= 1;
  $('zoom-in').disabled = zoom >= 2.4;
}

function setView(view) {
  currentView = view === 'list' ? 'list' : 'map';
  $('view-map').setAttribute('aria-pressed', String(currentView === 'map'));
  $('view-list').setAttribute('aria-pressed', String(currentView === 'list'));
  $('map-panel').hidden = currentView !== 'map';
  $('list-panel').hidden = currentView !== 'list';
  $('btn-stack').parentElement.hidden = currentView === 'list'; // the list has its own floor filter
  if (currentView === 'list' && favouriteMode) setFavouriteMode(false);
  $('fav-mode').parentElement.hidden = currentView === 'list';
  const mode = mapReady ? map.getMode() : 'stacked';
  $('zoom-group').hidden = currentView === 'list' || mode === 'stacked';
  if (currentView === 'map' && mapReady) {
    map.setZoom(map.getZoom());
  }
}

function activeInspectedSpot() {
  if (selectedSpot) {
    return catalog.byId.get(selectedSpot.id) ?? selectedSpot;
  }
  if (selectedUnmappedId) {
    const floor = floorFromSeatId(selectedUnmappedId);
    const snapshot = activeSnapshotForView();
    const availInfo = snapshot ? snapshotStatusForSeat(selectedUnmappedId, snapshot) : null;
    return {
      id: selectedUnmappedId,
      floor,
      floorLabel: floorParts(floor)[0] ?? '',
      furniture: availInfo?.seatType || '',
      bookable: Boolean(availInfo?.returned),
      unmapped: true,
    };
  }
  return null;
}

/** Status line for a desk against the selected window, snapshot and recorded bookings. */
function seatStatus(spot, analysis, snapshot) {
  const slot = selectedStudySlot();
  if (slot) {
    const mine = analysis.bookingsForSeat.find((b) => b.date === slot.date && b.start < slot.end && slot.start < b.end);
    if (mine) return { state: 'mine', text: 'Your booking ' + interval(mine.start, mine.end) };
  }
  if (!snapshot || !slot) return { state: 'none', text: 'Not checked yet' };
  const info = snapshotStatusForSeat(spot.id, snapshot);
  const when = interval(slot.start, slot.end);
  if (!info.returned) return { state: 'not-listed', text: 'Not listed as free for ' + when };
  const checked = formatZurichTime(info.checkedAt);
  if (info.status === 'excluded') return { state: 'free', text: 'Free, but your profile excludes this type' };
  if (info.status === 'outside-preferences') return { state: 'free', text: 'Free ' + when + ' · not in your preferences' };
  return { state: 'free', text: 'Free ' + when + ' · checked ' + checked };
}

function renderInspector() {
  if (!state) return;
  const spot = activeInspectedSpot();
  $('inspector-empty').hidden = Boolean(spot);
  $('seat-meta').hidden = !spot;
  if (!spot) {
    setMessage('fav-message', '');
    renderNextBooking(activeBookingsFor(profile()), nowInZurich());
    renderSuggestion();
    return;
  }

  const active = profile();
  const bookings = activeBookingsFor(active);
  const analysis = analyzeSeat(spot, active, bookings);
  const snapshot = activeSnapshotForView();

  $('seat-id').textContent = spot.id;
  $('seat-floor').textContent = [...floorParts(spot.floor, spot.floorLabel), deskKind(spot)].join(' · ');
  const status = seatStatus(spot, analysis, snapshot);
  $('seat-status').dataset.state = status.state;
  $('seat-status').textContent = status.text;

  const showBroad = !analysis.isExactFavourite && analysis.broadMatches.length > 0;
  $('seat-broad-notice').hidden = !showBroad;
  if (showBroad) {
    $('seat-broad-notice').textContent = 'Still matched by profile rule: ' + analysis.broadMatches.join(', ');
  }

  const summary = $('seat-booking-summary');
  summary.hidden = analysis.bookingsForSeat.length === 0;
  $('seat-booking-list').replaceChildren(...analysis.bookingsForSeat.map((entry) =>
    textElement('li', periodText(entry) + (entry.source === 'legacy-hsg' ? ' · Imported' : ''))));

  const exact = isExactSeatId(spot.id);
  const toggle = $('toggle-favourite');
  toggle.hidden = !exact;
  toggle.setAttribute('aria-pressed', String(analysis.isExactFavourite));
  toggle.querySelector('span').textContent = analysis.isExactFavourite ? 'Favourite #' + analysis.favouriteRank : 'Favourite';
  $('fav-order-btns').hidden = !analysis.isExactFavourite;
  if (analysis.isExactFavourite) {
    $('fav-rank').textContent = 'Position ' + analysis.favouriteRank + ' of ' + active.seats.length;
    $('move-fav-up').disabled = analysis.favouriteIndex <= 0;
    $('move-fav-down').disabled = analysis.favouriteIndex >= active.seats.length - 1;
  }

  const slot = selectedStudySlot();
  const useDesk = $('use-desk');
  useDesk.hidden = !(slot && exact && (spot.unmapped || spot.bookable));
  if (!useDesk.hidden) {
    useDesk.textContent = 'Use for ' + interval(slot.start, slot.end);
    useDesk.setAttribute('aria-pressed', String(deskChoice.get(windowKey(slot)) === normalizeSeatId(spot.id)));
  }

  renderTimeline();
  maybeStartScan();
}

function inspectUnmappedSeat(seatId) {
  const normalized = normalizeSeatId(seatId);
  selectedSpot = null;
  selectedUnmappedId = normalized;
  if (mapReady) map.clearSelection();
  setMessage('fav-message', '');
  renderInspector();
  syncDeskListSelection();
  maybeStartScan({ restartPaused: true });
}

function renderUnmappedCard() {
  if (!state || !mapReady) return;
  const active = profile();
  const bookings = activeBookingsFor(active);
  const { favouriteIds, bookingEntries } = collectUnmappedSeats(active, bookings, catalog.byId);
  const snapshot = activeSnapshotForView();
  const snapshotEntries = unmappedSnapshotEntries(snapshot);
  const snapshotMap = new Map(snapshotEntries.map((entry) => [normalizeSeatId(entry.seat), entry]));

  const favSet = new Set(favouriteIds);
  const bookedSet = new Set(bookingEntries);
  const combined = [...favouriteIds];
  for (const seatId of bookingEntries) {
    if (!favSet.has(seatId)) combined.push(seatId);
  }
  for (const entry of snapshotEntries) {
    const seatId = normalizeSeatId(entry.seat);
    if (availabilityFilter === 'matches' && entry.status !== 'eligible' && !favSet.has(seatId) && !bookedSet.has(seatId)) {
      continue;
    }
    if (!favSet.has(seatId) && !bookedSet.has(seatId)) {
      combined.push(seatId);
    }
  }

  $('unmapped-card').hidden = combined.length === 0;
  $('unmapped-list').replaceChildren(...combined.map((seatId) => {
    const row = document.createElement('li');
    const snapEntry = snapshotMap.get(seatId);
    const snapTag = snapEntry
      ? (snapEntry.status === 'eligible' ? 'Free' : snapEntry.status === 'excluded' ? 'Free · excluded type' : 'Free · not in preferences')
      : '';
    const tags = [
      favSet.has(seatId) ? 'Favourite' : '',
      bookedSet.has(seatId) ? 'Your booking' : '',
      snapTag,
    ].filter(Boolean).join(' · ');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'row-button';
    btn.append(textElement('strong', seatId), textElement('span', tags || 'Position not mapped', 'caption'));
    btn.onclick = () => {
      inspectUnmappedSeat(seatId);
      scrollToInspector();
    };
    row.append(btn);
    return row;
  }));
}

function syncDeskListSelection() {
  const currentId = selectedSpot?.id ?? selectedUnmappedId ?? '';
  const currentKey = currentId ? normalizeKey(currentId) : '';
  for (const btn of $('desk-list').querySelectorAll('button[role="option"]')) {
    btn.setAttribute('aria-selected', String(Boolean(currentKey) && btn.dataset.spotKey === currentKey));
  }
}

function deskRowCaption(analysis, snapInfo) {
  const parts = [];
  if (snapInfo?.status === 'eligible') parts.push('Free');
  else if (snapInfo?.status === 'outside-preferences') parts.push('Free · not in preferences');
  else if (snapInfo?.status === 'excluded') parts.push('Free · excluded type');
  if (analysis.isExactFavourite) parts.push('Favourite #' + analysis.favouriteRank);
  if (analysis.bookingsForSeat.length > 0) parts.push('Your booking');
  if (analysis.isExcluded && snapInfo?.status !== 'excluded') parts.push('Excluded type');
  return parts.join(' · ');
}

function renderDeskList() {
  if (!state || !mapReady) return;
  const active = profile();
  const bookings = activeBookingsFor(active);
  const floor = $('list-floor').value;
  const filter = $('list-filter').value;
  const query = $('list-search').value;
  const snapshot = activeSnapshotForView();

  let candidates = catalog.spots;
  let snapshotByKey = null;
  if (snapshot) {
    snapshotByKey = new Map(snapshot.seats.map((entry, order) => [normalizeKey(entry.seat), { entry, order }]));
    const unmappedSpots = unmappedSnapshotEntries(snapshot).map((entry) => {
      const seatFloor = floorFromSeatId(entry.seat);
      return {
        id: normalizeSeatId(entry.seat),
        floor: seatFloor,
        floorLabel: floorParts(seatFloor)[0] ?? '',
        furniture: entry.seatType || '',
        bookable: true,
        unmapped: true,
      };
    });
    if (unmappedSpots.length > 0) {
      candidates = [...catalog.spots, ...unmappedSpots];
    }
  }

  let matches = filterCatalog(candidates, { floor, filter, query, profile: active, bookings });
  if (snapshot && snapshotByKey) {
    matches = matches
      .filter((spot) => {
        const info = snapshotByKey.get(normalizeKey(spot.id));
        if (!info) return false;
        return availabilityFilter === 'matches' ? info.entry.status === 'eligible' : true;
      })
      .sort((a, b) => snapshotByKey.get(normalizeKey(a.id)).order - snapshotByKey.get(normalizeKey(b.id)).order);
  }

  const selectedKey = normalizeKey(selectedSpot?.id ?? selectedUnmappedId ?? '');

  if (snapshot) {
    if (matches.length === 0) {
      const total = snapshot.counts?.total ?? snapshot.seats.length;
      const eligible = snapshot.counts?.eligible
        ?? snapshot.seats.filter((entry) => entry.status === 'eligible').length;
      if (total === 0) {
        $('list-summary').textContent = 'Book it returned no seats for this window.';
      } else if (availabilityFilter === 'matches' && eligible === 0) {
        $('list-summary').textContent = 'No returned seats match your preferences.';
      } else {
        $('list-summary').textContent = 'No returned desks match these filters.';
      }
    } else {
      $('list-summary').textContent = `${matches.length} ${matches.length === 1 ? 'returned desk' : 'returned desks'} shown`;
    }
  } else {
    $('list-summary').textContent = matches.length === 0
      ? 'No desks match these filters.'
      : `${matches.length} ${matches.length === 1 ? 'desk' : 'desks'} shown`;
  }

  $('desk-list').replaceChildren(...matches.map((spot) => {
    const analysis = analyzeSeat(spot, active, bookings);
    const snapInfo = snapshotByKey?.get(normalizeKey(spot.id))?.entry ?? null;
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'desk-row-btn';
    btn.setAttribute('role', 'option');
    const key = normalizeKey(spot.id);
    btn.dataset.spotKey = key;
    btn.setAttribute('aria-selected', String(Boolean(selectedKey) && key === selectedKey));

    const main = document.createElement('span');
    main.className = 'desk-row-main';
    const title = document.createElement('span');
    title.className = 'desk-row-title';
    title.append(textElement('strong', spot.id));
    if (spot.floor) title.append(textElement('span', spot.floor.toUpperCase(), 'floor-tag'));
    main.append(title, textElement('span', deskKind(spot), 'desk-row-sub'));

    btn.append(main, textElement('span', deskRowCaption(analysis, snapInfo), 'desk-row-tags'));
    btn.onclick = () => {
      if (spot.unmapped) {
        inspectUnmappedSeat(spot.id);
        return;
      }
      selectedUnmappedId = null;
      setMessage('fav-message', '');
      const res = map.selectSpotById(spot.id, { switchFloor: true });
      if (!res.ok) {
        selectedSpot = spot;
        renderInspector();
        maybeStartScan({ restartPaused: true });
      }
      syncDeskListSelection();
    };
    return btn;
  }));
}

function syncMapWorkspace() {
  if (!state) return;
  const active = profile();
  const bookings = activeBookingsFor(active);
  const snapshot = activeSnapshotForView();
  // Favourite spots mode shows favourites only, so a click's effect is visible at once.
  map.updateOverlays(favouriteMode
    ? { profile: active, bookings: [], snapshot: null, availabilityFilter }
    : { profile: active, bookings, snapshot, availabilityFilter });
  if (mapReady) {
    renderUnmappedCard();
    renderDeskList();
  }
  renderInspector();
}

function setFavouriteMode(on) {
  favouriteMode = Boolean(on);
  $('fav-mode').setAttribute('aria-pressed', String(favouriteMode));
  $('fav-mode-message').hidden = !favouriteMode;
  if (favouriteMode) {
    setView('map');
    const count = state ? profile().seats.length : 0;
    setMessage('fav-mode-message', `Click desks to add or remove favourites. ${count} of ${MAX_FAVOURITES} used.`);
  }
  if (mapReady) {
    map.setFavouriteMode(favouriteMode);
    if (favouriteMode && map.getMode() === 'stacked') map.setMode('eg', false);
  }
  syncMapWorkspace();
}

function toggleFavouriteFromMap(spot) {
  if (!spot || !state) return;
  if (!spot.bookable) {
    setMessage('fav-mode-message', `${spot.id} is not bookable, so it cannot be a favourite.`, true);
    return;
  }
  favouriteQueue = favouriteQueue.then(async () => {
    try {
      const wasFavourite = analyzeSeat(spot, profile(), []).isExactFavourite;
      const nextSeats = toggleFavouriteSeat(profile().seats, spot.id);
      await saveProfile(
        { seats: nextSeats },
        'fav-mode-message',
        `${wasFavourite ? 'Removed' : 'Added'} ${spot.id}. ${nextSeats.length} of ${MAX_FAVOURITES} used.`,
      );
    } catch (error) {
      setMessage('fav-mode-message', error.message, true);
    }
  });
}

function scrollToInspector() {
  const target = $('seat-meta');
  if (!target.hidden) {
    target.scrollIntoView?.({ block: 'nearest' });
    $('seat-id').focus({ preventScroll: true });
  }
}

async function locateSeat(seatId) {
  if (favouriteMode) setFavouriteMode(false); // locating shows a booking or match, so normal selection and colours return
  if (location.hash !== '#seats' && location.hash !== '') {
    suppressHashRoute = true;
    location.hash = '#seats';
  }
  route(false);
  setView('map');
  setMessage('fav-message', '');
  try {
    await mapInitPromise;
  } catch {
    inspectUnmappedSeat(seatId);
    scrollToInspector();
    return;
  }
  const result = map.selectSpotById(seatId, { switchFloor: true, moveFocus: false });
  if (result.ok) {
    selectedUnmappedId = null;
    selectedSpot = result.spot;
    renderInspector();
    syncDeskListSelection();
    maybeStartScan({ restartPaused: true });
  } else {
    inspectUnmappedSeat(seatId);
  }
  scrollToInspector();
}

// ---------------------------------------------------------------------------------------------
// Schedule page

function weekLabel(start) {
  const end = addDays(start, 6);
  const day = (date) => Number(date.slice(8));
  return start.slice(0, 7) === end.slice(0, 7)
    ? `${day(start)} – ${day(end)} ${monthShort(end)} ${end.slice(0, 4)}`
    : `${day(start)} ${monthShort(start)} – ${day(end)} ${monthShort(end)} ${end.slice(0, 4)}`;
}

function renderSchedule() {
  if (!state) return;
  const active = profile();
  const today = nowInZurich().date;
  weekAnchor ??= weekStart(today);
  $('week-label').textContent = weekLabel(weekAnchor);
  const days = weekDates(weekAnchor).map((date) => ({
    date,
    weekday: weekdayShort(date),
    dayNumber: Number(date.slice(8)),
    monthLabel: monthShort(date),
    isToday: date === today,
    dateSpecific: isDateSpecific(active, date),
    isPast: date < today,
    windows: windowsOn(active, date),
  }));
  // Widen the visible hours when a window falls outside 07:00-23:00.
  let from = '07:00';
  let to = '23:00';
  for (const { windows } of days) {
    for (const w of windows) {
      if (w.start < from) from = w.start.slice(0, 2) + ':00';
      if (w.end > to) to = w.end.endsWith(':00') ? w.end : String(Number(w.end.slice(0, 2)) + 1).padStart(2, '0') + ':00';
    }
  }
  weekCalendar.render({ days, from, to, scrollTo: '08:00' });
}

const weekCalendar = createWeekCalendar($('week-calendar'), {
  onSave: async ({ date, start, end, repeat, original }) => {
    const { weekly, overrides } = saveWindow(profile(), { date, start, end, repeat, original });
    await saveProfile({ weekly, overrides }, 'schedule-message', 'Study window saved.');
  },
  onDelete: async ({ date, start, end, scope }) => {
    const { weekly, overrides } = deleteWindow(profile(), { date, start, end, scope });
    await saveProfile({ weekly, overrides }, 'schedule-message', 'Study window removed.');
  },
  onReset: async (date) => {
    const { weekly, overrides } = resetDate(profile(), date);
    await saveProfile({ weekly, overrides }, 'schedule-message', 'Reset to your weekly hours.');
  },
});

// ---------------------------------------------------------------------------------------------
// Bookings and settings

function showBookings(bookings, now) {
  $('no-bookings').hidden = bookings.length !== 0;
  const isUpcoming = ({ date, end }) => date > now.date || (date === now.date && end > now.time);
  const upcoming = bookings.filter(isUpcoming).sort(byStart);
  const past = bookings.filter((b) => !isUpcoming(b)).sort(byStart).reverse();
  const row = (entry) => {
    const li = document.createElement('li');
    // Only the exception gets a note: every other booking was recorded here.
    li.append(
      textElement('span', entry.seat, 'booking-seat'),
      textElement('span', periodText(entry), 'booking-when'),
      ...(entry.source === 'legacy-hsg' ? [textElement('span', 'Imported from the old assistant', 'booking-source')] : []),
      buttonElement('Show on map', 'button', () => void locateSeat(entry.seat)),
    );
    return li;
  };
  const group = (title, list) => (list.length ? [textElement('li', title, 'booking-group-title'), ...list.map(row)] : []);
  $('booking-list').replaceChildren(...group('Upcoming', upcoming), ...group('Past', past));
}

function renderFavouriteOrderList(active) {
  const list = $('fav-order-list');
  const exactItems = [];
  active.seats.forEach((entry, index) => {
    if (isExactSeatId(entry)) {
      exactItems.push({ seatId: normalizeSeatId(entry), index });
    }
  });
  $('fav-order-empty').hidden = exactItems.length !== 0;
  list.replaceChildren(...exactItems.map(({ seatId, index }) => {
    const item = document.createElement('li');
    item.className = 'fav-order-item';

    const label = textElement('span', seatId + ' ', 'fav-order-label');
    const floor = floorFromSeatId(seatId);
    if (floor) label.append(textElement('span', floor.toUpperCase(), 'floor-tag'));

    const actions = document.createElement('span');
    actions.className = 'fav-order-actions';
    const move = (delta, text) => {
      const btn = buttonElement(text, 'button-small', () => action('preferences-message', async () => {
        await saveProfile({ seats: moveFavouriteSeat(profile().seats, seatId, delta) }, 'preferences-message', 'Favourite order updated.');
      }));
      btn.setAttribute('aria-label', `Move ${seatId} ${text.toLowerCase()}`);
      btn.disabled = delta < 0 ? index <= 0 : index >= active.seats.length - 1;
      return btn;
    };
    const remove = buttonElement('Remove', 'button-small', () => action('preferences-message', async () => {
      await saveProfile({ seats: toggleFavouriteSeat(profile().seats, seatId) }, 'preferences-message', 'Removed from favourites.');
    }));
    remove.setAttribute('aria-label', `Remove ${seatId} from favourites`);

    actions.append(move(-1, 'Up'), move(1, 'Down'), remove);
    item.append(label, actions);
    return item;
  }));
}

function showPreferences(active) {
  const form = $('preferences-form');
  for (const name of ['name', 'seats', 'excludedTypes', 'minMinutes']) {
    inputOf(form, name).value = Array.isArray(active[name]) ? active[name].join('\n') : active[name];
  }
  inputOf(form, 'fallback').checked = active.fallback;
  renderFavouriteOrderList(active);
}

function render(next) {
  const previous = state && profile();
  state = next;
  const active = profile();
  const switched = previous?.id !== active.id;
  const changed = (field) => switched || JSON.stringify(previous[field]) !== JSON.stringify(active[field]);
  const now = nowInZurich();
  const bookings = activeBookingsFor(active);

  $('profile-name').textContent = active.name;
  if (ensureSelection(active, now)) {
    availabilityEpoch += 1;
    lastAvailabilityError = null;
    availabilityFilter = 'all';
  }
  renderTimeBar();
  showBookings(bookings, now);
  $('profile-picker').replaceChildren(...state.profiles.map(({ id, name }) => new Option(name, id, false, id === active.id)));
  if (switched) {
    $('booking-form').reset();
    inputOf($('booking-form'), 'date').value = now.date;
  }
  if (['name', 'seats', 'excludedTypes', 'minMinutes', 'fallback'].some(changed)) showPreferences(active);
  $('import-controls').hidden = state.importedLegacy;
  if (state.importedLegacy) $('import-availability').textContent = 'Legacy data has already been imported into this browser profile.';
  renderSchedule();
  syncMapWorkspace();
  renderAvailabilityControls();
  maybeAutoCheck();
}

async function saveProfile(updates, message, success) {
  const baseProfile = profile();
  const { state: saved } = await request('save-profile', { profile: { ...baseProfile, ...updates }, baseProfile });
  clearSnapshotState();
  render(saved);
  setMessage(message, success);
}

function submit(id, message, handler) {
  $(id).onsubmit = (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    void action(message, () => handler(form, Object.fromEntries(new FormData(form))));
  };
}

// ---------------------------------------------------------------------------------------------
// Wiring

const map = createA09Map({
  stageWrap: $('stage-wrap'),
  stage: $('stage'),
  onSelectSpot(spot) {
    selectedSpot = spot ?? null;
    if (spot) selectedUnmappedId = null;
    setMessage('fav-message', '');
    renderInspector();
    syncDeskListSelection();
    if (spot) maybeStartScan({ restartPaused: true });
  },
  onModeChange(mode, moveFocus) {
    selectedUnmappedId = null;
    updateFloorButtons(mode);
    renderInspector();
    if (moveFocus) {
      const target = mode === 'stacked' ? $('btn-stack') : mode === 'eg' ? $('btn-eg') : $('btn-og');
      target?.focus({ preventScroll: true });
    }
  },
  onZoomChange(zoom) {
    updateZoomButtons(zoom);
  },
  onFavouriteToggle: toggleFavouriteFromMap,
  onError(error) {
    $('stage-wrap').hidden = true;
    $('map-error').hidden = false;
    setMessage('map-error', 'Could not load the A09 floor map. ' + (error?.message || ''), true);
  },
});

const mapInitPromise = map.init().then(() => {
  mapReady = true;
  catalog = map.getCatalog();
  if (favouriteMode) setFavouriteMode(true);
  catalogKeySet = new Set(catalog.spots.map((spot) => normalizeKey(spot.id)));
  $('stage-wrap').hidden = false;
  $('map-error').hidden = true;
  if (state) syncMapWorkspace();
}).catch((error) => {
  $('stage-wrap').hidden = true;
  $('map-error').hidden = false;
  setMessage('map-error', 'Could not load the A09 floor map. ' + (error?.message || ''), true);
});

$('refresh-availability').onclick = () => void runAvailabilityCheck({ auto: false });
$('portal-action').onclick = (event) => {
  if (event.currentTarget.dataset.kind === 'sign-in') void openPortal('sign-in');
  else void runAvailabilityCheck({ auto: false });
};
$('open-portal').onclick = () => void openPortal();
$('filter-all-returned').onclick = () => {
  if (availabilityFilter === 'all') return;
  availabilityFilter = 'all';
  syncAvailabilityUI();
};
$('filter-matches-profile').onclick = () => {
  if (availabilityFilter === 'matches') return;
  availabilityFilter = 'matches';
  syncAvailabilityUI();
};
$('locate-next-booking').onclick = () => {
  if (nextUpcomingBooking) void locateSeat(nextUpcomingBooking.seat);
};
$('nearby-desks').onchange = (event) => {
  const slot = selectedStudySlot();
  if (!slot) return;
  const key = windowKey(slot);
  if (event.currentTarget.checked) nearbyOn.add(key);
  else nearbyOn.delete(key);
  renderSuggestion();
};
$('exact-only').onchange = (event) => {
  const slot = selectedStudySlot();
  if (!slot) return;
  const key = windowKey(slot);
  if (event.currentTarget.checked) exactOnly.add(key);
  else exactOnly.delete(key);
  renderSuggestion();
};

$('btn-stack').onclick = () => {
  setView('map');
  if (mapReady) map.setMode('stacked', true);
};
$('btn-eg').onclick = () => {
  setView('map');
  if (mapReady) map.setMode('eg', true);
};
$('btn-og').onclick = () => {
  setView('map');
  if (mapReady) map.setMode('og', true);
};
$('fav-mode').onclick = () => setFavouriteMode(!favouriteMode);
$('view-map').onclick = () => setView('map');
$('view-list').onclick = () => setView('list');

$('zoom-in').onclick = () => { if (mapReady) map.setZoom(Math.round((map.getZoom() + 0.2) * 10) / 10); };
$('zoom-out').onclick = () => { if (mapReady) map.setZoom(Math.round((map.getZoom() - 0.2) * 10) / 10); };
$('zoom-reset').onclick = () => { if (mapReady) map.setZoom(1); };

$('list-floor').onchange = () => renderDeskList();
$('list-filter').onchange = () => renderDeskList();
$('list-search').oninput = () => renderDeskList();

$('seat-close').onclick = () => {
  if (mapReady) map.clearSelection();
  selectedSpot = null;
  selectedUnmappedId = null;
  renderInspector();
  syncDeskListSelection();
  const stage = $('stage-wrap');
  if (!stage.hasAttribute('tabindex')) stage.tabIndex = -1;
  stage.focus({ preventScroll: true });
};

$('toggle-favourite').onclick = () => action('fav-message', async () => {
  const spot = activeInspectedSpot();
  if (!spot) return;
  const wasFavourite = analyzeSeat(spot, profile(), []).isExactFavourite;
  const nextSeats = toggleFavouriteSeat(profile().seats, spot.id);
  await saveProfile(
    { seats: nextSeats },
    'fav-message',
    wasFavourite ? 'Removed from favourites.' : 'Added to favourites.',
  );
});

for (const [id, delta] of [['move-fav-up', -1], ['move-fav-down', 1]]) {
  $(id).onclick = () => action('fav-message', async () => {
    const spot = activeInspectedSpot();
    if (!spot) return;
    await saveProfile({ seats: moveFavouriteSeat(profile().seats, spot.id, delta) }, 'fav-message', 'Favourite order updated.');
  });
}

$('use-desk').onclick = () => {
  const slot = selectedStudySlot();
  const spot = activeInspectedSpot();
  if (!slot || !spot) return;
  const key = windowKey(slot);
  const id = normalizeSeatId(spot.id);
  if (deskChoice.get(key) === id) deskChoice.delete(key);
  else deskChoice.set(key, id);
  renderInspector();
};

$('open-portal-seat').onclick = () => action('fav-message', async () => {
  await request('open-portal');
  setMessage('fav-message', 'Book it opened in a separate tab.');
});

$('week-prev').onclick = () => { weekAnchor = addDays(weekAnchor, -7); renderSchedule(); };
$('week-next').onclick = () => { weekAnchor = addDays(weekAnchor, 7); renderSchedule(); };
$('week-today').onclick = () => { weekAnchor = weekStart(nowInZurich().date); renderSchedule(); };
$('new-window').onclick = () => {
  const today = nowInZurich().date;
  weekCalendar.openNew(weekDates(weekAnchor).includes(today) ? today : weekAnchor);
};

submit('booking-form', 'booking-message', async (form, booking) => {
  const { state: saved } = await request('record-booking', { booking, profileId: profile().id });
  clearSnapshotState();
  render(saved);
  form.reset();
  inputOf(form, 'date').value = booking.date;
  setMessage('booking-message', 'Booking added to your local journal.');
});
submit('profile-form', 'profile-message', async (form, { name }) => {
  const { state: saved } = await request('create-profile', { name });
  clearSnapshotState();
  render(saved);
  form.reset();
  setMessage('profile-message', 'Profile added.');
});
$('profile-picker').onchange = (event) => {
  const id = event.currentTarget.value;
  void action('profile-message', async () => {
    try {
      const { state: saved } = await request('activate-profile', { id });
      clearSnapshotState();
      render(saved);
      setMessage('profile-message', 'Active profile changed.');
    } catch (error) {
      $('profile-picker').value = state.activeProfileId;
      throw error;
    }
  });
};
submit('preferences-form', 'preferences-message', async (_, fields) => {
  const lines = (value) => value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  await saveProfile({
    name: fields.name, seats: lines(fields.seats), excludedTypes: lines(fields.excludedTypes),
    fallback: fields.fallback === 'on', minMinutes: Number(fields.minMinutes),
  }, 'preferences-message', 'Seat preferences saved.');
});

$('legacy-file').onchange = async (event) => {
  const check = ++importCheck;
  const [file] = event.currentTarget.files;
  importCandidate = undefined;
  $('commit-import').hidden = true;
  setMessage('import-summary', '');
  setMessage('import-result', '');
  if (!file) return;
  try {
    if (file.size > 2 * 1024 * 1024) throw new Error('Choose a legacy JSON copy smaller than 2 MB.');
    let legacy;
    try {
      legacy = JSON.parse(await file.text());
    } catch {
      throw new Error('This file is not readable JSON.');
    }
    const { counts } = await request('preview-import', { legacy });
    if (check !== importCheck) return;
    importCandidate = legacy;
    const label = (count, one, many) => count + ' ' + (count === 1 ? one : many);
    setMessage('import-summary', 'Ready to import: ' + [
      label(counts.profiles, 'profile', 'profiles'), label(counts.windows, 'study window', 'study windows'),
      label(counts.overrides, 'date override', 'date overrides'), label(counts.bookings, 'HSG journal entry', 'HSG journal entries'),
    ].join(', ') + '.');
    $('commit-import').hidden = false;
  } catch (error) {
    if (check === importCheck) setMessage('import-summary', error.message, true);
  }
};
$('commit-import').onclick = () => action('import-result', async () => {
  if (!importCandidate) return;
  $('legacy-file').disabled = true;
  try {
    const { state: saved } = await request('import', { legacy: importCandidate });
    importCandidate = undefined;
    $('legacy-file').value = '';
    clearSnapshotState();
    render(saved);
    setMessage('import-result', 'Legacy data imported. The original file was not changed.');
    $('import-heading').tabIndex = -1;
    $('import-heading').focus();
  } finally {
    $('legacy-file').disabled = false;
  }
});

document.querySelector('.skip').onclick = (event) => {
  event.preventDefault();
  $('main').focus();
};
window.addEventListener('hashchange', () => {
  if (suppressHashRoute) {
    suppressHashRoute = false;
    return;
  }
  if (state) route(true);
});

function releaseRefusedChecks() {
  for (const key of refusedInUse) attempted.delete(key);
  refusedInUse.clear();
}

window.addEventListener('focus', () => {
  releaseRefusedChecks();
  void refreshPortalStatus();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    releaseRefusedChecks();
    dropShiftErrors();
    void (async () => {
      await refreshPortalStatus();
      recheckIfStale();
    })();
  } else {
    clearPortalRetry();
  }
});
chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === 'portal-changed') void refreshPortalStatus({ force: true });
});

try {
  const initial = await request('read');
  currentSnapshot = initial.snapshot ?? null;
  render(initial.state);
  $('load-message').hidden = true;
  route(false);
  // Open Book it in the background once so a live session connects without a click; failure is fine.
  void request('ensure-portal').catch(() => {}).then(() => refreshPortalStatus({ force: true }));
} catch (error) {
  setMessage('load-message', 'Could not open your workspace. ' + error.message, true);
} finally {
  $('main').setAttribute('aria-busy', 'false');
}
