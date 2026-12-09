import { DAYS } from './schedule.mjs';
const VERSION = 1;
const MAX_BOOKINGS = 5000;
const MANUAL = 'manual';
const LEGACY = 'legacy-hsg';

export class InputError extends Error {}

function requireInput(condition, message) {
  if (!condition) throw new InputError(message);
}

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value);
const time = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);

function date(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value;
}

function cleanText(value, max, label) {
  requireInput(typeof value === 'string', label + ' is required.');
  const clean = value.trim();
  requireInput(clean.length > 0 && clean.length <= max && !/[\u0000-\u001f\u007f]/.test(clean),
    label + ' is empty, too long, or contains an invalid character.');
  return clean;
}

function cleanList(list, label) {
  requireInput(Array.isArray(list) && list.length <= 40, 'Use up to 40 entries per preference list.');
  const values = list.map(value => cleanText(value, 120, label));
  const keys = values.map(value => value.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase());
  requireInput(new Set(keys).size === keys.length, 'Remove duplicate entries from the preference list.');
  return values;
}

function cleanWindows(slots) {
  requireInput(Array.isArray(slots) && slots.length <= 3, 'Use up to three time windows per day.');
  const windows = slots.map(slot => {
    requireInput(Array.isArray(slot) && slot.length === 2 && slot.every(time) && slot[0] < slot[1],
      'Each time window must end after it starts.');
    return [...slot];
  }).sort(([a], [b]) => a.localeCompare(b));
  requireInput(windows.every((slot, i) => i === 0 || slot[0] >= windows[i - 1][1]),
    'Time windows on the same day must not overlap.');
  return windows;
}

function cleanProfile(profile, legacy = false) {
  requireInput(object(profile) && id(profile.id), 'Invalid profile ID.');
  requireInput(object(profile.weekly) && Object.keys(profile.weekly).every(day => DAYS.includes(day))
    && object(profile.overrides), 'Invalid schedule.');
  const overrides = Object.entries(profile.overrides).sort(([a], [b]) => a.localeCompare(b));
  requireInput(overrides.length <= 365 && overrides.every(([day]) => date(day)), 'Invalid date overrides.');
  requireInput(typeof profile.fallback === 'boolean', 'Invalid fallback preference.');
  requireInput(Number.isInteger(profile.minMinutes) && profile.minMinutes >= 15 && profile.minMinutes <= 480,
    'Use a minimum duration of 15 to 480 minutes.');
  return {
    id: profile.id,
    name: cleanText(profile.name, 80, 'Profile name'),
    weekly: Object.fromEntries(DAYS.map(day => [day, cleanWindows(Object.hasOwn(profile.weekly, day) ? profile.weekly[day] : [])])),
    overrides: Object.fromEntries(overrides.map(([day, slots]) => [day, cleanWindows(slots)])),
    seats: cleanList(profile.seats, 'Preferred seat or type'),
    excludedTypes: cleanList(legacy && !Object.hasOwn(profile, 'excludedTypes') ? [] : profile.excludedTypes, 'Excluded type'),
    fallback: profile.fallback,
    minMinutes: profile.minMinutes,
  };
}

function emptyProfile(id, name) {
  return cleanProfile({ id, name, weekly: {}, overrides: {}, seats: [], excludedTypes: [], fallback: false, minMinutes: 60 });
}

export function initialState() {
  return { version: VERSION, activeProfileId: 'default', profiles: [emptyProfile('default', 'My profile')],
    bookings: [], importedLegacy: false };
}

function cleanProfiles(profiles, activeProfileId, legacy) {
  requireInput(Array.isArray(profiles) && profiles.length >= 1 && profiles.length <= 20, 'Use one to 20 profiles.');
  const clean = profiles.map(profile => cleanProfile(profile, legacy));
  requireInput(new Set(clean.map(profile => profile.id)).size === clean.length, 'Profile IDs must be unique.');
  requireInput(clean.some(profile => profile.id === activeProfileId), 'Invalid active profile.');
  return clean;
}

function cleanBooking(booking, bookingId, profileId, source) {
  requireInput(object(booking) && id(bookingId) && id(profileId), 'Invalid booking entry.');
  const seat = cleanText(booking.seat, 120, 'Seat ID').normalize('NFKC').toUpperCase();
  requireInput(/^\d{1,5}-[A-Z0-9]{1,8}-A09$/.test(seat), 'Enter a full A09 seat ID, for example 006-EG-A09.');
  requireInput(date(booking.date) && time(booking.start) && time(booking.end) && booking.start < booking.end,
    'Check the date and booking times.');
  return { id: bookingId, profileId, source, seat, date: booking.date, start: booking.start, end: booking.end };
}

