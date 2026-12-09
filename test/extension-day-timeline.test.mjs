import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeSlices, timeToPx, showLabel, contrast } from '../extension-app/day-timeline.mjs';

const s = (start, end, state) => ({ start, end, state });

test('mergeSlices merges consecutive same-state slices', () => {
  assert.deepEqual(mergeSlices([s('08:00', '09:00', 'returned'), s('09:00', '10:00', 'returned'), s('10:00', '11:00', 'mine')]),
    [s('08:00', '10:00', 'returned'), s('10:00', '11:00', 'mine')]);
});
test('mergeSlices keeps gaps and sorts unsorted input', () => {
  assert.deepEqual(mergeSlices([s('12:00', '13:00', 'past'), s('08:00', '09:00', 'past'), s('09:00', '10:00', 'past')]),
    [s('08:00', '10:00', 'past'), s('12:00', '13:00', 'past')]);
  assert.deepEqual(mergeSlices(undefined), []);
});
test('timeToPx: 22px per hour, clamped', () => {
  assert.equal(timeToPx('08:00'), 0);
  assert.equal(timeToPx('10:00'), 44);
  assert.equal(timeToPx('09:30'), 33);
  assert.equal(timeToPx('22:00'), 308);
  assert.equal(timeToPx('23:00'), 308);
  assert.equal(timeToPx('06:00'), 0);
});
test('label shows from 20px (about one hour)', () => {
  assert.equal(showLabel(19), false);
  assert.equal(showLabel(20), true);
  assert.equal(showLabel(timeToPx('09:00') - timeToPx('08:00')), true);
  assert.equal(showLabel(timeToPx('08:45') - timeToPx('08:00')), false);
});
test('dark label beats white on both free colours', () => {
  for (const free of ['#3A86C8', '#2DC26B']) {
    assert.ok(contrast('#1d1d1f', free) > contrast('#ffffff', free), free);
    assert.ok(contrast('#1d1d1f', free) >= 4.3, free);
  }
  assert.ok(contrast('#ffffff', '#3A86C8') < 4.5);
});
