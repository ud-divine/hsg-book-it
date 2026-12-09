import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { calendarFileName, notify, notifyPreparation } from './notifications.mjs';
import { demoCandidates, withinLimits } from './planner.mjs';
import { createQueue } from './live-queue.mjs';
import { automationAllowed, containingWindow, effectiveWindows, freeTimeRanges, inBookingHorizon,
  releaseReached, validLiveSlot, verifiedReleaseTime, windowHasBooking, zurichClock } from './live-planner.mjs';
import { allowsSeat, seatKey } from './seat-rules.mjs';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const DATA = resolve(process.env.HSG_DATA_DIR || join(ROOT, 'data'));
const CALENDAR = join(DATA, 'calendrier');
const STATE = join(DATA, 'assistant.json');
const BRIDGE_KEY = join(DATA, 'chrome-bridge.key');
const days = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'];
const clock = () => zurichClock(Date.now());

function addDays(date, count) {
  const day = new Date(date + 'T00:00:00Z');
  day.setUTCDate(day.getUTCDate() + count);
  return day.toISOString().slice(0, 10);
}

class InputError extends Error {}
function requireInput(condition, message) {
  if (!condition) throw new InputError(message);
}
const isTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const isDate = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(+parsed) && parsed.toISOString().slice(0, 10) === value;
};
const isId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

function cleanText(value, maxLength, description) {
  requireInput(typeof value === 'string', description + ' is required.');
  const clean = value.trim();
  requireInput(clean.length > 0 && clean.length <= maxLength && !/[\u0000-\u001f\u007f]/.test(clean),
    description + ' is empty, too long, or contains an invalid character.');
  return clean;
}

function windows(value) {
  requireInput(Array.isArray(value) && value.length <= 3, 'Choose up to three time slots per day.');
  for (const slot of value) {
    requireInput(Array.isArray(slot) && slot.length === 2 && slot.every(isTime) && slot[0] < slot[1],
      'Each time slot must end after it starts.');
  }
  const sorted = value.map(slot => [...slot]).sort((a, b) => a[0].localeCompare(b[0]));
  requireInput(sorted.every((slot, index) => index === 0 || slot[0] >= sorted[index - 1][1]),
    'Time slots on the same day must be separate.');
  return sorted;
}

function cleanSettings(value) {
  requireInput(isObject(value) && ['demo', 'hsg'].includes(value.mode) && isTime(value.releaseTime),
    'Check the booking mode and release time.');
  requireInput(Array.isArray(value.profiles) && value.profiles.length >= 1 && value.profiles.length <= 20,
    'Add between one and 20 profiles.');
  const profiles = value.profiles.map(profile => {
    requireInput(isObject(profile) && isId(profile.id), 'Invalid profile.');
    requireInput(Array.isArray(profile.seats) && profile.seats.length <= 40, 'Add up to 40 preferred seats or types per profile.');
    const types = profile.excludedTypes ?? [];
    requireInput(Array.isArray(types) && types.length <= 40, 'Add up to 40 excluded seat types per profile.');
    requireInput(isObject(profile.weekly) && isObject(profile.overrides), 'Invalid schedule.');
    const overrides = Object.entries(profile.overrides);
    requireInput(overrides.length <= 365 && overrides.every(([date]) => isDate(date)),
      'Check the override dates.');
    const minMinutes = profile.minMinutes;
    requireInput(Number.isInteger(minMinutes) && minMinutes >= 15 && minMinutes <= 480,
      'The minimum booking length must be between 15 and 480 minutes.');
    const seats = profile.seats.map(seat => cleanText(seat, 120, 'Preferred seat or type'));
    const excludedTypes = types.map(type => cleanText(type, 120, 'Excluded seat type'));
    return {
      id: profile.id,
      name: cleanText(profile.name, 80, 'Profile name'),
      seats: [...new Set(seats)],
      excludedTypes: [...new Set(excludedTypes)],
      fallback: profile.fallback === true,
      autoSubmit: profile.autoSubmit === true,
      weekly: Object.fromEntries(days.map(day => [day, windows(profile.weekly[day] ?? [])])),
      overrides: Object.fromEntries(overrides.map(([date, slots]) => [date, windows(slots)])),
      minMinutes,
    };
  });
  requireInput(new Set(profiles.map(profile => profile.id)).size === profiles.length
    && profiles.some(profile => profile.id === value.activeProfileId), 'Select a valid profile.');
  return {
    activeProfileId: value.activeProfileId,
    profiles,
    mode: value.mode,
    auto: value.auto === true,
    releaseTime: value.releaseTime,
    releaseVerified: value.releaseVerified === true,
    libraryAutomationAllowed: value.libraryAutomationAllowed === true,
  };
}

