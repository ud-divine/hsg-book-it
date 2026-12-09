import assert from 'node:assert/strict';
import { test } from 'node:test';
import { allowsSeat } from '../seat-rules.mjs';
import { demoCandidates } from '../planner.mjs';

const date = '2026-12-08';
const profile = { seats: [], excludedTypes: [], fallback: false, minMinutes: 60, weekly: { tue: [['08:00','15:00']] }, overrides: {} };
const matches = (changes, journal = []) => demoCandidates({ ...profile, ...changes }, { date, time: '06:00' }, journal, date);

test('an empty preference list is not permission to choose any live or demo seat', () => {
  assert.equal(allowsSeat(profile, '101-A-A09', 'Desk'), false);
  assert.deepEqual(matches({}), []);
  assert.equal(allowsSeat({ ...profile, fallback: true }, '101-A-A09', 'Desk'), true);
});

test('demo favors longer uninterrupted time and subtracts confirmed intervals', () => {
  const [best] = matches({ seats:['D-01'], fallback:true });
  assert.deepEqual([best.start, best.end, best.seat], ['09:00','15:00','D-02']);
  const [gap] = matches({ seats:['D-02'] }, [{ date, start:'09:00', end:'11:00' }]);
  assert.deepEqual([gap.start, gap.end], ['11:00','15:00']);
});
