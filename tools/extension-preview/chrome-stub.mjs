// Stubbed `chrome` API for the preview server: synthetic profile, bookings and Book it results.
import { initialState, updateState } from '/state.mjs';
import { classifySnapshotSeats, zurichNow } from '/availability.mjs';
import { addDays } from '/schedule.mjs';

const params = new URLSearchParams(location.search);
let portal = params.get('portal') || 'ready';
const listeners = [];
let bookable = [];
const today = zurichNow().date;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
// Deterministic "free" desks per window: about two thirds of bookable desks.
const hash = text => [...text].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
const freeFor = (start, end) => bookable.filter(spot => hash(spot.id + start + end) % 3 !== 0)
  .map(spot => ({ seat: spot.id, seatType: spot.furniture }));

let state = initialState();
// No top-level await: views.mjs may run before this module's async work finishes.
const ready = (async () => {
  const catalog = await (await fetch('/assets/a09-map-catalog.json')).json();
  bookable = catalog.spots.filter(spot => spot.bookable);
  if (params.get('empty') === '1') return;
  const favourites = [bookable.find(s => s.floor === 'eg' && s.shape !== 'box'), bookable.find(s => s.floor === 'og'),
    bookable.find(s => s.shape === 'box')].map(s => s.id);
  const profile = {
    ...state.profiles[0], name: 'Exam weeks',
    weekly: { mon: [['09:00', '12:00'], ['14:00', '17:30']], tue: [['10:00', '13:00']], wed: [['09:00', '12:00']],
      thu: [['13:00', '18:00']], fri: [['09:00', '11:00']], sat: [], sun: [] },
    overrides: { [addDays(today, 2)]: [['08:00', '10:00'], ['15:00', '19:00']], [addDays(today, 9)]: [] },
    seats: favourites,
  };
  state = updateState(state, { type: 'save-profile', profile, baseProfile: state.profiles[0] });
  let n = 0;
  const id = () => 'b' + (++n);
  state = updateState(state, { type: 'record-booking', booking: { seat: favourites[0], date: addDays(today, 1), start: '09:00', end: '11:00' } }, id);
  state = updateState(state, { type: 'record-booking', booking: { seat: favourites[1], date: addDays(today, 3), start: '13:00', end: '16:00' } }, id);
})();

const portalMessages = {
  ready: 'Book it search form is ready.', login: 'Sign in to HSG in the Book it tab, then check again.',
  loading: 'Book it is loading. Wait a moment and check again.', none: 'Open Book it and sign in to check availability.',
};

async function handle(message) {
  await ready;
  switch (message.type) {
    case 'read': return { ok: true, state, snapshot: null };
    case 'portal-status': return { ok: true, portal, message: portalMessages[portal] ?? '' };
    case 'ensure-portal': return { ok: true, created: false };
    case 'open-portal':
      if (portal === 'login') setTimeout(() => { portal = 'ready'; broadcast({ type: 'portal-changed' }); }, 2500);
      return { ok: true };
    case 'check-availability': {
      await wait(900);
      if (portal !== 'ready') return { ok: false, error: portalMessages[portal], code: portal === 'login' ? 'login' : 'not-ready' };
      const profile = state.profiles.find(p => p.id === state.activeProfileId);
      const { date, start, end } = message;
      const scopeKey = JSON.stringify([profile.id, date, start, end]) + '|'
        + JSON.stringify([profile.seats, profile.excludedTypes, profile.fallback, profile.minMinutes]);
      return { ok: true, snapshot: { version: 1, scopeKey, profileId: profile.id, date, start, end,
        checkedAt: new Date().toISOString(), source: 'Book it', coverage: 'complete',
        ...classifySnapshotSeats(freeFor(start, end), profile) } };
    }
    case 'check-slice': {
      await wait(350);
      if (portal !== 'ready') return { ok: false, error: portalMessages[portal], code: 'not-ready' };
      const { date, start, end } = message;
      if (start === '12:00') return { ok: false, error: 'Could not verify the complete Book it result list.', code: 'error' };
      return { ok: true, slice: { date, start, end, checkedAt: new Date().toISOString(), coverage: 'complete', seats: freeFor(start, end) } };
    }
    default: {
      state = updateState(state, message);
      return { ok: true, state };
    }
  }
}

function broadcast(message) {
  for (const listener of listeners) listener(message, { id: 'preview' }, () => {});
}

globalThis.chrome = {
  runtime: {
    id: 'preview',
    getURL: path => location.origin + '/' + path,
    sendMessage: async message => {
      try {
        return await handle(structuredClone(message));
      } catch (error) {
        return { ok: false, error: error.message };
      }
    },
    onMessage: { addListener: listener => listeners.push(listener) },
  },
};
globalThis.__preview = { setPortal(value) { portal = value; broadcast({ type: 'portal-changed' }); } };
