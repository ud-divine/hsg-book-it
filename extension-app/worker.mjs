import {
  availabilityScopeKey,
  classifySnapshotSeats,
  validateAvailabilityWindow,
  HORIZON_DAYS,
  validatePortalSnapshot,
  zurichNow,
} from './availability.mjs';
import { InputError, previewImport, readState, updateState } from './state.mjs';

export const STATE_KEY = 'bookItState';
export const AVAILABILITY_KEY = 'bookItAvailability';
const PORTAL_TAB_KEY = 'bookItPortalTab';
export const PORTAL_URL = 'https://businessplatform.unisg.ch/csp?id=wsd_search';
const PORTAL_ORIGIN = new URL(PORTAL_URL).origin;
const actions = new Set([
  'read',
  'preview-import',
  'save-profile',
  'create-profile',
  'activate-profile',
  'record-booking',
  'import',
  'open-portal',
  'portal-status',
  'check-availability',
  'check-slice',
  'ensure-portal',
]);
const SLICE_KEY = 'bookItSlices';
const SLICE_RATE_KEY = 'bookItSliceRate';
const RETURN_KEY = 'bookItReturnTarget';
const RETURN_TTL_MS = 10 * 60_000; // a sign-in older than this no longer pulls focus back
const SLICE_TTL_MS = 15 * 60_000;
const SLICE_RATE_WINDOW_MS = 10 * 60_000;
const SLICE_RATE_MAX = 40;
const PORTAL_CODES = new Set(['overlap', 'quota', 'closed', 'time-rejected', 'selection', 'login']);
const QUARTER_TIME = /^([01]\d|2[0-3]):(00|15|30|45)$/;

class CodedError extends InputError {
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

const toMinutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
const plusDays = (date, n) => {
  const day = new Date(`${date}T00:00:00Z`);
  day.setUTCDate(day.getUTCDate() + n);
  return day.toISOString().slice(0, 10);
};
const isRealDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
  && plusDays(value, 0) === value;

function validateSlice({ date, start, end }, today) {
  if (!isRealDate(date) || !QUARTER_TIME.test(start) || !QUARTER_TIME.test(end)) {
    throw new InputError('Select a valid date and quarter-hour times.');
  }
  if (date < today.date || (date === today.date && start <= today.time)) {
    throw new InputError('Select a slot that starts in the future.');
  }
  if (date > plusDays(today.date, HORIZON_DAYS)) {
    throw new InputError('Book it only shows desks for the next few days.');
  }
  const length = toMinutes(end) - toMinutes(start);
  if (length < 15 || length > 480) throw new InputError('A slot must last between 15 minutes and 8 hours.');
  return { date, start, end };
}

function parsePortalUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  try {
    return new URL(url);
  } catch {
    return null;
  }
}

