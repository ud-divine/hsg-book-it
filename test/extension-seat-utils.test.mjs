import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MAX_FAVOURITES,
  SEAT_ID_RE,
  analyzeSeat,
  collectUnmappedSeats,
  filterCatalog,
  floorFromSeatId,
  isExactSeatId,
  moveFavouriteSeat,
  normalizeKey,
  normalizeSeatId,
  toggleFavouriteSeat,
} from '../extension-app/seat-utils.mjs';

const CATALOG = [
  { id: '006-EG-A09', floor: 'eg', floorLabel: 'A 09-00.EG', x: 150.5, y: 504.4, shape: 'nonbookable', bookable: false, furniture: 'Non-bookable' },
  { id: '007-EG-A09', floor: 'eg', floorLabel: 'A 09-00.EG', x: 150.3, y: 393.1, shape: 'table', bookable: true, furniture: 'Long wooden table' },
  { id: '008-EG-A09', floor: 'eg', floorLabel: 'A 09-00.EG', x: 150.8, y: 371.6, shape: 'table', bookable: true, furniture: 'Grey wooden table' },
  { id: '193-EG-A09', floor: 'eg', floorLabel: 'A 09-00.EG', x: 504.7, y: 514, shape: 'box', bookable: true, furniture: 'Moss green honeycomb' },
  { id: '006-OG-A09', floor: 'og', floorLabel: 'A 09-01.OG', x: 200, y: 300, shape: 'table', bookable: true, furniture: 'Grey wooden table' },
  { id: '211-OG-A09', floor: 'og', floorLabel: 'A 09-01.OG', x: 284.5, y: 573.7, shape: 'table', bookable: true, furniture: 'Grey wooden table' },
];

test('normalization and exact ID helpers preserve leading zeros and floor identity', () => {
  assert.equal(MAX_FAVOURITES, 40);
  assert.ok(SEAT_ID_RE.test('006-EG-A09'));
  assert.equal(normalizeKey('  Moss  green\n honeycomb '), 'moss green honeycomb');
  assert.equal(normalizeSeatId(' 006-eg-a09 '), '006-EG-A09');
  assert.equal(isExactSeatId('006-EG-A09'), true);
  assert.equal(isExactSeatId('6-EG-A09'), true);
  assert.equal(isExactSeatId('007-EG-A09 to 009-EG-A09'), false);
  assert.equal(floorFromSeatId('006-EG-A09'), 'eg');
  assert.equal(floorFromSeatId('211-og-a09'), 'og');
  assert.equal(floorFromSeatId('Standing desk'), null);
});

test('exact matching never confuses 006-EG-A09, 6-EG-A09, and 006-OG-A09', () => {
  const profile = { id: 'p1', seats: ['006-EG-A09'], excludedTypes: [] };
  const bookings = [
    { id: 'b1', profileId: 'p1', seat: '006-EG-A09', date: '2026-12-09', start: '10:00', end: '12:00' },
    { id: 'b2', profileId: 'p1', seat: '006-EG-A09', date: '2026-12-08', start: '09:00', end: '11:00' },
    { id: 'b3', profileId: 'other', seat: '006-EG-A09', date: '2026-12-08', start: '13:00', end: '14:00' },
  ];

  const eg006 = analyzeSeat(CATALOG[0], profile, bookings);
  assert.equal(eg006.isExactFavourite, true);
  assert.equal(eg006.favouriteIndex, 0);
  assert.equal(eg006.favouriteRank, 1);
  assert.equal(eg006.bookable, false);
  assert.deepEqual(eg006.bookingsForSeat.map((b) => b.id), ['b2', 'b1']);

  const eg6 = analyzeSeat({ ...CATALOG[0], id: '6-EG-A09' }, profile, bookings);
  assert.equal(eg6.isExactFavourite, false);
  assert.equal(eg6.favouriteIndex, -1);
  assert.equal(eg6.favouriteRank, null);
  assert.deepEqual(eg6.bookingsForSeat, []);

  const og006 = analyzeSeat(CATALOG[4], profile, bookings);
  assert.equal(og006.isExactFavourite, false);
  assert.equal(og006.favouriteIndex, -1);
  assert.deepEqual(og006.bookingsForSeat, []);
});

test('toggleFavouriteSeat adds/removes exact IDs, enforces 40-entry limit, and stays immutable', () => {
  const initial = ['Moss green honeycomb', '006-EG-A09'];
  const removed = toggleFavouriteSeat(initial, '006-eg-a09');
  assert.deepEqual(removed, ['Moss green honeycomb']);
  assert.deepEqual(initial, ['Moss green honeycomb', '006-EG-A09']);

  const added = toggleFavouriteSeat(removed, ' 006-og-a09 ');
  assert.deepEqual(added, ['Moss green honeycomb', '006-OG-A09']);

  assert.throws(() => toggleFavouriteSeat(initial, '6-EG'), /full A09 seat ID/i);
  assert.throws(() => toggleFavouriteSeat(initial, 'Standing desk'), /full A09 seat ID/i);

  const full = Array.from({ length: MAX_FAVOURITES }, (_, i) => `${String(i + 1).padStart(3, '0')}-EG-A09`);
  assert.throws(() => toggleFavouriteSeat(full, '999-OG-A09'), /40/);
  assert.deepEqual(toggleFavouriteSeat(full, '001-EG-A09').length, 39);
});