const initial = {
  settings: {
    activeProfileId: 'perso',
    profiles: [{
      id: 'perso', name: 'My profile', seats: ['D-01', 'D-02'], excludedTypes: [], fallback: true, autoSubmit: false, minMinutes: 60,
      weekly: Object.fromEntries(days.map((day, i) => [day, i < 5 ? [['09:00', '12:00']] : []])),
      overrides: {},
    }],
    auto: false, mode: 'demo', releaseTime: '00:00', releaseVerified: false, libraryAutomationAllowed: false,
  },
  bookings: [], events: [], lastAuto: null, prepared: null,
};
let data = existsSync(STATE) ? JSON.parse(readFileSync(STATE, 'utf8')) : initial;
data.settings.releaseVerified = data.settings.releaseVerified === true;
data.settings.libraryAutomationAllowed = data.settings.libraryAutomationAllowed === true;
if (data.prepared && !data.prepared.submissionAt && !automationAllowed(data.settings)) {
  data.prepared.autoSubmit = false;
}
mkdirSync(DATA, { recursive: true });
try {
  writeFileSync(BRIDGE_KEY, randomBytes(24).toString('base64url'), { flag: 'wx' });
} catch (error) {
  if (error.code !== 'EEXIST') throw error;
}
const bridgeCode = readFileSync(BRIDGE_KEY, 'utf8').trim();
if (!/^[A-Za-z0-9_-]{32}$/.test(bridgeCode)) throw new Error('Invalid Chrome pairing code.');
let candidates = [];
let message = '';
let busy = false;

const integrationSettings = {
  pushover: Boolean(process.env.HSG_PUSHOVER_TOKEN || process.env.HSG_PUSHOVER_USER),
  icloudCalendarUrl: process.env.HSG_ICLOUD_CALENDAR_URL?.trim(),
  icloudCalendarName: process.env.HSG_ICLOUD_CALENDAR_NAME?.trim(),
};
const deliveryProfileName = process.env.HSG_DELIVERY_PROFILE_NAME?.trim();
const ownsDelivery = profileId => {
  if (!deliveryProfileName) return profileId === 'perso';
  const matches = data.settings.profiles.filter(item => item.name === deliveryProfileName);
  return matches.length === 1 && matches[0].id === profileId;
};
const live = createQueue({
  read: () => data,
  clock,
  recordScheduledAttempt: hsgSchedule => commit({ ...data, hsgSchedule }),
  status: text => { message = text; },
  requireInput,
  ready: slot => {
    const autoSubmit = slot.autoSubmit && profile().autoSubmit === true;
    const prepared = { ...slot, autoSubmit };
    const event = autoSubmit
      ? `${slot.seat} found. Chrome will submit the booking.`
      : `${slot.seat} is ready. Review and submit the booking in Chrome.`;
    commit({ ...data, prepared }, event);
    if (!autoSubmit && integrationSettings.pushover && ownsDelivery(prepared.profileId)) {
      notifyPreparation(prepared).catch(() => console.error('Could not send the review notification.'));
    }
  },
});

function commit(next, eventMessage) {
  if (eventMessage) {
    next.events = [{ time: new Date().toISOString(), message: eventMessage,
      profileId: next.settings.activeProfileId }, ...next.events].slice(0, 150);
  }
  mkdirSync(DATA, { recursive: true });
  const tmp = STATE + '.' + randomUUID() + '.tmp';
  writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n', { flag: 'wx' });
  renameSync(tmp, STATE);
  data = next;
  if (eventMessage) message = eventMessage;
}

function profile() {
  return data.settings.profiles.find(item => item.id === data.settings.activeProfileId);
}
function bookingsFor(source) {
  return data.bookings.filter(item => item.profileId === profile().id && item.source === source);
}
const hsgBookings = () => data.bookings.filter(item => item.source === 'hsg');

