importScripts('private-storage.js', 'seat-preferences.js');

const ASSISTANT = 'http://127.0.0.1:47229';
const ASSISTANT_PAGES = new Set([ASSISTANT, 'http://localhost:47229'].flatMap(origin => [
  origin + '/', origin + '/index.html',
]));
const PORTAL = 'https://businessplatform.unisg.ch/csp?id=wsd_search';
const PORTAL_ORIGIN = new URL(PORTAL).origin;
const ALARM = 'hsg-book-it';
const NOTIFICATION = 'hsg-book-it-attention';
const BRIDGE_VERSION = 5;
const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const access = migratePrivateStorage();
access.catch(error => console.warn('Book it private storage:', error.message));
let queue = Promise.resolve();
let previewActive = false;

function enqueue(callback) {
  const result = queue.then(() => access).then(callback);
  queue = result.catch((error) => console.warn('Assistant Book it', error.message));
  return result;
}

async function ensureAlarm() {
  if (!await chrome.alarms.get(ALARM)) await chrome.alarms.create(ALARM, { periodInMinutes: 1 });
}

async function bridge(path, token, result, portal, query) {
  let response;
  try {
    const headers = { Authorization: `Bearer ${token}` };
    if (result) headers['Content-Type'] = 'application/json';
    const route = ['pair', 'next'].includes(path)
      ? path + '?version=3&seatTypes=2' + (portal ? '&portal=' + portal : '')
      : path + (query ? '?' + new URLSearchParams(query) : '');
    response = await fetch(`${ASSISTANT}/api/bridge/${route}`, {
      method: result ? 'POST' : 'GET',
      headers,
      body: result ? JSON.stringify(result) : undefined,
      signal: AbortSignal.timeout(path === 'confirmed' ? 25_000 : 5_000),
      redirect: 'error',
      cache: 'no-store',
    });
  } catch {
    throw Object.assign(new Error('Start the local assistant and check port 47229.'), { connection: 'offline' });
  }
  if (!response.ok) {
    const previewError = path === 'preview' && [400, 409].includes(response.status)
      ? (await response.json().catch(() => null))?.error : null;
    const message = response.status === 403 || response.status === 401
      ? 'Pairing code rejected. Copy the current code from the local assistant.'
      : path === 'pair' && response.status === 404
      ? 'Restart Ouvrir-assistant to load the current version.'
      : path === 'preview' && response.status === 404
      ? 'Restart the local assistant to enable availability previews.'
      : typeof previewError === 'string' && previewError.length <= 240
      ? previewError : `The local assistant returned HTTP ${response.status}.`;
    const connection = [401, 403].includes(response.status) ? 'rejected' : 'error';
    throw Object.assign(new Error(message), { status: response.status, connection });
  }
  return response.json();
}

async function publish(status, message) {
  await chrome.storage.local.set({ view: { status, message } });
  const text = status === 'prepared' ? '1' : status === 'login' ? '!' : '';
  await chrome.action.setBadgeText({ text }).catch(() => {});
  if (text) await chrome.action.setBadgeBackgroundColor({ color: '#175C4C' }).catch(() => {});
}

async function ownedTab() {
  const { owned } = await chrome.storage.session.get('owned');
  if (!owned) return null;
  const tab = await chrome.tabs.get(owned.id).catch(() => null);
  return tab ? { tab, role: owned.role } : null;
}

async function setRole(id, role) {
  await chrome.storage.session.set({ owned: { id, role } });
}

function inPortal(url) {
  return Boolean(url && new URL(url).origin === PORTAL_ORIGIN);
}

function portalPage(url, id) {
  if (!inPortal(url)) return false;
  const page = new URL(url);
  return page.pathname === '/csp' && page.searchParams.get('id') === id;
}

const searchPage = (url) => portalPage(url, 'wsd_search');
const detailsPage = (url) => portalPage(url, 'wsd_reservation');
const confirmationPage = (url) => portalPage(url, 'wsd_reservation_summary');

async function newTab(active) {
  const tab = await chrome.tabs.create({ url: PORTAL, active });
  await setRole(tab.id, 'search');
  return tab;
}

