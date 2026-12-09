import assert from 'node:assert/strict';
import test from 'node:test';
import { importLegacy, initialState, readState, updateState } from '../extension-app/state.mjs';

function legacyFixture() {
  const base = initialState().profiles[0];
  const study = { ...base, id: 'study', name: 'Study', weekly: { mon: [['09:00', '11:00']] },
    overrides: { '2026-12-08': [], '2026-12-09': [['08:00', '09:00']] },
    seats: ['006-EG-A09', 'Standing desk', '007-OG-A09 to 009-OG-A09'], autoSubmit: true };
  const other = { ...base, id: 'other', name: 'Other' };
  delete other.excludedTypes;
  return {
    settings: { profiles: [study, other], activeProfileId: study.id, auto: true, mode: 'hsg', secret: 'ignore' },
    bookings: [
      { id: 'real-1', source: 'hsg', profileId: study.id, seat: ' 006-eg-a09 ', date: '2026-12-08',
        start: '09:00', end: '10:00', reference: 'mock-reference', preparedId: 'ignore' },
      { id: 'demo-1', source: 'demo', seat: 'D-01' },
    ],
    prepared: { id: 'ignore' }, events: [{ token: 'ignore' }], lastAuto: 'ignore', hsgSchedule: { id: 'ignore' },
  };
}

test('starts empty and validates storage versions rather than overwriting them', () => {
  const state = readState(undefined);
  assert.equal(state.profiles.length, 1);
  assert.deepEqual(Object.values(state.profiles[0].weekly), [[], [], [], [], [], [], []]);
  assert.deepEqual(state.bookings, []);
  assert.throws(() => readState({ ...state, version: 2 }), /Unsupported/);
  assert.throws(() => readState(null), /Unsupported/);
  assert.throws(() => readState({ ...state, bookings: [{}] }), /source/);
});

test('legacy import counts and preserves only allowlisted local fields', () => {
  const fixture = legacyFixture();
  const { state, counts } = importLegacy(fixture);
  assert.deepEqual(counts, { profiles: 2, bookings: 1, overrides: 2, windows: 2 });
  assert.equal(state.activeProfileId, 'study');
  assert.deepEqual(state.profiles[0].seats, fixture.settings.profiles[0].seats);
  assert.deepEqual(state.profiles[0].overrides['2026-12-08'], []);
  assert.deepEqual(state.bookings, [{ id: 'real-1', profileId: 'study', source: 'legacy-hsg', seat: '006-EG-A09',
    date: '2026-12-08', start: '09:00', end: '10:00' }]);
  assert.ok(!/ignore|autoSubmit|reference|mock-reference/.test(JSON.stringify(state)));
  assert.deepEqual(readState(state), state);
});

test('rejects ambiguous legacy records without partially importing them', () => {
  const existing = initialState();
  for (const [mutate, error] of [
    [f => f.settings.profiles.push(f.settings.profiles[0]), /IDs must be unique/],
    [f => { f.settings.activeProfileId = 'missing'; }, /active profile/],
    [f => { f.settings.profiles[0].weekly.mon = [['09:00', '11:00'], ['10:00', '12:00']]; }, /overlap/],
    [f => { f.settings.profiles[0].overrides['2026-02-30'] = []; }, /date overrides/],
    [f => { f.settings.profiles[0].seats.push('006-eg-a09'); }, /duplicate entries/i],
    [f => f.bookings.push({ ...f.bookings[0], reference: '', start: '10:00', end: '11:00' }), /IDs must be unique/],
    [f => f.bookings.push({ ...f.bookings[0], id: 'real-2', reference: '', start: '09:30', end: '11:00' }), /overlap/],
    [f => f.bookings.push({ ...f.bookings[0], id: 'real-2', start: '10:00', end: '11:00' }), /reference/],
    [f => { f.bookings[0].profileId = 'missing'; }, /unknown profile/],
    [f => { f.bookings[0].source = 'other'; }, /source/],
  ]) {
    const legacy = legacyFixture();
    mutate(legacy);
    assert.throws(() => updateState(existing, { type: 'import', legacy }), error);
    assert.deepEqual(existing, initialState());
  }
});

test('rejects repeat import and import after local edits', () => {
  const importMessage = { type: 'import', legacy: legacyFixture() };
  const initial = initialState();
  const imported = updateState(initial, importMessage);
  assert.throws(() => updateState(imported, importMessage), /already imported/);
  const profile = initial.profiles[0];
  const changed = updateState(initial, { type: 'save-profile', baseProfile: profile, profile: { ...profile, name: 'Changed' } });
  assert.throws(() => updateState(changed, importMessage), /before you add or change/);
  assert.throws(() => updateState(changed, { type: 'save-profile', baseProfile: profile, profile }), /profile changed/);
});

test('records only normalized full seat IDs in the selected profile and rejects overlaps', () => {
  const state = initialState();
  const booking = { seat: '001-eg-a09', date: '2026-12-08', start: '09:00', end: '10:00', source: 'hsg', profileId: 'fake' };
  const message = { type: 'record-booking', booking, profileId: 'default' };
  const booked = updateState(state, message, () => 'first');
  assert.deepEqual(booked.bookings[0], { id: 'first', profileId: 'default', source: 'manual', seat: '001-EG-A09',
    date: '2026-12-08', start: '09:00', end: '10:00' });
  assert.throws(() => updateState(booked, message, () => 'second'), /overlap/);
  assert.throws(() => updateState(state, { ...message, booking: { ...booking, seat: '001' } }), /full A09 seat ID/);
  const twoProfiles = updateState(booked, { type: 'create-profile', name: 'Other' }, () => 'other');
  assert.throws(() => updateState(twoProfiles, message), /active profile changed/);
  const separate = updateState(twoProfiles, { ...message, profileId: 'other' }, () => 'second');
  assert.equal(separate.bookings[0].profileId, 'other');
});