function canSubmit(prepared) {
  return data.settings.mode === 'hsg' && prepared?.profileId === data.settings.activeProfileId
    && automationAllowed(data.settings) && releaseReached(clock(), data.settings.releaseTime)
    && prepared.autoSubmit === true && profile().autoSubmit === true && !prepared.submissionAt;
}

const submissionWindowMs = 90_000;
const slotFields = ['date', 'start', 'end', 'seat'];
const sameSlot = (left, right) => slotFields.every(field => left[field] === right[field]);
const referenceKey = value => /^WRES\d{4,20}$/i.test(value) ? value.toUpperCase() : value;

function preparedPhase(prepared) {
  if (prepared.submissionIssue) return 'check';
  if (prepared.submissionAt) {
    return Date.now() - prepared.submissionAt < submissionWindowMs ? 'submitting' : 'check';
  }
  return canSubmit(prepared) ? 'automatic' : 'manual';
}

function claimSubmission(input) {
  const prepared = data.prepared;
  if (!live.portalReady() || !canSubmit(prepared) || prepared.id !== input?.id || !sameSlot(prepared, input)
    || seatKey(prepared.seatType) !== seatKey(input.seatType)) {
    return { allowed: false };
  }
  const selected = profile();
  const matchesSeat = allowsSeat(selected, prepared.seat, prepared.seatType);
  const existing = hsgBookings();
  const matchesSchedule = validLiveSlot(selected, clock(), existing, verifiedReleaseTime(data.settings), prepared);
  const window = containingWindow(selected, prepared);
  if (!matchesSeat || !matchesSchedule || !window || windowHasBooking(window, existing)) {
    commit({ ...data, prepared: { ...prepared, autoSubmit: false } },
      'The selected slot no longer matches the saved preferences. Review it in Book it.');
    return { allowed: false };
  }
  // Reserve a single submission attempt before issuing permission to click.
  commit({ ...data, prepared: { ...prepared, submissionAt: Date.now() } }, 'Submitting the booking in Chrome.');
  return { allowed: true };
}

function flagSubmission(input) {
  const prepared = data.prepared;
  if (prepared?.id === input?.id && prepared?.submissionAt && !prepared.submissionIssue) {
    commit({ ...data, prepared: { ...prepared, submissionIssue: true } },
      'Chrome could not verify submission. Check Book it before searching again.');
  }
  return { ok: true };
}

function nextScan() {
  const { mode, auto, releaseTime } = data.settings;
  if (mode === 'hsg') return live.nextScan();
  if (mode !== 'demo' || !auto) return null;
  const now = clock();
  const day = data.lastAuto === now.date ? addDays(now.date, 1) : now.date;
  return day + 'T' + releaseTime;
}

function state() {
  const { settings } = data;
  const active = settings.activeProfileId;
  const saved = settings.mode === 'hsg' ? searchWindows() : null;
  return {
    settings,
    status: {
      message: live.outdated() ? 'Reload HSG Book it Assistant in Chrome to use your saved preferences.' : message || (settings.mode === 'hsg'
        ? 'Open Book it in Chrome to sign in or check the current session.'
        : 'Start a search to try the demo.'),
      connected: settings.mode === 'hsg' && live.connected(),
      extensionUpdateRequired: settings.mode === 'hsg' && live.outdated(),
      portal: settings.mode === 'hsg' ? live.portalStatus() : null,
      busy: busy || live.active(),
      mode: settings.mode,
      nextScan: nextScan(),
      lastAttempt: settings.mode === 'hsg' ? live.lastAttempt() : null,
      missedRelease: settings.mode === 'hsg' ? live.missedRelease() : null,
      pauseReason: live.pauseReason(),
      searchHorizon: saved ? Object.keys(saved).filter(date => inBookingHorizon(date, clock(), verifiedReleaseTime(settings))) : null,
      searchWindows: saved,
      searchCoverage: saved ? searchCoverage(saved) : null,
      candidates: settings.mode === 'demo' ? candidates : [],
      bridgeCode: settings.mode === 'hsg' ? bridgeCode : null,
      prepared: data.prepared?.profileId === active
        ? { ...data.prepared, phase: preparedPhase(data.prepared) } : null,
    },
    bookings: data.bookings.filter(item => item.profileId === active),
    events: data.events.filter(event => event.profileId === active),
  };
}

