import assert from 'node:assert/strict';
import test from 'node:test';
import {
  HOUR_PX, timeToY, yToTime, yToMinutes, toMinutes, quarterOptions, normaliseDraft, quickDraft, positionEditor, dateLabels,
  nextWindowDraft,
} from '../extension-app/week-calendar.mjs';

test('timeToY uses 44px per hour from the grid start, exactly', () => {
  assert.equal(HOUR_PX, 44);
  assert.equal(timeToY('07:00', '07:00'), 0);
  assert.equal(timeToY('08:00', '07:00'), 44);
  assert.equal(timeToY('07:15', '07:00'), 11);
  assert.equal(timeToY('07:10', '07:00'), (10 * 44) / 60);
});

test('yToTime snaps to 15 minutes and clamps to the grid', () => {
  assert.equal(yToTime(0, '07:00'), '07:00');
  assert.equal(yToTime(16, '07:00'), '07:15');
  assert.equal(yToTime(17, '07:00'), '07:30');
  assert.equal(yToTime(-50, '07:00', '23:00'), '07:00');
  assert.equal(yToTime(99999, '07:00', '23:00'), '23:00');
  assert.equal(yToTime(timeToY('13:45', '07:00'), '07:00'), '13:45');
  assert.equal(yToMinutes(44, '07:00'), toMinutes('08:00'));
});

test('quarterOptions covers 06:00 to 23:45 and keeps a non-quarter current value', () => {
  const plain = quarterOptions();
  assert.equal(plain.length, 72);
  assert.equal(plain[0], '06:00');
  assert.equal(plain.at(-1), '23:45');
  const withOdd = quarterOptions(['09:10', '09:15', undefined]);
  assert.equal(withOdd.length, 73);
  assert.deepEqual(withOdd.slice(withOdd.indexOf('09:00'), withOdd.indexOf('09:00') + 3), ['09:00', '09:10', '09:15']);
});

const F = toMinutes('07:00');
const T = toMinutes('23:00');

test('normaliseDraft snaps outward and handles upward drags', () => {
  assert.deepEqual(normaliseDraft(toMinutes('09:05'), toMinutes('10:50'), F, T), { start: '09:00', end: '11:00' });
  assert.deepEqual(normaliseDraft(toMinutes('11:00') - 1, toMinutes('09:20'), F, T), { start: '09:15', end: '11:00' });
});

test('normaliseDraft enforces 15 minutes minimum and clamps to the grid', () => {
  assert.deepEqual(normaliseDraft(toMinutes('09:01'), toMinutes('09:03'), F, T), { start: '09:00', end: '09:15' });
  assert.deepEqual(normaliseDraft(toMinutes('06:00'), toMinutes('08:00'), F, T), { start: '07:00', end: '08:00' });
  assert.deepEqual(normaliseDraft(toMinutes('22:00'), toMinutes('25:00'), F, T), { start: '22:00', end: '23:00' });
  assert.deepEqual(normaliseDraft(toMinutes('23:00'), toMinutes('23:30'), F, T), { start: '22:45', end: '23:00' });
});

test('quickDraft makes a one-hour window from the clicked quarter and keeps it inside the grid', () => {
  assert.deepEqual(quickDraft(toMinutes('09:20'), F, T), { start: '09:15', end: '10:15' });
  assert.deepEqual(quickDraft(toMinutes('22:40'), F, T), { start: '22:00', end: '23:00' });
});

const size = { width: 288, height: 240 };
const bounds = { left: 0, top: 0, right: 1000, bottom: 700 };

test('positionEditor prefers the right side and clamps vertically', () => {
  const p = positionEditor({ anchor: { left: 100, right: 200, top: 650, bottom: 690 }, size, bounds });
  assert.deepEqual(p, { left: 208, top: 460, side: 'right' });
  assert.equal(positionEditor({ anchor: { left: 100, right: 200, top: 10, bottom: 50 }, size, bounds }).top, 10);
});

test('positionEditor switches to the left side when the right has no room', () => {
  const p = positionEditor({ anchor: { left: 800, right: 900, top: 100, bottom: 200 }, size, bounds });
  assert.equal(p.side, 'left');
  assert.equal(p.left, 800 - 8 - 288);
});

test('positionEditor goes below or above when neither side fits, never covering the anchor', () => {
  const narrow = { left: 0, top: 0, right: 360, bottom: 700 };
  const below = positionEditor({ anchor: { left: 20, right: 340, top: 100, bottom: 200 }, size, bounds: narrow });
  assert.equal(below.side, 'below');
  assert.equal(below.top, 208);
  assert.ok(below.left >= 0 && below.left + size.width <= narrow.right);
  const above = positionEditor({ anchor: { left: 20, right: 340, top: 400, bottom: 690 }, size, bounds: narrow });
  assert.equal(above.side, 'above');
  assert.equal(above.top, 400 - 8 - 240);
});

test('dateLabels formats weekday and date', () => {
  assert.deepEqual(dateLabels('2026-12-10'), { weekday: 'Thursday', long: 'Thursday 10 December', short: 'Thu 10 Dec' });
});

test('nextWindowDraft starts after the last window, at 09:00 on an empty day, and never in the past today', () => {
  const now = { date: '2026-12-09', time: '14:05' };
  assert.deepEqual(nextWindowDraft([], '2026-12-11', now), { start: '09:00', end: '11:00' });
  assert.deepEqual(nextWindowDraft([{ start: '15:00', end: '19:00' }, { start: '08:00', end: '10:30' }], '2026-12-11', now),
    { start: '19:00', end: '21:00' });
  assert.deepEqual(nextWindowDraft([], '2026-12-09', now), { start: '14:15', end: '16:15' });
  assert.deepEqual(nextWindowDraft([{ start: '20:00', end: '23:00' }], '2026-12-11', now), { start: '23:00', end: '23:45' });
});