test('moveFavouriteSeat swaps within bounds without mutating input', () => {
  const seats = ['006-EG-A09', 'Moss green honeycomb', '008-EG-A09'];
  assert.deepEqual(moveFavouriteSeat(seats, '006-EG-A09', -1), seats);
  assert.deepEqual(moveFavouriteSeat(seats, '008-EG-A09', 1), seats);
  assert.deepEqual(moveFavouriteSeat(seats, '999-OG-A09', -1), seats);
  assert.deepEqual(moveFavouriteSeat(seats, '006-EG-A09', 1), ['Moss green honeycomb', '006-EG-A09', '008-EG-A09']);
  assert.deepEqual(moveFavouriteSeat(seats, '008-EG-A09', -1), ['006-EG-A09', '008-EG-A09', 'Moss green honeycomb']);
  assert.deepEqual(seats, ['006-EG-A09', 'Moss green honeycomb', '008-EG-A09']);
});

test('broad furniture and range rules remain visible after removing exact star, and excludedTypes match', () => {
  const baseProfile = {
    id: 'p1',
    seats: ['008-EG-A09', '007-EG-A09 to 009-EG-A09', 'Grey wooden table', 'Moss green honeycomb'],
    excludedTypes: ['moss green honeycomb'],
  };

  const starred = analyzeSeat(CATALOG[2], baseProfile);
  assert.equal(starred.isExactFavourite, true);
  assert.deepEqual(starred.broadMatches, ['007-EG-A09 to 009-EG-A09', 'Grey wooden table']);
  assert.equal(starred.isExcluded, false);

  const withoutStar = { ...baseProfile, seats: toggleFavouriteSeat(baseProfile.seats, '008-EG-A09') };
  const unstarred = analyzeSeat(CATALOG[2], withoutStar);
  assert.equal(unstarred.isExactFavourite, false);
  assert.deepEqual(unstarred.broadMatches, ['007-EG-A09 to 009-EG-A09', 'Grey wooden table']);

  const og006 = analyzeSeat(CATALOG[4], withoutStar);
  assert.deepEqual(og006.broadMatches, ['Grey wooden table']);

  const box193 = analyzeSeat(CATALOG[3], baseProfile);
  assert.equal(box193.isExcluded, true);
  assert.deepEqual(box193.broadMatches, ['Moss green honeycomb']);

  const noExclusions = analyzeSeat(CATALOG[3], { ...baseProfile, excludedTypes: [] });
  assert.equal(noExclusions.isExcluded, false);
});

test('collectUnmappedSeats accepts Map or plain object, preserves order, and deduplicates', () => {
  const mapCatalog = new Map(CATALOG.map((spot) => [spot.id, spot]));
  const objCatalog = Object.fromEntries(CATALOG.map((spot) => [spot.id, spot]));
  const profile = {
    id: 'p1',
    seats: ['006-EG-A09', '999-EG-A09', 'Standing desk', '998-OG-A09', '999-eg-a09', '007-EG-A09 to 009-EG-A09'],
  };
  const bookings = [
    { id: 'b1', profileId: 'p1', seat: '888-EG-A09', date: '2026-12-08', start: '09:00', end: '10:00' },
    { id: 'b2', profileId: 'p1', seat: '006-EG-A09', date: '2026-12-09', start: '09:00', end: '10:00' },
    { id: 'b3', profileId: 'p1', seat: '888-eg-a09', date: '2026-12-10', start: '09:00', end: '10:00' },
    { id: 'b4', profileId: 'other', seat: '777-OG-A09', date: '2026-12-10', start: '09:00', end: '10:00' },
  ];

  const expected = { favouriteIds: ['999-EG-A09', '998-OG-A09'], bookingEntries: ['888-EG-A09'] };
  assert.deepEqual(collectUnmappedSeats(profile, bookings, mapCatalog), expected);
  assert.deepEqual(collectUnmappedSeats(profile, bookings, objCatalog), expected);
});

test('filterCatalog filters by floor, mode, and substring query', () => {
  const profile = { id: 'p1', seats: ['006-EG-A09', '211-OG-A09', 'Grey wooden table'] };
  const bookings = [{ id: 'b1', profileId: 'p1', seat: '008-EG-A09', date: '2026-12-08', start: '09:00', end: '10:00' }];

  assert.deepEqual(filterCatalog(CATALOG, { floor: 'eg' }).map((s) => s.id), ['006-EG-A09', '007-EG-A09', '008-EG-A09', '193-EG-A09']);
  assert.deepEqual(filterCatalog(CATALOG, { floor: 'og', filter: 'favourites', profile }).map((s) => s.id), ['211-OG-A09']);
  assert.deepEqual(filterCatalog(CATALOG, { filter: 'favourites', profile }).map((s) => s.id), ['006-EG-A09', '211-OG-A09']);
  assert.deepEqual(filterCatalog(CATALOG, { filter: 'booked', profile, bookings }).map((s) => s.id), ['008-EG-A09']);
  assert.equal(filterCatalog(CATALOG, { filter: 'bookable' }).some((s) => s.id === '006-EG-A09'), false);
  assert.deepEqual(filterCatalog(CATALOG, { query: 'honeycomb' }).map((s) => s.id), ['193-EG-A09']);
  assert.deepEqual(filterCatalog(CATALOG, { query: 'A 09-01.OG' }).map((s) => s.id), ['006-OG-A09', '211-OG-A09']);
  assert.deepEqual(filterCatalog(CATALOG, { query: '006-eg' }).map((s) => s.id), ['006-EG-A09']);
});