async function openBookIt() {
  const found = await ownedTab();
  if (!found) {
    await newTab(true);
    return;
  }
  const tab = await chrome.tabs.update(found.tab.id, { active: true });
  await chrome.windows.update(tab.windowId, { focused: true });
}

async function portalStatus(found) {
  if (found?.tab.status !== 'complete') return 'unchecked';
  const { id, url } = found.tab;
  // Chrome can hide the URL while the owned tab is on the external sign-in page.
  if (['search', 'login'].includes(found.role) && !inPortal(url)) return 'login';
  if (!inPortal(url) || (found.role === 'prepared' && !searchPage(url))) return 'unchecked';
  const probe = await portalMessage(id, { kind: 'search-ready' }, 2_000).catch(() => null);
  if (probe?.status === 'login') return 'login';
  return searchPage(url) && probe?.status === 'ready' ? 'ready' : 'unchecked';
}

async function previewAvailability({ date, start, end }) {
  const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)
    ? new Date(date + 'T00:00:00Z') : null;
  const time = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (!day || !Number.isFinite(+day) || day.toISOString().slice(0, 10) !== date
      || !time(start) || !time(end) || start >= end) {
    throw new Error('Select a saved date and time window.');
  }
  const { token, pending, tracking } = await privateStorage.get(['token', 'pending', 'tracking']);
  if (!token) throw new Error('Pair Chrome with the local assistant first.');
  if (pending || tracking) throw new Error('Finish or resolve the current booking before checking availability.');
  const found = await ownedTab();
  if (!['search', 'login'].includes(found?.role) || await portalStatus(found) !== 'ready') {
    throw new Error('Open Book it and sign in so the search form is ready.');
  }

  const slot = { date, start, end };
  const matches = result => result && Object.keys(slot).every(key => result[key] === slot[key]);
  const response = await bridge('preview', token, undefined, undefined, slot);
  verifyBridge(response);
  const request = response.preview;
  const preferences = values => Array.isArray(values) && values.length <= 40
    && values.every(value => typeof value === 'string' && value.length <= 120 && value.trim());
  if (response.ok !== true || !matches(request) || !preferences(request.seats)
    || !preferences(request.excludedTypes) || typeof request.fallback !== 'boolean') {
    throw new Error('The assistant did not verify this availability request.');
  }
  // Never send a booking handler message from this path, even if an old content script is installed.
  const result = await portalMessage(found.tab.id, {
    kind: 'availability-preview', ...slot,
    seats: request.seats, fallback: request.fallback, excludedTypes: request.excludedTypes,
  }).catch(() => null);
  if (result?.status !== 'availability') {
    throw new Error(typeof result?.message === 'string' && result.message.length <= 240
      ? result.message : 'Could not check availability. Refresh the Book it tab or reload the extension.');
  }
  const { seatRank, seatTypeAllowed } = globalThis.HsgSeatPreferences ?? {};
  const validSeat = row => row && typeof row.seat === 'string' && /^\d{1,5}-[A-Z0-9]{1,8}-A09$/.test(row.seat)
    && (row.seatType === undefined || (typeof row.seatType === 'string' && row.seatType === category(row.seatType)))
    && seatTypeAllowed(request.excludedTypes, row.seatType)
    && (request.fallback || seatRank(request.seats, row.seat, row.seatType) >= 0);
  if (!matches(result) || !Array.isArray(result.seats) || result.seats.length > 1000
    || typeof seatRank !== 'function' || typeof seatTypeAllowed !== 'function' || !result.seats.every(validSeat)
    || new Set(result.seats.map(row => row.seat)).size !== result.seats.length) {
    throw new Error('Book it did not return verified seats for this exact window.');
  }
  return { ...slot, checkedAt: new Date().toISOString(), source: 'Book it',
    seats: result.seats.map(({ seat, seatType }) => ({ seat, ...(seatType ? { seatType } : {}) })) };
}

async function portalMessage(tabId, message, limit = 45_000) {
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('Book it took too long to respond.')), limit);
  });
  // Reset the worker's idle timer during a long response from a loaded portal tab.
  const keepWorker = limit > 30_000 ? setInterval(() => chrome.tabs.get(tabId).catch(() => {}), 10_000) : null;
  try {
    return await Promise.race([chrome.tabs.sendMessage(tabId, message), deadline]);
  } finally {
    clearTimeout(timer);
    clearInterval(keepWorker);
  }
}

