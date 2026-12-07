import preferences from './extension/seat-preferences.js';

export const { seatKey, seatRank, seatTypeAllowed } = preferences;

export function needsSeatTypes(profile) {
  return Boolean(profile.excludedTypes?.length
    || profile.seats.some(value => !/^(?:d-\d+|\d+-[a-z0-9]+-a09)$/i.test(seatKey(value))));
}

export function allowsSeat(profile, seat, seatType) {
  if (!seatTypeAllowed(profile.excludedTypes ?? [], seatType)) return false;
  return !profile.seats.length || profile.fallback || seatRank(profile.seats, seat, seatType) >= 0;
}