export function installWorker(chrome, options = {}) {
  const now = typeof options.now === 'function' ? options.now : () => Date.now();
  const appUrl = chrome.runtime.getURL('index.html');
  const isAppUrl = url => typeof url === 'string' && url.split(/[?#]/, 1)[0] === appUrl;
  let pending = Promise.resolve();
  let portalPending = Promise.resolve();
  let returning = false;
  let activeCheck = false;
  let mutationGen = 0;

  function queue(action) {
    const next = pending.then(action);
    pending = next.catch(() => {});
    return next;
  }

  function portalQueue(action) {
    const next = portalPending.then(action);
    portalPending = next.catch(() => {});
    return next;
  }

  async function tryFocus(tab) {
    if (!Number.isInteger(tab?.id)) return false;
    let active;
    try {
      active = await chrome.tabs.update(tab.id, { active: true });
    } catch {
      // The tab can close between lookup and activation.
      return false;
    }
    if (!active) return false;
    await chrome.windows.update(active.windowId, { focused: true });
    return true;
  }

  async function openApp() {
    const tabs = await chrome.tabs.query({});
    const app = tabs.find(tab => isAppUrl(tab.pendingUrl ?? tab.url));
    if (!(await tryFocus(app))) await chrome.tabs.create({ url: appUrl });
  }

  async function openPortal(sender, purpose) {
    const session = chrome.storage.session;
    // Jump back after sign-in only when sign-in is really pending; a plain open clears any old request.
    const pending = purpose === 'sign-in' && (await getPortalStatus().catch(() => ({}))).portal !== 'ready';
    await session.set({ [RETURN_KEY]: pending ? { tab: sender.tab.id, at: now() } : null });
    const storedId = (await session.get(PORTAL_TAB_KEY))[PORTAL_TAB_KEY];
    if (Number.isInteger(storedId) && storedId !== sender.tab.id && await tryFocus({ id: storedId })) return;
    const tab = await chrome.tabs.create({ url: PORTAL_URL });
    await session.set({ [PORTAL_TAB_KEY]: tab.id });
  }

  async function ensurePortal() {
    if (await getOwnedTab()) return { ok: true, created: false };
    const tab = await chrome.tabs.create({ url: PORTAL_URL, active: false });
    await chrome.storage.session.set({ [PORTAL_TAB_KEY]: tab.id });
    return { ok: true, created: true };
  }

  async function clearAvailability() {
    await chrome.storage?.session?.set?.({ [AVAILABILITY_KEY]: null });
  }

  async function readAvailability() {
    return (await chrome.storage?.session?.get?.(AVAILABILITY_KEY))?.[AVAILABILITY_KEY] ?? null;
  }

  async function getOwnedTab() {
    const storedId = (await chrome.storage?.session?.get?.(PORTAL_TAB_KEY))?.[PORTAL_TAB_KEY];
    if (!Number.isInteger(storedId)) return null;
    if (typeof chrome.tabs?.get === 'function') {
      return await chrome.tabs.get(storedId).catch(() => null);
    }
    const tabs = await chrome.tabs.query({});
    return tabs.find(tab => tab.id === storedId) ?? null;
  }

  async function portalMessage(tabId, message, limit = 45_000) {
    if (typeof chrome.tabs?.sendMessage !== 'function') {
      throw new InputError('Could not reach the Book it tab. Refresh Book it and try again.');
    }
    let timer;
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new InputError('Book it took too long to respond.')), limit);
    });
    const keepWorker = limit > 30_000 && typeof chrome.tabs?.get === 'function'
      ? setInterval(() => chrome.tabs.get(tabId).catch(() => {}), 10_000)
      : null;
    try {
      return await Promise.race([
        chrome.tabs.sendMessage(tabId, message, { frameId: 0 }),
        deadline,
      ]);
    } catch (error) {
      if (error instanceof InputError) throw error;
      throw new InputError('Could not reach the Book it tab. Refresh Book it and try again.');
    } finally {
      clearTimeout(timer);
      if (keepWorker !== null) clearInterval(keepWorker);
    }
  }

  async function getPortalStatus() {
    const tab = await getOwnedTab();
    if (!tab) {
      return { portal: 'none', message: 'Open Book it and sign in to check availability.' };
    }
    if (tab.status !== undefined && tab.status !== 'complete') {
      return { portal: 'loading', message: 'Book it is loading. Wait a moment and check again.', tabId: tab.id };
    }
    const parsed = parsePortalUrl(tab.url);
    if (!parsed || parsed.origin !== PORTAL_ORIGIN) {
      return { portal: 'login', message: 'Sign in to HSG in the Book it tab, then check again.', tabId: tab.id };
    }
    const isCsp = parsed.pathname === '/csp';
    const isSearchPage = isCsp && parsed.searchParams.get('id') === 'wsd_search';
    if (!isCsp) {
      return { portal: 'wrong-page', message: 'Open the Book it Study Space search page in the owned tab.', tabId: tab.id };
    }
    const probe = await portalMessage(tab.id, { kind: 'search-ready' }, 2_000).catch(() => null);
    if (probe?.status === 'login') {
      return { portal: 'login', message: 'Sign in to HSG in the Book it tab, then check again.', tabId: tab.id };
    }
    if (!isSearchPage) {
      return { portal: 'wrong-page', message: 'Open the Book it Study Space search page in the owned tab.', tabId: tab.id };
    }
    if (probe?.status === 'ready') {
      return { portal: 'ready', message: 'Book it search form is ready.', tabId: tab.id };
    }
    return {
      portal: 'loading',
      message: 'Book it search form is still loading. Wait a moment and check again.',
      tabId: tab.id,
    };
  }

  const notReady = status => new CodedError(status.message, status.portal === 'login' ? 'login' : 'not-ready');

  async function refuseIfInUse(auto) {
    if (auto === true && (await getOwnedTab())?.active === true) {
      throw new CodedError('Book it is open in front. Automatic checks wait until you leave that tab.', 'portal-in-use');
    }
  }

  function failedSnapshot(raw) {
    const detail = typeof raw?.message === 'string' && raw.message.trim() && raw.message.length <= 240
      ? raw.message.trim()
      : 'Could not check availability on Book it.';
    return new CodedError(detail, PORTAL_CODES.has(raw?.code) ? raw.code : undefined);
  }

  function broadcastPortalChanged() {
    try {
      chrome.runtime.sendMessage?.({ type: 'portal-changed' })?.catch?.(() => {});
    } catch {
      // No page is listening.
    }
  }

  async function returnToApp() {
    if (returning) return;
    returning = true;
    try {
      for (let i = 0; i < (options.maxProbes ?? 20); i++) {
        const stored = (await chrome.storage.session.get(RETURN_KEY))[RETURN_KEY];
        const target = stored?.tab;
        if (!Number.isInteger(target)) return;
        if (!(now() - stored.at < RETURN_TTL_MS)) {
          await chrome.storage.session.set({ [RETURN_KEY]: null });
          return;
        }
        const status = await getPortalStatus();
        if (status.portal === 'none') return;
        if (status.portal === 'ready') {
          await chrome.storage.session.set({ [RETURN_KEY]: null });
          await tryFocus({ id: target });
          return;
        }
        await new Promise(resolve => setTimeout(resolve, options.probeDelay ?? 1_500));
      }
    } catch {
      // Best effort: the user can still switch tabs by hand.
    } finally {
      returning = false;
    }
  }

  async function onPortalTab(tabId, handler) {
    const ownedId = (await chrome.storage.session.get(PORTAL_TAB_KEY))[PORTAL_TAB_KEY];
    if (ownedId === tabId) await handler();
  }

  chrome.tabs?.onUpdated?.addListener?.((tabId, info) => {
    if (info?.status !== 'complete' && info?.url === undefined) return;
    onPortalTab(tabId, async () => {
      broadcastPortalChanged();
      if (info.status === 'complete') returnToApp();
    }).catch(() => {});
  });
  chrome.tabs?.onRemoved?.addListener?.(tabId => {
    onPortalTab(tabId, async () => {
      await chrome.storage.session.set({ [PORTAL_TAB_KEY]: null, [RETURN_KEY]: null });
      broadcastPortalChanged();
    }).catch(() => {});
  });

  function validCachedSnapshot(rawSnapshot, state) {
    if (
      !rawSnapshot
      || rawSnapshot.version !== 1
      || rawSnapshot.coverage !== 'complete'
      || !Array.isArray(rawSnapshot.seats)
    ) {
      return null;
    }
    const activeProfile = state.profiles.find(profile => profile.id === state.activeProfileId);
    if (!activeProfile || rawSnapshot.profileId !== activeProfile.id) return null;
    try {
      const slot = validateAvailabilityWindow(activeProfile, state.bookings, rawSnapshot, zurichNow(now()));
      return availabilityScopeKey(activeProfile, slot) === rawSnapshot.scopeKey ? rawSnapshot : null;
    } catch {
      return null;
    }
  }

  async function checkAvailability(message) {
    if (activeCheck) throw new InputError('An availability check is already in progress.');
    activeCheck = true;
    try {
      await refuseIfInUse(message.auto);
      const prep = await queue(async () => {
        const state = readState((await chrome.storage.local.get(STATE_KEY))[STATE_KEY]);
        const activeProfile = state.profiles.find(profile => profile.id === state.activeProfileId);
        const checkedNow = zurichNow(now());
        const slot = validateAvailabilityWindow(activeProfile, state.bookings, message, checkedNow);
        return {
          slot,
          checkedNow,
          scopeKey: availabilityScopeKey(activeProfile, slot),
          startGen: mutationGen,
        };
      });

      const raw = await portalQueue(async () => {
        try {
          const status = await getPortalStatus();
          if (status.portal !== 'ready') throw notReady(status);
          const reply = await portalMessage(status.tabId, { kind: 'availability-snapshot', ...prep.slot }, 45_000);
          if (reply?.status !== 'availability-snapshot') throw failedSnapshot(reply);
          return reply;
        } catch (error) {
          await queue(clearAvailability);
          throw error;
        }
      });

      return await queue(async () => {
        const latestState = readState((await chrome.storage.local.get(STATE_KEY))[STATE_KEY]);
        const latestProfile = latestState.profiles.find(profile => profile.id === latestState.activeProfileId);
        if (mutationGen !== prep.startGen) {
          let validAfterMutation = false;
          if (latestProfile && availabilityScopeKey(latestProfile, prep.slot) === prep.scopeKey) {
            try {
              validateAvailabilityWindow(latestProfile, latestState.bookings, prep.slot, prep.checkedNow);
              validAfterMutation = true;
            } catch {
              validAfterMutation = false;
            }
          }
          if (!validAfterMutation) {
            await clearAvailability();
            throw new InputError('Your study plan changed while checking Book it. Check again.');
          }
        }

        let verified;
        try {
          verified = validatePortalSnapshot(raw, prep.slot);
        } catch (error) {
          await clearAvailability();
          throw error;
        }

        const classified = classifySnapshotSeats(verified, latestProfile);
        const snapshot = {
          version: 1,
          scopeKey: prep.scopeKey,
          profileId: latestProfile.id,
          ...prep.slot,
          checkedAt: new Date(now()).toISOString(),
          source: 'Book it',
          coverage: 'complete',
          ...classified,
        };
        await chrome.storage?.session?.set?.({ [AVAILABILITY_KEY]: snapshot });
        return { ok: true, snapshot };
      });
    } finally {
      activeCheck = false;
    }
  }

  async function checkSlice(message) {
    const slot = validateSlice(message ?? {}, zurichNow(now()));
    const key = `${slot.date}|${slot.start}|${slot.end}`;
    return await portalQueue(async () => {
      const session = chrome.storage.session;
      const t = now();
      const fresh = Object.fromEntries(Object.entries((await session.get(SLICE_KEY))[SLICE_KEY] ?? {})
        .filter(([, cached]) => t - Date.parse(cached.checkedAt) < SLICE_TTL_MS));
      if (fresh[key] && message.force !== true) return { ok: true, slice: fresh[key], cached: true };

      await refuseIfInUse(message.auto);
      const recent = ((await session.get(SLICE_RATE_KEY))[SLICE_RATE_KEY] ?? [])
        .filter(stamp => t - stamp < SLICE_RATE_WINDOW_MS);
      if (recent.length >= SLICE_RATE_MAX) {
        throw new CodedError('Too many Book it searches. Wait a few minutes and try again.', 'rate-limit');
      }
      const status = await getPortalStatus();
      if (status.portal !== 'ready') throw notReady(status);
      await session.set({ [SLICE_RATE_KEY]: [...recent, t] }); // count only searches that really start
      const raw = await portalMessage(status.tabId, { kind: 'availability-snapshot', ...slot }, 45_000);
      if (raw?.status !== 'availability-snapshot') throw failedSnapshot(raw);
      const slice = {
        ...slot,
        checkedAt: new Date(now()).toISOString(),
        coverage: 'complete',
        seats: validatePortalSnapshot(raw, slot),
      };
      await session.set({ [SLICE_KEY]: { ...fresh, [key]: slice } });
      return { ok: true, slice };
    });
  }

  function unexpectedErrorMessage(type) {
    if (type === 'open-portal') return 'Could not open the official site.';
    if (type === 'portal-status') return 'Could not check the Book it tab.';
    if (type === 'check-availability' || type === 'check-slice') return 'Could not check availability on Book it.';
    return 'Could not access local data. Check the extension and try again.';
  }

  chrome.action.onClicked.addListener(() => queue(openApp).catch(() => {}));
  chrome.runtime.onMessage.addListener((message, sender, reply) => {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id)
      || !isAppUrl(sender.url)) {
      reply({ ok: false, error: 'This action is only available in the Book it Assistant tab.' });
      return false;
    }
    if (!actions.has(message?.type)) {
      reply({ ok: false, error: 'Unknown action.' });
      return false;
    }

    const work = message.type === 'portal-status'
      ? getPortalStatus().then(({ portal, message: portalMessageText }) => ({
        ok: true,
        portal,
        message: portalMessageText,
      }))
      : message.type === 'check-availability'
        ? checkAvailability(message)
        : message.type === 'check-slice'
          ? checkSlice(message)
          : queue(async () => {
          if (message.type === 'ensure-portal') return ensurePortal();
          if (message.type === 'open-portal') {
            await openPortal(sender, message.purpose);
            return { ok: true };
          }
          const storage = chrome.storage.local;
          const state = readState((await storage.get(STATE_KEY))[STATE_KEY]);
          if (message.type === 'read') {
            const snapshot = validCachedSnapshot(await readAvailability(), state);
            return { ok: true, state, snapshot };
          }
          if (message.type === 'preview-import') return { ok: true, counts: previewImport(state, message.legacy).counts };
          const next = updateState(state, message);
          await storage.set({ [STATE_KEY]: next });
          mutationGen += 1;
          await clearAvailability();
          return { ok: true, state: next };
        });

    work.then(reply, error => reply({
      ok: false,
      error: error instanceof InputError ? error.message : unexpectedErrorMessage(message.type),
      ...(error instanceof InputError ? error.code && { code: error.code } : { code: 'error' }),
    }));
    return true;
  });
}

if (globalThis.chrome?.runtime?.id) installWorker(globalThis.chrome);