function searchWindows() {
  const { date } = clock();
  const selected = profile();
  return Object.fromEntries(Array.from({ length: 7 }, (_, offset) => {
    const day = addDays(date, offset);
    return [day, effectiveWindows(selected, day)];
  }));
}

function searchCoverage(saved) {
  const existing = hsgBookings();
  return Object.fromEntries(Object.entries(saved).map(([date, windows]) => [date, windows.map(([start, end]) => {
    const remaining = freeTimeRanges({ date, start, end }, existing);
    const confirmed = [];
    let cursor = start;
    for (const [from, to] of remaining) {
      if (cursor < from) confirmed.push([cursor, from]);
      cursor = to;
    }
    if (cursor < end) confirmed.push([cursor, end]);
    return { confirmed, remaining };
  })]));
}

function commitDemo(requested, lastAuto = data.lastAuto) {
  const existing = bookingsFor('demo');
  const created = [];
  for (const candidate of requested) {
    if (withinLimits(candidate, [...existing, ...created])) {
      created.push({ ...candidate, source: 'demo', profileId: profile().id });
    }
  }
  const status = created.length ? `Demo bookings created: ${created.length}.`
    : 'No more demo slots match this profile.';
  commit({ ...data, bookings: [...created, ...data.bookings], lastAuto }, status);
  candidates = [];
}

function scanDemo(scheduled = false) {
  const now = clock();
  const list = demoCandidates(profile(), now, bookingsFor('demo'), scheduled ? addDays(now.date, 6) : undefined);
  if (data.settings.auto) {
    commitDemo(list, scheduled ? now.date : data.lastAuto);
  } else {
    message = list.length ? `Matching demo slots: ${list.length}.`
      : 'No demo seats match your schedule and preferences.';
    candidates = list;
  }
}

async function recordBooking(input, preparedId) {
  requireInput(data.settings.mode === 'hsg', 'Select HSG Book it before adding a booking.');
  requireInput(isObject(input) && isDate(input.date) && isTime(input.start) && isTime(input.end)
    && input.start < input.end, 'Check the date and booking times.');
  const seat = cleanText(input.seat, 120, 'Seat ID');
  const reference = input.id == null || input.id === '' ? '' : referenceKey(cleanText(input.id, 120, 'Book it reference'));
  const existing = hsgBookings();
  const duplicate = existing.find(item => (reference && referenceKey(item.reference) === reference)
    || (sameSlot(item, { ...input, seat }) && (!reference || !item.reference)));
  if (duplicate) {
    if (preparedId && data.prepared?.id === preparedId) {
      const confirmed = { ...duplicate, date: input.date, start: input.start, end: input.end, seat, reference, preparedId };
      commit({ ...data, prepared: null, bookings: data.bookings.map(item => item === duplicate ? confirmed : item) },
        'This confirmation matches a booking already in the local HSG journal.');
      const issues = await notify(confirmed, CALENDAR).catch(() => ['Could not update the local calendar file.']);
      if (issues.length) commit({ ...data }, issues.join(' '));
    } else {
      message = 'This booking is already in the local HSG journal.';
    }
    return;
  }
  const booking = {
    id: randomUUID(), profileId: profile().id, source: 'hsg',
    date: input.date, start: input.start, end: input.end, seat, reference,
    ...(preparedId ? { preparedId } : {}),
  };
  requireInput(preparedId || withinLimits(booking, existing),
    'This slot overlaps an existing booking or exceeds the daily limit of three bookings or eight hours.');
  const prepared = data.prepared;
  const same = prepared?.profileId === booking.profileId && sameSlot(prepared, booking);
  commit({ ...data, prepared: same ? null : prepared, bookings: [booking, ...data.bookings] },
    preparedId ? 'Confirmed in Book it and added to your bookings.' : 'Book it booking added to your list.');
  const destinations = ownsDelivery(booking.profileId) ? integrationSettings : {};
  const issues = await notify(booking, CALENDAR, destinations).catch(() => [
    'The booking was saved. Calendar export or delivery failed.',
  ]);
  if (issues.length) {
    commit({ ...data }, issues.join(' '));
  } else {
    const delivered = ['Calendar file ready.'];
    if (destinations.pushover) delivered.push('Pushover accepted the notification.');
    if (destinations.icloudCalendarUrl || destinations.icloudCalendarName) delivered.push('Event added to iCloud.');
    commit({ ...data }, delivered.join(' '));
  }
}