function isExpectedSlot(slot, expected) {
  return slot?.date === expected.date && slot?.start === expected.start && slot?.end === expected.end
    && typeof slot.seat === 'string' && slot.seat.length > 0 && slot.seat.length <= 120
    && (!expected.seat || expected.seat === slot.seat);
}

function category(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return name.length <= 120 ? name : '';
}

function seatTypeField(source) {
  const seatType = category(source?.seatType);
  return seatType ? { seatType } : {};
}

function matchesSeatType(slot, expected) {
  const seatType = category(expected.seatType).toLowerCase();
  return !seatType || category(slot?.seatType).toLowerCase() === seatType;
}

function resultPayload(id, result) {
  const status = ['prepared', 'unavailable', 'login', 'error'].includes(result?.status) ? result.status : 'error';
  const messages = {
    prepared: 'Review the slot and finish the booking in Book it.',
    unavailable: 'No available seat matched this slot.',
    login: 'Sign in from the Book it tab, then check again.',
    error: 'Book it could not prepare this slot.',
  };
  return {
    id, status,
    ...(status === 'prepared' ? { seat: result.seat, ...seatTypeField(result) } : {}),
    message: typeof result?.message === 'string' && result.message.trim()
      ? result.message.trim().slice(0, 240) : messages[status],
  };
}

async function inspectSelection(tabId, slot, ownership) {
  const deadline = Date.now() + 7_000;
  do {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab) return { status: 'error', message: 'The Book it tab was closed.' };
    if (tab.status === 'complete') {
      if (!inPortal(tab.url)) return { status: 'login' };
      // Navigation can briefly disconnect the previous content script.
      const result = await portalMessage(tabId, { kind: 'inspect', ...slot, ownership }, 1_800).catch(() => null);
      if (result && result.status !== 'loading') return result;
    }
    await pause(400);
  } while (Date.now() < deadline);
  return { status: 'error', message: 'Check the reservation summary in the Book it tab.' };
}

async function prepare(job, tabId) {
  const found = await ownedTab();
  if (found?.tab.id !== tabId || await portalStatus(found) !== 'ready') return { status: 'login' };
  const { tab } = found;
  let selected;
  for (let retry = 0; retry < 3; retry += 1) {
    try {
      selected = await portalMessage(tab.id, { ...job, kind: 'prepare' });
      break;
    } catch (error) {
      // Only retry a message that Chrome could not deliver to a listener at all.
      if (!error.message.includes('Receiving end does not exist') || retry === 2) {
        return { status: 'error', message: 'Book it did not respond. Check the tab.' };
      }
      await pause(350);
    }
  }
  if (selected?.status === 'login') await setRole(tab.id, 'login');
  if (selected?.status !== 'selected') return selected;
  if (!isExpectedSlot(selected, job)) return { status: 'error', message: 'The selected slot differs from the requested slot.' };
  const seatType = category(selected.seatType).toLowerCase();
  if (job.excludedTypes?.length && (!seatType || job.excludedTypes.some((type) => category(type).toLowerCase() === seatType))) {
    return { status: 'error', message: 'The selected seat could not be verified against your seat type preferences.' };
  }

  // Once a seat was selected, leave this tab alone unless its active flow authorizes Next.
  await setRole(tab.id, 'review');
  const { seat, date, start, end } = selected;
  const slot = { seat, date, start, end, ...seatTypeField(selected) };
  const opening = await portalMessage(tab.id, { kind: 'next', ...slot }, 5_000);
  if (opening?.status !== 'opening') return opening;
  const ownership = crypto.randomUUID();
  const result = await inspectSelection(tab.id, slot, ownership);
  if (result.status === 'login') await setRole(tab.id, 'login');
  if (result.status !== 'prepared') return result;
  if (!isExpectedSlot(result, slot) || !matchesSeatType(result, slot)) {
    return { status: 'error', message: 'The reservation summary differs from the requested seat or slot.' };
  }
  await setRole(tab.id, 'prepared');
  await privateStorage.set({ tracking: { id: job.id, ...slot, ...seatTypeField(result), ownership } });
  return result;
}

