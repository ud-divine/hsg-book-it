import { randomUUID } from 'node:crypto';
import { liveWindows } from './live-planner.mjs';
import { allowsSeat, needsSeatTypes } from './seat-rules.mjs';

const delay = 15 * 60_000;
const nextSlotDelay = 60_000;
const slotKey = (profileId, slot) => [profileId, slot.date, slot.start, slot.end].join('/');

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
  let continuation = null;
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

  function eligibleSlots(settings, bookings) {
    const profile = settings.profiles.find(item => item.id === settings.activeProfileId);
    const existing = bookings.filter(item => item.profileId === profile.id && item.source === 'hsg');
    return liveWindows(profile, clock(), existing, settings.releaseTime);
  }

  function stillEligible(settings, bookings) {
    return settings.mode === 'hsg' && settings.activeProfileId === job.profileId
      && (job.manual || settings.auto || needsAutomaticClient())
      && eligibleSlots(settings, bookings).some(slot =>
        slot.date === job.date && slot.start === job.start && slot.end === job.end);
  }

  function queue(manual = false, targetDate = null) {
    const { settings, bookings, prepared } = read();
    requireInput(!prepared, 'Finish or dismiss the pending booking in Chrome first.');
    requireInput(!job, 'Chrome is already searching for a seat.');
    if (manual) halted = false;
    const profile = settings.profiles.find(item => item.id === settings.activeProfileId);
    const now = clock();
    const slots = eligibleSlots(settings, bookings).filter(slot => !targetDate || slot.date === targetDate);
    continuation = null;
    if (now.time >= settings.releaseTime) lastOpening = now.date + 'T' + settings.releaseTime;
    lastAttempt = Date.now();
    for (const [key, attempt] of tried) {
      if (lastAttempt - attempt > 24 * 60 * 60_000) tried.delete(key);
    }
    const age = slot => tried.get(slotKey(profile.id, slot)) ?? 0;
    const slot = slots.sort((a, b) => age(a) - age(b))[0];
    if (!slot) return status('This profile has no eligible slots in the next six days.');
    job = { id: randomUUID(), ...slot, profileId: profile.id, manual, leased: false };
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
    Object.assign(job, {
      seats: profile.seats, fallback: profile.fallback, excludedTypes: profile.excludedTypes ?? [],
      autoSubmit: profile.autoSubmit === true,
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
        tried.set(slotKey(profileId, job), Date.now());
        job = null;
        status('The selected seat did not match the saved seat preferences.');
        return { ok: true, rejected: true };
      }
      ready({ id, date, start, end, seat, seatType, profileId, autoSubmit });
    } else if (input.status === 'login') {
      portal = 'login';
      lastPortalCheck = lastContact;
      job = { ...job, id: randomUUID(), leased: false };
      status('Sign in to your HSG account in Chrome.');
      return { ok: true };
    } else {
      tried.set(slotKey(profileId, job), Date.now());
      const detail = typeof input.message === 'string'
        ? input.message.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200)
        : '';
      if (input.status === 'unavailable') {
        status(detail || 'No available seat matched this slot and your preferences.');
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
      tried.set(slotKey(job.profileId, job), Date.now());
      job = null;
      halted = true;
      status('Chrome took too long to respond. Check Book it before searching again.');
    }
    const { settings, prepared } = read();
    if (settings.mode !== 'hsg' || !(settings.auto || needsAutomaticClient()) || !connected() || outdated()
      || job || prepared || halted) return;
    if (continuation && continuation.profileId === settings.activeProfileId && needsAutomaticClient()) {
      if (Date.now() >= continuation.at) queue(false, continuation.date);
      return;
    }
    continuation = null;
    const now = clock();
    const justOpened = now.time >= settings.releaseTime && lastOpening !== now.date + 'T' + settings.releaseTime;
    if (justOpened || Date.now() - lastAttempt >= delay) queue();
  }

  function nextScan() {
    const { settings, prepared } = read();
    if (settings.mode !== 'hsg' || !(settings.auto || needsAutomaticClient()) || !portalReady()
      || outdated() || job || prepared || halted) return null;
    if (continuation && continuation.profileId === settings.activeProfileId && needsAutomaticClient()) {
      return new Date(Math.max(Date.now(), continuation.at)).toISOString();
    }
    return new Date(Math.max(Date.now(), lastAttempt + delay)).toISOString();
  }

  function skip(prepared) {
    if (prepared) tried.set(slotKey(prepared.profileId, prepared), Date.now());
  }

  function afterConfirmation(prepared) {
    const { settings, bookings } = read();
    if (!prepared.submissionAt || !needsAutomaticClient()) return;
    if (eligibleSlots(settings, bookings).some(slot => slot.date === prepared.date)) {
      continuation = { date: prepared.date, profileId: prepared.profileId, at: Date.now() + nextSlotDelay };
    }
  }

  return { connected, outdated, portalStatus, portalReady, active: () => Boolean(job),
    nextScan, poll, queue, result, skip, tick, afterConfirmation };
}