async function importConfirmation(input) {
  requireInput(isObject(input) && isId(input.id) && typeof input.reference === 'string'
    && /^WRES\d{4,20}$/i.test(input.reference), 'Invalid Book it booking reference.');
  const imported = hsgBookings().find(item => item.preparedId === input.id);
  if (imported && referenceKey(imported.reference) === referenceKey(input.reference) && sameSlot(imported, input)) {
    return { ok: true };
  }
  const prepared = data.prepared;
  requireInput(prepared && prepared.id === input.id && prepared.profileId === profile().id
    && sameSlot(prepared, input),
  'The confirmation does not match the pending booking.');
  await recordBooking({ ...input, id: input.reference }, prepared.id);
  return { ok: true };
}

async function body(request) {
  requireInput(/^application\/json(?:;|$)/i.test(request.headers['content-type'] ?? ''), 'Expected JSON data.');
  const pieces = [];
  let size = 0;
  for await (const piece of request) {
    size += piece.length;
    requireInput(size <= 256 * 1024, 'The request is too large.');
    pieces.push(piece);
  }
  try {
    return JSON.parse(Buffer.concat(pieces));
  } catch {
    throw new InputError('Invalid JSON data.');
  }
}

const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/style.css', ['style.css', 'text/css']],
  ['/app.js', ['app.js', 'text/javascript']],
]);
const port = Number(process.env.HSG_PORT || 47229);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid local port.');
const local = `http://localhost:${port}`;
const localHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);

function respond(response, status, type, content, headers = {}) {
  response.writeHead(status, {
    'Content-Type': type + '; charset=utf-8',
    'Cache-Control': 'no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    ...headers,
  });
  response.end(content);
}
const json = (response, status, value) => respond(response, status, 'application/json', JSON.stringify(value));

async function serveBridge(request, response, url) {
  const path = url.pathname;
  const origin = request.headers.origin;
  if (origin && !/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) {
    return json(response, 403, { error: 'The Chrome extension is required.' });
  }
  if (origin) {
    response.setHeader('Access-Control-Allow-Origin', origin);
    response.setHeader('Vary', 'Origin');
  }
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    });
    return response.end();
  }
  const expected = Buffer.from('Bearer ' + bridgeCode);
  const provided = Buffer.from(request.headers.authorization ?? '');
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) {
    return json(response, 403, { error: 'Invalid Chrome pairing code.' });
  }
  if (request.method === 'GET' && path === '/api/bridge/preview') {
    const { settings, prepared } = data;
    requireInput(settings.mode === 'hsg', 'Switch to HSG Book it to check availability.');
    requireInput(!busy && !live.active() && !prepared, 'Finish the current search or review before checking availability.');
    const date = url.searchParams.get('date');
    const start = url.searchParams.get('start');
    const end = url.searchParams.get('end');
    const selected = profile();
    requireInput(isDate(date) && isTime(start) && isTime(end) && start < end
      && effectiveWindows(selected, date).some(([from, to]) => from === start && to === end),
      'Select the exact saved window on that date.');
    const now = clock();
    const releaseTime = verifiedReleaseTime(settings);
    requireInput(inBookingHorizon(date, now, releaseTime), releaseTime
      ? 'This date is outside the current verified release horizon. Availability is unknown.'
      : 'The release time is unverified. Availability outside the five-day horizon is unknown.');
    requireInput(validLiveSlot(selected, now, hsgBookings(), releaseTime, { date, start, end }),
      'This exact interval is not eligible under the current time or known account limits.');
    const { seats, fallback, excludedTypes } = selected;
    requireInput(fallback || seats.length > 0, 'Add a preferred seat or allow alternate seats.');
    return json(response, 200, { ok: true, bridgeVersion: 5,
      preview: { date, start, end, seats, fallback, excludedTypes: excludedTypes ?? [] } });
  }
  if (request.method === 'GET' && path === '/api/bridge/pair') {
    return json(response, 200, {
      ...live.poll(true, url.searchParams.get('version') === '3', url.searchParams.get('seatTypes') === '2'),
      bridgeVersion: 5,
    });
  }
  if (request.method === 'GET' && path === '/api/bridge/next') {
    const next = live.poll(busy, url.searchParams.get('version') === '3', url.searchParams.get('seatTypes') === '2',
      url.searchParams.get('portal'));
    return json(response, 200, {
      ...next,
      bridgeVersion: 5,
      autoSubmit: !busy && !next.updateRequired && live.portalReady() && canSubmit(data.prepared),
      submissionPhase: data.prepared ? preparedPhase(data.prepared) : null,
    });
  }
  if (request.method === 'POST' && path === '/api/bridge/result') {
    const input = await body(request);
    if (busy) return json(response, 409, { error: 'The local assistant is processing another action.' });
    if (input?.status === 'prepared' && data.prepared?.id === input.id && data.prepared.seat === input.seat
      && seatKey(data.prepared.seatType) === seatKey(input.seatType)) {
      return json(response, 200, { ok: true, autoSubmit: live.portalReady() && canSubmit(data.prepared) });
    }
    return json(response, 200, { ...live.result(input), autoSubmit: live.portalReady() && canSubmit(data.prepared) });
  }
  if (request.method === 'POST' && ['/api/bridge/submit', '/api/bridge/submit-issue'].includes(path)) {
    const input = await body(request);
    if (busy) return json(response, 409, { error: 'The local assistant is processing another action.' });
    return json(response, 200, path.endsWith('/submit') ? claimSubmission(input) : flagSubmission(input));
  }
  if (request.method === 'POST' && path === '/api/bridge/confirmed') {
    const input = await body(request);
    if (busy) return json(response, 409, { error: 'The local assistant is processing another action.' });
    busy = true;
    try {
      return json(response, 200, await importConfirmation(input));
    } finally {
      busy = false;
    }
  }
  return json(response, 404, { error: 'Unknown Chrome extension action.' });
}