function checkBookings(bookings, profiles) {
  requireInput(bookings.length <= MAX_BOOKINGS, 'Too many journal entries.');
  const profileIds = new Set(profiles.map(profile => profile.id));
  const ids = new Set();
  const slots = new Map();
  for (const booking of bookings) {
    requireInput(profileIds.has(booking.profileId), 'A booking refers to an unknown profile.');
    requireInput(!ids.has(booking.id), 'Booking IDs must be unique.');
    ids.add(booking.id);
    const key = booking.profileId + '/' + booking.date;
    const day = slots.get(key) ?? [];
    day.push(booking);
    slots.set(key, day);
  }
  for (const day of slots.values()) {
    day.sort((a, b) => a.start.localeCompare(b.start));
    requireInput(day.every((booking, index) => index === 0 || booking.start >= day[index - 1].end),
      'Bookings for the same profile must not overlap or repeat.');
  }
}

export function readState(saved) {
  if (saved === undefined) return initialState();
  requireInput(object(saved) && saved.version === VERSION, 'Unsupported local data version. Nothing was changed.');
  requireInput(typeof saved.importedLegacy === 'boolean' && Array.isArray(saved.bookings)
    && saved.bookings.length <= MAX_BOOKINGS, 'Invalid local data. Nothing was changed.');
  const profiles = cleanProfiles(saved.profiles, saved.activeProfileId);
  const bookings = saved.bookings.map(booking => {
    requireInput(object(booking) && [MANUAL, LEGACY].includes(booking.source), 'Invalid local booking source.');
    return cleanBooking(booking, booking.id, booking.profileId, booking.source);
  });
  checkBookings(bookings, profiles);
  return { version: VERSION, activeProfileId: saved.activeProfileId, profiles, bookings, importedLegacy: saved.importedLegacy };
}

export function importLegacy(legacy) {
  requireInput(object(legacy) && object(legacy.settings) && Array.isArray(legacy.bookings)
    && legacy.bookings.length <= MAX_BOOKINGS, 'Select a valid copy of the legacy assistant.json file.');
  const { profiles: list, activeProfileId } = legacy.settings;
  const profiles = cleanProfiles(list, activeProfileId, true);
  const bookings = [];
  const references = new Set();
  for (const item of legacy.bookings) {
    requireInput(object(item), 'Invalid legacy booking entry.');
    if (item.source === 'demo') continue;
    requireInput(item.source === 'hsg', 'Unknown legacy booking source.');
    if (item.reference != null && item.reference !== '') {
      const reference = cleanText(item.reference, 120, 'Legacy booking reference').replace(/\s+/gu, '').toUpperCase();
      requireInput(!references.has(reference), 'Duplicate legacy booking reference.');
      references.add(reference);
    }
    bookings.push(cleanBooking(item, item.id, item.profileId, LEGACY));
  }
  checkBookings(bookings, profiles);
  const counts = { profiles: profiles.length, bookings: bookings.length, overrides: 0, windows: 0 };
  for (const profile of profiles) {
    const overrides = Object.values(profile.overrides);
    counts.overrides += overrides.length;
    counts.windows += [...Object.values(profile.weekly), ...overrides].reduce((total, slots) => total + slots.length, 0);
  }
  return { counts, state: { version: VERSION, activeProfileId, profiles, bookings, importedLegacy: true } };
}

export function previewImport(state, legacy) {
  requireInput(!state.importedLegacy, 'Legacy data was already imported.');
  requireInput(JSON.stringify(state) === JSON.stringify(initialState()),
    'Import is only available before you add or change local data.');
  return importLegacy(legacy);
}

export function updateState(state, message, newId = () => crypto.randomUUID()) {
  switch (message.type) {
    case 'save-profile': {
      const draft = cleanProfile(message.profile);
      const base = cleanProfile(message.baseProfile);
      const current = state.profiles.find(profile => profile.id === draft.id);
      requireInput(current && JSON.stringify(base) === JSON.stringify(current), 'This profile changed. Reload it before saving.');
      return { ...state, profiles: state.profiles.map(profile => profile === current ? draft : profile) };
    }
    case 'create-profile': {
      requireInput(state.profiles.length < 20, 'Use one to 20 profiles.');
      const profile = emptyProfile(newId(), message.name);
      requireInput(!state.profiles.some(existing => existing.id === profile.id), 'Duplicate profile ID.');
      return { ...state, activeProfileId: profile.id, profiles: [...state.profiles, profile] };
    }
    case 'activate-profile':
      requireInput(state.profiles.some(profile => profile.id === message.id), 'Invalid profile selection.');
      return { ...state, activeProfileId: message.id };
    case 'record-booking': {
      requireInput(message.profileId == null || message.profileId === state.activeProfileId,
        'The active profile changed. Reload before recording.');
      const booking = cleanBooking(message.booking, newId(), state.activeProfileId, MANUAL);
      const bookings = [booking, ...state.bookings];
      checkBookings(bookings, state.profiles);
      return { ...state, bookings };
    }
    case 'import':
      return previewImport(state, message.legacy).state;
    default:
      throw new InputError('Unknown action.');
  }
}