async function attention(result) {
  if (result.status !== 'prepared' && result.status !== 'login') return;
  if (result.status === 'login') {
    const { loginNotified } = await privateStorage.get('loginNotified');
    if (loginNotified) return;
    await privateStorage.set({ loginNotified: true });
  }
  await chrome.notifications.create(NOTIFICATION, {
    type: 'basic',
    iconUrl: chrome.runtime.getURL('book.png'),
    title: result.status === 'prepared' ? `Review seat ${result.seat}` : 'Sign in to Book it',
    message: result.message,
  }).catch(() => {});
}

async function submitBooking(token, tracking) {
  if (!tracking || tracking.proof) return false;
  const found = await ownedTab();
  const { id, seat, date, start, end, ownership } = tracking;
  const slot = { seat, date, start, end, ...seatTypeField(tracking) };
  let tab = found?.role === 'prepared' ? found.tab : null;
  if (!tab) {
    const candidates = await chrome.tabs.query({ url: `${PORTAL_ORIGIN}/csp*` });
    for (const candidate of candidates) {
      if (candidate.status !== 'complete' || !detailsPage(candidate.url)) continue;
      const result = await portalMessage(candidate.id,
        { kind: 'inspect', ...slot, ownership, existingOnly: true }, 1500).catch(() => null);
      if (result?.status === 'prepared' && isExpectedSlot(result, tracking) && matchesSeatType(result, tracking)) {
        tab = candidate;
        break;
      }
    }
  }
  if (!detailsPage(tab?.url)) return false;
  await privateStorage.set({ tracking: { ...tracking, submitAttempted: true } });
  const authorization = await bridge('submit', token, { id, ...slot });
  if (authorization.allowed !== true) return false;
  await setRole(tab.id, 'prepared');
  await publish('submitting', 'Submitting the booking and waiting for Book it to confirm.');
  // A disconnected tab may already have submitted. Only the receipt reader can complete this attempt.
  const result = await portalMessage(tab.id, { kind: 'submit', ...slot, ownership }, 5000)
    .catch(() => null);
  if (result?.status === 'error') {
    await bridge('submit-issue', token, { id });
    const message = result.message || 'Check the booking in the Book it tab.';
    await publish('error', message);
    await attention({ status: 'prepared', seat, message });
  }
  return true;
}

async function report(token, pending, maySubmit = false) {
  const { tracking } = await privateStorage.get('tracking');
  const interrupted = pending.id === tracking?.id ? { status: 'prepared', seat: tracking.seat, ...seatTypeField(tracking) } : {
    status: 'error', message: 'The search was interrupted. Check the Book it tab before searching again.',
  };
  const result = pending.result ?? resultPayload(pending.id, interrupted);
  let reply;
  try {
    reply = await bridge('result', token, result);
    if (reply.ok !== true) throw new Error('The assistant did not acknowledge the search result.');
  } catch (error) {
    if (error.status !== 400) throw error;
    await privateStorage.remove('pending');
    await publish('error', 'This search expired. Check the open Book it tab.');
    return;
  }
  await privateStorage.remove('pending');
  if (reply.rejected) {
    await privateStorage.remove('tracking');
    await publish('unavailable', 'The selected seat or time did not match your saved preferences.');
    return;
  }
  if (maySubmit && reply.autoSubmit && result.status === 'prepared' && await submitBooking(token, tracking)) return;
  await publish(result.status, result.message);
  await attention(result);
}

