import assert from 'node:assert/strict';
import test from 'node:test';
import {
  DAYS, upcomingWindows, addDays, weekdayOf, weekStart, weekDates, windowsOn, isDateSpecific,
  upcomingDays, saveWindow, deleteWindow, resetDate,
} from '../extension-app/schedule.mjs';
import { InputError } from '../extension-app/state.mjs';

test('lists exact upcoming Zurich windows, with skipped and replacement dates', () => {
  const weekly = Object.fromEntries(DAYS.map(day => [day, []]));
  weekly.tue = [['09:00', '11:00'], ['13:00', '14:00']];
  const profile = { weekly, overrides: { '2026-12-15': [], '2026-12-22': [['10:00', '11:00']] } };
  assert.deepEqual(upcomingWindows(profile, { date: '2026-12-08', time: '13:00' }).slice(0, 3), [
    { date: '2026-12-08', start: '13:00', end: '14:00' },
    { date: '2026-12-22', start: '10:00', end: '11:00' },
    { date: '2026-12-29', start: '09:00', end: '11:00' },
  ]);
});

test('finds a distant one-off window even if no weekly hours are set', () => {
  const weekly = Object.fromEntries(DAYS.map(day => [day, []]));
  const overrides = { '2030-01-01': [['08:00', '09:00']] };
  assert.deepEqual(upcomingWindows({ weekly, overrides }, { date: '2026-12-08', time: '10:00' }), [
    { date: '2030-01-01', start: '08:00', end: '09:00' },
  ]);
});

const mk = (weekly = {}, overrides = {}) => ({
  weekly: Object.fromEntries(DAYS.map(d => [d, weekly[d] ?? []])), overrides,
});
const bad = (fn, msg) => assert.throws(fn, e => e instanceof InputError && (!msg || e.message === msg));
// 2026-12-08 is a Tuesday.

test('date helpers cross year boundaries and handle Sunday', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(addDays('2027-01-01', -1), '2026-12-31');
  assert.equal(weekdayOf('2026-12-08'), 'tue');
  assert.equal(weekStart('2026-12-13'), '2026-12-07'); // Sunday -> previous Monday
  assert.equal(weekStart('2026-12-07'), '2026-12-07');
  assert.deepEqual(weekDates('2026-12-31'), ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03']);
});

test('windowsOn and upcomingDays use override, keep non-quarter windows, flag past', () => {
  const p = mk({ tue: [['09:10', '11:00'], ['08:00', '08:30']] }, { '2026-12-09': [['10:00', '11:00']] });
  assert.deepEqual(windowsOn(p, '2026-12-08'), [
    { start: '08:00', end: '08:30', repeat: 'weekly' }, { start: '09:10', end: '11:00', repeat: 'weekly' }]);
  assert.deepEqual(windowsOn(p, '2026-12-09'), [{ start: '10:00', end: '11:00', repeat: 'date' }]);
  assert.equal(isDateSpecific(p, '2026-12-09'), true);
  const days = upcomingDays(p, { date: '2026-12-08', time: '09:10' });
  assert.equal(days.length, 6);
  assert.deepEqual(days[0].windows.map(w => w.past), [true, true]);
  assert.equal(upcomingDays(p, { date: '2026-12-08', time: '09:09' })[0].windows[1].past, false);
  assert.equal(days[1].dateSpecific, true);
  assert.equal(days[1].windows[0].past, false);
  assert.equal(upcomingDays(p, { date: '2026-12-08', time: '00:00' }, 2).length, 2);
});

test('saveWindow adds, edits weekly, and does not mutate input', () => {
  const p = mk({ tue: [['09:00', '10:00']] });
  const snap = structuredClone(p);
  const added = saveWindow(p, { date: '2026-12-08', start: '13:00', end: '14:00', repeat: 'weekly' });
  assert.deepEqual(added.weekly.tue, [['09:00', '10:00'], ['13:00', '14:00']]);
  const edited = saveWindow(p, { date: '2026-12-08', start: '08:45', end: '10:00', repeat: 'weekly', original: { start: '09:00', end: '10:00' } });
  assert.deepEqual(edited.weekly.tue, [['08:45', '10:00']]);
  assert.deepEqual(p, snap);
});

test('saveWindow date scope copies the weekday first and keeps the weekly block', () => {
  const p = mk({ tue: [['09:00', '10:00'], ['13:00', '14:00']] });
  const out = saveWindow(p, { date: '2026-12-08', start: '09:30', end: '10:30', repeat: 'date', original: { start: '09:00', end: '10:00' } });
  assert.deepEqual(out.overrides['2026-12-08'], [['09:30', '10:30'], ['13:00', '14:00']]);
  assert.deepEqual(out.weekly.tue, p.weekly.tue);
});

