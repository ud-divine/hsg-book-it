import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inBookingHorizon, releaseReached, zurichClock, zurichRelease } from '../live-planner.mjs';

test('a Zurich time in the spring gap opens at the first real minute', () => {
  const due = zurichRelease('2030-03-31', '02:30');
  assert.equal(new Date(due).toISOString(), '2030-03-31T01:00:00.000Z');
  assert.equal(releaseReached(zurichClock(due - 1), '02:30'), false);
  assert.equal(releaseReached(zurichClock(due), '02:30'), true);
});

test('a repeated Zurich time in autumn waits for its second occurrence', () => {
  const due = zurichRelease('2030-10-27', '02:30');
  assert.equal(new Date(due).toISOString(), '2030-10-27T01:30:00.000Z');
  assert.equal(inBookingHorizon('2030-11-02', zurichClock(due - 3_600_000), '02:30'), false);
  assert.equal(inBookingHorizon('2030-11-02', zurichClock(due - 1), '02:30'), false);
  assert.equal(inBookingHorizon('2030-11-02', zurichClock(due), '02:30'), true);
  assert.equal(inBookingHorizon('2030-11-02', zurichClock(due), null), false);
});