async function recordConfirmation(token, tracking, updatedTab) {
  let proof = tracking.proof;
  if (!proof) {
    const found = await ownedTab();
    if (updatedTab && found?.role === 'prepared' && updatedTab.id !== found.tab.id) return false;
    let candidates;
    if (updatedTab) candidates = [updatedTab];
    else if (found?.role === 'prepared') candidates = [found.tab];
    else candidates = await chrome.tabs.query({ url: `${PORTAL_ORIGIN}/csp*` });
    for (const tab of candidates) {
      if (tab.status !== 'complete' || !confirmationPage(tab.url)) continue;
      // The page script checks the matching per-tab marker even after a browser restart.
      const { id, seat, date, start, end, ownership } = tracking;
      const response = await portalMessage(tab.id, { kind: 'confirmed', seat, date, start, end, ...seatTypeField(tracking), ownership }, 3_000)
        .catch(() => null);
      if (response?.state !== 'confirmed' || response.ok !== true || !isExpectedSlot(response, tracking)
          || typeof response.reference !== 'string' || !response.reference.trim() || response.reference.length > 120) continue;
      proof = { id, seat, date, start, end, reference: response.reference.trim() };
      await setRole(tab.id, 'prepared');
      await privateStorage.set({ tracking: { ...tracking, proof } });
      break;
    }
  }
  if (!proof) return false;
  const reply = await bridge('confirmed', token, proof);
  if (reply.ok !== true) throw new Error('The assistant did not acknowledge the Book it confirmation.');
  await privateStorage.remove('tracking');
  const found = await ownedTab();
  if (found?.role === 'prepared' && confirmationPage(found.tab.url)) await setRole(found.tab.id, 'done');
  await chrome.notifications.clear(NOTIFICATION).catch(() => {});
  await publish('confirmed', 'Confirmed in Book it and added to your bookings.');
  return true;
}

async function useResponse(token, reply, portal, tabId) {
  const { tracking } = await privateStorage.get('tracking');
  if (!reply.job) {
    if (tracking && (tracking.proof || reply.hold) && await recordConfirmation(token, tracking)) return;
    if (reply.hold) {
      if (reply.submissionPhase === 'submitting') {
        await publish('submitting', 'Waiting for Book it to confirm the booking.');
        return;
      }
      if (reply.submissionPhase === 'check') {
        await publish('error', 'Book it has not confirmed the result. Check My Requests before searching again.');
        return;
      }
      await publish('prepared', 'A slot is ready to review in Book it. You can dismiss it in the assistant.');
    } else {
      const { view } = await chrome.storage.local.get('view');
      if (reply.hold === false) {
        if (tracking) await privateStorage.remove('tracking');
        const found = await ownedTab();
        const releasedDetails = ['prepared', 'review'].includes(found?.role) && detailsPage(found.tab.url);
        const completedReceipt = found?.role === 'done' && confirmationPage(found.tab.url);
        if (releasedDetails && (tracking?.submitAttempted || view?.status === 'submitting'
          || view?.message === 'Book it has not confirmed the result. Check My Requests before searching again.')) {
          // Leave the prior tab available for manual review even after the hold is dismissed.
          await newTab(false);
        } else if (releasedDetails || completedReceipt) {
          await chrome.tabs.update(found.tab.id, { url: PORTAL });
          await setRole(found.tab.id, 'search');
        }
      }
      if (!view || !['confirmed', 'unavailable', 'error'].includes(view.status)) {
        await publish('idle', 'Assistant connected. Waiting for a search.');
      }
    }
    return;
  }
  if (portal !== 'ready') return;
  const { job } = reply;
  if (tracking) await privateStorage.remove('tracking');
  await privateStorage.set({ pending: { id: job.id } });
  await publish('preparing', 'Searching for a seat in Book it…');
  let result;
  try {
    result = await prepare(job, tabId);
  } catch (error) {
    result = { status: 'error', message: error.message };
  }
  const pending = { id: job.id, result: resultPayload(job.id, result) };
  await privateStorage.set({ pending });
  await report(token, pending, true);
}

const portalMessages = {
  login: 'Sign in to HSG in the Book it tab. Your pairing is still valid.',
  unchecked: 'Open Book it and check that the search form is visible.',
  ready: 'Book it is ready.',
};

function verifyBridge(response) {
  if (response.bridgeVersion !== BRIDGE_VERSION || response.updateRequired) {
    throw Object.assign(new Error('Restart the local assistant and reload this extension.'), { connection: 'update' });
  }
}