async function change(request, path) {
  switch (`${request.method} ${path}`) {
    case 'PUT /api/settings': {
      const settings = cleanSettings(await body(request));
      const switching = settings.mode !== data.settings.mode || settings.activeProfileId !== data.settings.activeProfileId;
      requireInput(!switching || (!live.active() && !data.prepared),
        'Finish the current search or dismiss the pending slot before switching profiles or modes.');
      const releaseChanged = settings.releaseTime !== data.settings.releaseTime;
      if (releaseChanged && data.settings.releaseVerified) settings.releaseVerified = false;
      let prepared = data.prepared;
      const selected = settings.profiles.find(item => item.id === settings.activeProfileId);
      if (prepared && !prepared.submissionAt && !allowsSeat(selected, prepared.seat, prepared.seatType)) {
        live.skip(prepared);
        prepared = null;
      }
      if (prepared?.autoSubmit && !prepared.submissionAt
        && (!selected.autoSubmit || !automationAllowed(settings) || releaseChanged)) {
        prepared = { ...prepared, autoSubmit: false };
      }
      commit({ ...data, settings, prepared, lastAuto: releaseChanged ? null : data.lastAuto }, 'Preferences saved.');
      if (!automationAllowed(settings) || releaseChanged) live.revokeAutomation();
      candidates = [];
      return state();
    }
    case 'POST /api/scan': {
      const input = request.headers['transfer-encoding'] || Number(request.headers['content-length']) > 0
        ? await body(request) : {};
      requireInput(isObject(input), 'Select a saved search window.');
      const targeted = Object.keys(input).length > 0;
      if (targeted) {
        const { date, start, end } = input;
        requireInput(data.settings.mode === 'hsg' && Object.keys(input).length === 3
          && isDate(date) && isTime(start) && isTime(end) && start < end,
        'Select a date and saved search window in HSG mode.');
        requireInput(effectiveWindows(profile(), date).some(([from, to]) => from === start && to === end),
          'This window is not in the saved schedule for the selected date.');
        live.queue(true, date, { start, end });
      } else if (data.settings.mode === 'hsg') live.queue(true);
      else scanDemo();
      return state();
    }
    case 'POST /api/clear':
      requireInput(data.settings.mode === 'hsg', 'Switch to HSG Book it to manage pending bookings.');
      if (data.prepared) {
        requireInput(preparedPhase(data.prepared) !== 'submitting',
          'Wait for Book it to respond before clearing this booking.');
        live.skip(data.prepared);
        commit({ ...data, prepared: null }, 'Slot dismissed. You can start another search.');
      }
      return state();
    case 'POST /api/book': {
      const input = await body(request);
      const candidate = candidates.find(item => item.id === input?.id);
      requireInput(data.settings.mode === 'demo' && candidate, 'This demo slot has expired. Search again.');
      const now = clock();
      requireInput(candidate.date > now.date || (candidate.date === now.date && candidate.start >= now.time),
        'This slot has already started. Search again.');
      commitDemo([candidate]);
      return state();
    }
    case 'POST /api/record':
      await recordBooking(await body(request));
      return state();
    default:
      throw new InputError('Unknown action.');
  }
}

