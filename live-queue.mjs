import { randomUUID } from 'node:crypto';
import { containingWindow, effectiveWindows, freeTimeRanges, liveWindows, validLiveSlot, windowHasBooking } from './live-planner.mjs';
import { allowsSeat, needsSeatTypes } from './seat-rules.mjs';

const delay = 15 * 60_000;
const probeBudget = 16;
const slotKey = (profileId, slot) => [profileId, slot.date, slot.start, slot.end].join('/');
const accountBookings = bookings => bookings.filter(item => item.source === 'hsg');
const matchesWindow = (profile, window) => effectiveWindows(profile, window.date)
  .some(([from, to]) => from === window.start && to === window.end);
const canSearchSeats = profile => profile.fallback || Boolean(profile.seats.length);
const continuousWithBooking = (slot, window, bookings) => !windowHasBooking(window, bookings)
  || bookings.some(booking => windowHasBooking(window, [booking])
    && (booking.end === slot.start || booking.start === slot.end));

export function createQueue({ read, clock, ready, status, requireInput }) {
  let job = null;
  let lastContact = 0;
  let lastPortalCheck = 0;
  let portal = 'unchecked';
  let leasePausedAt = null;
  let lastAutomaticClient = 0;
  let lastTypeClient = 0;
  let lastAttempt = 0;
  let lastOpening = '';
  let halted = false;
  let resume = null;
  const tried = new Map();
  const recent = timestamp => Date.now() - timestamp < 150_000;
  const needsAutomaticClient = () => {
    const { settings } = read();
    return settings.mode === 'hsg' && settings.profiles.some(
      profile => profile.id === settings.activeProfileId && profile.autoSubmit === true,
    );
  };
  const needsTypeClient = () => {
    const { settings } = read();
    return settings.mode === 'hsg' && needsSeatTypes(settings.profiles.find(item => item.id === settings.activeProfileId));
  };
  const outdated = () => recent(lastContact) &&
    ((needsAutomaticClient() && !recent(lastAutomaticClient)) || (needsTypeClient() && !recent(lastTypeClient)));
  const connected = () => recent(lastContact);
  const portalStatus = () => recent(lastPortalCheck) ? portal : 'unchecked';
  const portalReady = () => portalStatus() === 'ready';

  function stillEligible(settings, bookings) {
    const profile = settings.profiles.find(item => item.id === job.profileId);
    const existing = accountBookings(bookings);
    return settings.mode === 'hsg' && settings.activeProfileId === job.profileId
      && (job.manual || settings.auto || needsAutomaticClient())
      && canSearchSeats(profile) && matchesWindow(profile, job.window)
      && (job.pinned || !windowHasBooking(job.window, existing))
      && continuousWithBooking(job, job.window, existing)
      && validLiveSlot(profile, clock(), existing, settings.releaseTime, job);
  }

  function probeKey(profile, existing, window) {
    return JSON.stringify([slotKey(profile.id, window), profile.minMinutes, profile.seats,
      profile.fallback, profile.excludedTypes, existing.filter(booking => booking.date === window.date)]);
  }

  function nextCandidate(profile, now, existing, releaseTime, window, checked) {
    return liveWindows(profile, now, existing, releaseTime, window.date, window)
      .find(candidate => !checked.has(slotKey(profile.id, candidate))
        && continuousWithBooking(candidate, window, existing));
  }

  function queue(manual = false, targetDate = null, targetWindow = null) {
    const { settings, bookings, prepared } = read();
    requireInput(!prepared, 'Finish or dismiss the pending booking in Chrome first.');
    requireInput(!job, 'Chrome is already searching for a seat.');
    const profile = settings.profiles.find(item => item.id === settings.activeProfileId);
    const pinned = targetDate !== null || targetWindow !== null;
    const requested = pinned && { date: targetDate, start: targetWindow?.start, end: targetWindow?.end };
    requireInput(!pinned || (typeof targetDate === 'string' && matchesWindow(profile, requested)),
      'Select the exact saved window on that date.');
    if (manual) {
      requireInput(canSearchSeats(profile), 'Add a preferred seat or allow alternate seats.');
      halted = false;
    }
    const now = clock();
    if (now.time >= settings.releaseTime) lastOpening = now.date + 'T' + settings.releaseTime;
    lastAttempt = Date.now();
    if (!canSearchSeats(profile)) return status('Add a preferred seat or allow alternate seats.');
    for (const [key, attempt] of tried) {
      if (lastAttempt - attempt > 24 * 60 * 60_000) tried.delete(key);
    }
    const existing = accountBookings(bookings);
    let window = requested;
    if (!window) {
      const slots = liveWindows(profile, now, existing, settings.releaseTime);
      const eligible = new Map();
      for (const slot of slots) {
        const saved = containingWindow(profile, slot);
        const key = slotKey(profile.id, saved);
        if (!eligible.has(key) && !windowHasBooking(saved, existing)) eligible.set(key, saved);
      }
      const age = key => tried.get(key) ?? 0;
      window = [...eligible.entries()].sort(([a], [b]) => age(a) - age(b))[0]?.[1];
    }
    if (!window) return status('This profile has no eligible slots in the next six days.');
    const key = probeKey(profile, existing, window);
    const checked = pinned && resume?.key === key && lastAttempt < resume.expires ? resume.checked : new Set();
    if (pinned) resume = null;
    const slot = nextCandidate(profile, now, existing, settings.releaseTime, window, checked);
    const reviewOnly = windowHasBooking(window, existing);
    if (!slot) return status(reviewOnly ? 'No eligible slot touches a confirmed booking in this window.'
      : 'No eligible slot remains in the selected window.');
    job = { id: randomUUID(), ...slot, profileId: profile.id, manual, pinned, window, key, checked,
      count: 0, leased: false, reviewOnly };
    tried.set(slotKey(profile.id, window), lastAttempt);
    status('The Chrome extension will start the search when Book it is ready.');
  }

  function poll(busy, supportsAutoSubmit, supportsSeatTypes = false, reportedPortal) {
    lastContact = Date.now();
    if (supportsAutoSubmit) lastAutomaticClient = lastContact;
    if (supportsSeatTypes) lastTypeClient = lastContact;
    const knownPortal = ['login', 'unchecked', 'ready'].includes(reportedPortal);
    if (reportedPortal !== undefined) {
      portal = knownPortal ? reportedPortal : 'unchecked';
      lastPortalCheck = lastContact;
      if (job?.leased && portal === 'login') leasePausedAt ??= lastContact;
      if (leasePausedAt !== null && portal === 'ready') {
        if (job?.leased) job.expires += lastContact - leasePausedAt;
        leasePausedAt = null;
      }
    }
    const { settings, bookings, prepared } = read();
    if ((needsAutomaticClient() && !supportsAutoSubmit) || (needsTypeClient() && !supportsSeatTypes)) {
      return { job: null, hold: Boolean(prepared), updateRequired: true };
    }
    if (reportedPortal !== undefined && !knownPortal) {
      return { job: null, hold: Boolean(prepared), updateRequired: true };
    }
    if (reportedPortal !== 'ready' || busy || prepared || !job || job.leased) {
      return { job: null, hold: Boolean(prepared) };
    }
    if (!stillEligible(settings, bookings)) {
      job = null;
      status('The queued slot no longer matches the saved schedule. Search again.');
      return { job: null, hold: false };
    }
    const profile = settings.profiles.find(item => item.id === job.profileId);
    const existing = accountBookings(bookings);
    const key = probeKey(profile, existing, job.window);
    if (job.checked.size && key !== job.key) {
      job = null;
      status('Preferences or bookings changed during the search. Search this window again.');
      return { job: null, hold: false };
    }
    job.reviewOnly ||= windowHasBooking(job.window, existing);
    Object.assign(job, {
      seats: profile.seats, fallback: profile.fallback, excludedTypes: profile.excludedTypes ?? [],
      autoSubmit: profile.autoSubmit === true && !job.reviewOnly, key,
    });
    job.leased = true;
    job.expires = lastContact + 4 * 60_000;
    status('Chrome is searching for a seat in Book it.');
    const { id, date, start, end, seats, fallback, excludedTypes } = job;
    return { job: { id, date, start, end, seats, fallback, excludedTypes }, hold: false };
  }

  function result(input) {
    requireInput(input && typeof input.id === 'string' && input.id === job?.id && job.leased,
      'This search has expired. Start a new search from the assistant.');
    requireInput(['prepared', 'unavailable', 'login', 'error'].includes(input.status), 'Invalid Chrome result.');
    lastContact = Date.now();
    leasePausedAt = null;
    const { id, date, start, end, profileId, autoSubmit } = job;
    if (input.status === 'prepared') {
      const seat = typeof input.seat === 'string' ? input.seat.trim() : '';
      requireInput(/^[A-Z0-9]+(?:-[A-Z0-9]+)+-A09$/i.test(seat) && seat.length <= 60,
        'The selected seat is outside building A09.');
      const seatType = typeof input.seatType === 'string' && input.seatType.length <= 120
        && !/[\u0000-\u001f\u007f]/.test(input.seatType) ? input.seatType.trim() : '';
      const { settings, bookings } = read();
      const active = settings.profiles.find(item => item.id === profileId);
      if (!stillEligible(settings, bookings)) {
        job = null;
        status('The selected slot no longer matches the saved schedule. Search again.');
        return { ok: true, rejected: true };
      }
      if (!allowsSeat(job, seat, seatType) || !allowsSeat(active, seat, seatType)) {
        job = null;
        status('The selected seat did not match the saved seat preferences.');
        return { ok: true, rejected: true };
      }
      const existing = accountBookings(bookings);
      const reviewOnly = job.reviewOnly || windowHasBooking(job.window, existing);
      ready({ id, date, start, end, seat, seatType, profileId, autoSubmit: autoSubmit && !reviewOnly,
        ...(reviewOnly ? { reviewOnly, remainingGaps: freeTimeRanges(job.window, [...existing, job]) } : {}) });
    } else if (input.status === 'login') {
      portal = 'login';
      lastPortalCheck = lastContact;
      job = { ...job, id: randomUUID(), leased: false };
      status('Sign in to your HSG account in Chrome.');
      return { ok: true };
    } else {
      const detail = typeof input.message === 'string'
        ? input.message.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
        : '';
      if (input.status === 'unavailable') {
        const { settings, bookings } = read();
        const profile = settings.profiles.find(item => item.id === profileId);
        const existing = accountBookings(bookings);
        if (!profile || probeKey(profile, existing, job.window) !== job.key) {
          status('Preferences or bookings changed during the search. Search this window again.');
        } else {
          job.checked.add(slotKey(profileId, job));
          job.count++;
          const next = nextCandidate(profile, clock(), existing, settings.releaseTime, job.window, job.checked);
          if (next && job.count < probeBudget) {
            job = { ...job, ...next, id: randomUUID(), leased: false };
            status('No match at the last time checked. Chrome will check the next time in the same window.');
            return { ok: true };
          }
          if (next && job.pinned) resume = { key: job.key, checked: job.checked, expires: Date.now() + delay };
          lastAttempt = Date.now();
          status(next ? 'Search incomplete. No match in the times checked.' + (job.pinned
            ? ' Search this window again within 15 minutes to check the remaining times.' : '')
            : 'No available seat matched the eligible times checked in this window.');
        }
      } else {
        halted = true;
        status('Chrome could not prepare this slot. Check Book it before searching again.' + (detail ? ' ' + detail : ''));
      }
    }
    job = null;
    return { ok: true };
  }

  function tick() {
    if (job?.leased && leasePausedAt === null && Date.now() >= job.expires) {
      job = null;
      halted = true;
      status('Chrome took too long to respond. Check Book it before searching again.');
    }
    const { settings, prepared } = read();
    if (settings.mode !== 'hsg' || !(settings.auto || needsAutomaticClient()) || !connected() || outdated()
      || job || prepared || halted) return;
    const now = clock();
    const justOpened = now.time >= settings.releaseTime && lastOpening !== now.date + 'T' + settings.releaseTime;
    if (justOpened || Date.now() - lastAttempt >= delay) queue();
  }

  function nextScan() {
    const { settings, prepared } = read();
    if (settings.mode !== 'hsg' || !(settings.auto || needsAutomaticClient()) || !portalReady()
      || outdated() || job || prepared || halted) return null;
    return new Date(Math.max(Date.now(), lastAttempt + delay)).toISOString();
  }

  function skip(prepared) {
    if (!prepared) return;
    const profile = read().settings.profiles.find(item => item.id === prepared.profileId);
    const window = profile && containingWindow(profile, prepared);
    if (window) tried.set(slotKey(prepared.profileId, window), Date.now());
  }

  return { connected, outdated, portalStatus, portalReady, active: () => Boolean(job),
    nextScan, poll, queue, result, skip, tick };
}