async function check() {
  const { token, pending, tracking, pairingVersion } = await privateStorage.get(['token', 'pending', 'tracking', 'pairingVersion']);
  if (!token) return;
  try {
    // An older assistant ignores portal status. Use the non-claiming handshake before polling.
    if (pairingVersion !== BRIDGE_VERSION) await registerPairing(token);
    else verifyBridge(await bridge('pair', token));
    const found = await ownedTab();
    const portal = tracking ? 'unchecked' : await portalStatus(found);
    const response = await bridge('next', token, undefined, pending && portal === 'ready' ? 'unchecked' : portal);
    verifyBridge(response);
    await chrome.storage.local.set({ connection: { status: portal, message: portalMessages[portal] } });
    if (portal === 'login') {
      await attention({ status: 'login', message: portalMessages.login });
    } else if (portal === 'ready') {
      const { loginNotified } = await privateStorage.get('loginNotified');
      if (loginNotified) {
        await privateStorage.remove('loginNotified');
        await chrome.notifications.clear(NOTIFICATION).catch(() => {});
      }
    }
    if (pending) {
      await report(token, pending);
      return;
    }
    await useResponse(token, response, portal, found?.tab.id);
  } catch (error) {
    if (error.connection) {
      await chrome.storage.local.set({ connection: { status: error.connection, message: error.message } });
    } else {
      const { view } = await chrome.storage.local.get('view');
      if (!['submitting', 'error'].includes(view?.status)) await publish('error', error.message);
    }
  }
}

async function registerPairing(token) {
  await access;
  const current = await privateStorage.get(['token', 'pairingVersion']);
  const response = await bridge('pair', token);
  verifyBridge(response);
  if (current.token !== token) {
    await privateStorage.remove(['pending', 'tracking']);
  }
  if (current.pairingVersion === 4) {
    const { view } = await chrome.storage.local.get('view');
    const obsoleteTransport = view?.status === 'error' && [
      'Start the local assistant on this PC and check that it is open on port 47229.',
      'Pairing code rejected. Copy the current code from the local assistant.',
      'Restart Ouvrir-assistant to load the current version.',
    ].includes(view.message);
    if (obsoleteTransport) await chrome.storage.local.remove('view');
  }
  await privateStorage.set({ token, pairingVersion: BRIDGE_VERSION });
  await chrome.storage.local.set({
    paired: true, connection: { status: 'unchecked', message: portalMessages.unchecked },
  });
}

async function pair(value) {
  const token = typeof value === 'string' ? value.trim() : '';
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) throw new Error('Paste the pairing code from the local assistant.');
  await registerPairing(token);
  // Pairing never waits for Book it or for a queued search.
  start();
}

function start() {
  ensureAlarm().catch(error => console.warn('Book it alarm:', error.message));
}

chrome.runtime.onInstalled.addListener(start);
chrome.runtime.onStartup.addListener(start);
chrome.alarms.onAlarm.addListener(({ name }) => {
  if (name === ALARM) enqueue(check).catch(() => {});
});
chrome.notifications.onClicked.addListener((id) => {
  if (id === NOTIFICATION) enqueue(openBookIt).catch(() => {});
});
chrome.tabs.onUpdated.addListener((id, change, tab) => {
  if ((change.status !== 'complete' && !change.url) || !confirmationPage(tab.url)) return;
  enqueue(async () => {
    const { token, pending, tracking } = await privateStorage.get(['token', 'pending', 'tracking']);
    if (token && tracking && !pending) await recordConfirmation(token, tracking, tab);
  }).catch(() => {});
});

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  const localPage = sender.frameId === 0 && ASSISTANT_PAGES.has(sender.url);
  const popup = sender.url === chrome.runtime.getURL('popup.html');
  if (message?.kind === 'status-local') {
    if (!localPage) return;
    access.then(() => respond({ ok: true }), () => respond({ ok: false }));
    return true;
  }
  if (message?.kind === 'preview-local') {
    if (!localPage) return;
    if (previewActive) {
      respond({ ok: false, message: 'An availability check is already in progress.' });
      return true;
    }
    previewActive = true;
    enqueue(() => previewAvailability(message)).then(
      result => respond({ ok: true, result }),
      error => respond({ ok: false, message: error.message }),
    ).finally(() => { previewActive = false; });
    return true;
  }
  if (['pair-local', 'open-local'].includes(message?.kind) ? !localPage : !popup) return;
  const actions = {
    pair: () => pair(message.token), 'pair-local': () => pair(message.token),
    check, open: openBookIt, 'open-local': openBookIt,
  };
  const action = actions[message?.kind];
  if (!Object.hasOwn(actions, message?.kind)) return;
  const pending = ['pair', 'pair-local'].includes(message.kind) ? action() : enqueue(action);
  pending.then(() => respond({ ok: true }), (error) => respond({ ok: false, message: error.message }));
  return true;
});

start();