async function handleRequest(request, response) {
  const host = request.headers.host;
  const origin = request.headers.origin;
  if (!localHosts.has(host)) {
    return json(response, 403, { error: 'Open the assistant on this computer.' });
  }
  try {
    const requestOrigin = 'http://' + host;
    const url = new URL(request.url, requestOrigin);
    const path = url.pathname;
    if (path.startsWith('/api/bridge/')) return await serveBridge(request, response, url);
    const opensDashboard = request.method === 'GET' && (path === '/' || path === '/index.html')
      && request.headers['sec-fetch-mode'] === 'navigate';
    if ((origin && origin !== requestOrigin) || (request.headers['sec-fetch-site'] === 'cross-site' && !opensDashboard)) {
      return json(response, 403, { error: 'Open the assistant on this computer.' });
    }
    if (request.method === 'GET') {
      const asset = assets.get(path);
      if (asset) return respond(response, 200, asset[1], readFileSync(join(ROOT, 'ui', asset[0])));
      if (path === '/api/state') return json(response, 200, state());
      const match = /^\/api\/calendar\/([a-z0-9-]+)$/i.exec(path);
      if (match) {
        const booking = data.bookings.find(item => item.id === match[1] && item.source === 'hsg'
          && item.profileId === data.settings.activeProfileId);
        if (booking) {
          const file = join(CALENDAR, calendarFileName(booking));
          if (existsSync(file)) return respond(response, 200, 'text/calendar', readFileSync(file), {
            'Content-Disposition': `attachment; filename="reservation-hsg-${booking.date}.ics"`,
          });
        }
      }
      return json(response, 404, { error: 'File not found.' });
    }
    if (busy) return json(response, 409, { error: 'An action is in progress. Try again in a moment.' });
    busy = true;
    try {
      const result = await change(request, path);
      if (result.status) result.status.busy = live.active();
      return json(response, 200, result);
    } finally {
      busy = false;
    }
  } catch (error) {
    if (!(error instanceof InputError)) console.error('Local error:', error.code ?? error.name);
    return json(response, error instanceof InputError ? 400 : 500, {
      error: error instanceof InputError ? error.message : 'The assistant could not complete the action.',
    });
  }
}

const interval = setInterval(() => {
  const { auto, mode, releaseTime } = data.settings;
  const now = clock();
  if (busy) return;
  try {
    if (mode === 'hsg') live.tick();
    else if (auto && now.date !== data.lastAuto && now.time >= releaseTime) scanDemo(true);
  } catch (error) {
    message = 'The scheduled search failed. Check the data folder.';
    console.error('Scheduled search:', error.code ?? error.name);
  }
}, 5000);
interval.unref();

const ipv4 = createServer(handleRequest);
const ipv6 = createServer(handleRequest);
try {
  ipv4.listen(port, '127.0.0.1');
  await once(ipv4, 'listening');
  try {
    ipv6.listen(port, '::1');
    await once(ipv6, 'listening');
  } catch (error) {
    if (!['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) throw error;
  }
  console.log(`Book it Assistant: ${local}/\nKeep this window open while using the assistant.`);
  if (process.argv.includes('--open') && process.platform === 'win32') {
    const browser = spawn('explorer.exe', [local + '/'], { detached: true, stdio: 'ignore' });
    browser.on('error', () => console.log('Open the link above in Chrome.'));
    browser.unref();
  }
} catch (error) {
  ipv4.close();
  ipv6.close();
  if (error.code === 'EADDRINUSE') {
    console.error(`Le port ${port} est deja utilise. Si Book it est deja ouvert, utilise ${local}/. Sinon, ferme le programme qui utilise ce port, puis relance Ouvrir-assistant.cmd.`);
  } else {
    console.error(`Impossible de demarrer Book it (${error.code ?? error.name}).`);
  }
  process.exitCode = 1;
}