test('weekly save on a date-specific day updates weekday and override; moving back to weekly', () => {
  const p = mk({ tue: [['09:00', '10:00']] }, { '2026-12-08': [['11:00', '12:00']] });
  const out = saveWindow(p, { date: '2026-12-08', start: '11:00', end: '12:30', repeat: 'weekly', original: { start: '11:00', end: '12:00' } });
  assert.deepEqual(out.weekly.tue, [['09:00', '10:00'], ['11:00', '12:30']]);
  assert.deepEqual(out.overrides['2026-12-08'], [['11:00', '12:30']]);
});

test('saveWindow rejections', () => {
  const p = mk({ tue: [['09:00', '10:00'], ['11:00', '12:00'], ['13:00', '14:00']] });
  const base = { date: '2026-12-08', repeat: 'weekly' };
  bad(() => saveWindow(p, { ...base, start: '15:10', end: '16:00' }), 'Use 15-minute steps.');
  bad(() => saveWindow(p, { ...base, start: '15:00', end: '24:00' }), 'Use 15-minute steps.');
  bad(() => saveWindow(p, { ...base, start: '16:00', end: '15:00' }), 'A study window must end after it starts.');
  bad(() => saveWindow(p, { ...base, start: '15:00', end: '16:00' }), 'Use up to three study windows per day.');
  bad(() => saveWindow(p, { ...base, start: '09:30', end: '10:30', original: { start: '11:00', end: '12:00' } }), 'This window overlaps another one on that day.');
  saveWindow(p, { ...base, start: '10:00', end: '11:00', original: { start: '13:00', end: '14:00' } }); // touching is fine
  // On a date-only day the weekly windows are hidden, so the error names them.
  const hidden = mk({ tue: [['09:00', '10:00']] }, { '2026-12-08': [['14:00', '15:00']] });
  bad(() => saveWindow(hidden, { ...base, start: '09:30', end: '10:30' }), 'This window overlaps another one in your weekly hours.');
});

test('deleteWindow scopes', () => {
  const p = mk({ tue: [['09:00', '10:00']] });
  const only = deleteWindow(p, { date: '2026-12-08', start: '09:00', end: '10:00', scope: 'date' });
  assert.deepEqual(only.overrides['2026-12-08'], []);
  assert.deepEqual(only.weekly.tue, [['09:00', '10:00']]);
  const wk = deleteWindow(p, { date: '2026-12-08', start: '09:00', end: '10:00', scope: 'weekly' });
  assert.deepEqual(wk.weekly.tue, []);
  const q = mk({ tue: [['09:00', '10:00']] }, { '2026-12-08': [['09:00', '10:00'], ['11:00', '12:00']] });
  const both = deleteWindow(q, { date: '2026-12-08', start: '09:00', end: '10:00', scope: 'weekly' });
  assert.deepEqual(both.weekly.tue, []);
  assert.deepEqual(both.overrides['2026-12-08'], [['11:00', '12:00']]);
  const odd = mk({ tue: [['09:10', '10:00']] });
  assert.deepEqual(deleteWindow(odd, { date: '2026-12-08', start: '09:10', end: '10:00', scope: 'weekly' }).weekly.tue, []);
  bad(() => deleteWindow(p, { date: '2026-12-08', start: '01:00', end: '02:00', scope: 'weekly' }));
  bad(() => deleteWindow(p, { date: '2026-12-08', start: '09:00', end: '10:00', scope: 'x' }));
});

test('resetDate removes only that override; results pass state validation', async () => {
  const p = mk({ tue: [['09:00', '10:00']] }, { '2026-12-08': [], '2026-12-15': [['10:00', '11:00']] });
  const out = resetDate(p, '2026-12-08');
  assert.deepEqual(Object.keys(out.overrides), ['2026-12-15']);
  assert.ok(Object.hasOwn(p.overrides, '2026-12-08'));
  const { readState, initialState } = await import('../extension-app/state.mjs');
  const st = initialState();
  const saved = saveWindow({ ...st.profiles[0], ...out }, { date: '2026-12-09', start: '08:00', end: '09:00', repeat: 'date' });
  assert.equal(readState({ ...st, profiles: [{ ...st.profiles[0], ...saved }] }).profiles[0].overrides['2026-12-09'].length, 1);
});

test('circular import works with state.mjs loaded first', async () => {
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['--input-type=module', '-e',
    "import './extension-app/state.mjs'; import { saveWindow } from './extension-app/schedule.mjs'; console.log(typeof saveWindow);"],
    { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(out.trim(), 'function');
});
