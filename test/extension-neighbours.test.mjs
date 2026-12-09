import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { polygonGap, buildNeighbours } from '../extension-app/seat-utils.mjs';

const sq = (x, y, s = 10) => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];
const spot = (id, floor, x, y, shape = 'table') => ({ id, floor, bookable: true, shape, points: sq(x, y) });

test('polygonGap: touching, overlapping, separated, rotated', () => {
  assert.equal(polygonGap(sq(0, 0), sq(10, 0)), 0);
  assert.equal(polygonGap(sq(0, 0), sq(5, 5)), 0);
  assert.equal(polygonGap(sq(0, 0), sq(15, 0)), 5);
  assert.equal(polygonGap(sq(0, 0, 10), sq(2, 2, 2)), 0); // containment
  const diamond = [[25, 5], [30, 0], [35, 5], [30, 10]]; // left tip at x=25
  assert.equal(polygonGap(sq(0, 0), diamond), 15);
  assert.ok(Math.abs(polygonGap(sq(0, 0), [[20, 10], [25, 5], [30, 10], [25, 15]]) - Math.hypot(10, 0)) < 1e-9);
});

test('synthetic layout: two tables and a box', () => {
  const spots = [
    spot('001-EG-A09', 'eg', 0, 0), spot('002-EG-A09', 'eg', 12, 0), spot('003-EG-A09', 'eg', 24, 0), // table 1 (gap 2)
    spot('010-EG-A09', 'eg', 50, 0), spot('011-EG-A09', 'eg', 62, 0), // table 2 (gap 16 from table 1)
    spot('020-EG-A09', 'eg', 0, 200, 'box'), spot('021-EG-A09', 'eg', 0, 214, 'box'), // adjacent boxes
    { id: '099-EG-A09', floor: 'eg', bookable: false, shape: 'nonbookable', points: sq(0, 30) },
  ];
  const n = buildNeighbours(spots);
  assert.equal(n.clusterOf.get('001-EG-A09'), n.clusterOf.get('003-EG-A09'));
  assert.notEqual(n.clusterOf.get('001-EG-A09'), n.clusterOf.get('010-EG-A09'));
  assert.deepEqual(n.neighbours('002-EG-A09').sameTable, ['001-EG-A09', '003-EG-A09']);
  assert.deepEqual(n.neighbours('003-EG-A09').adjacent, ['010-EG-A09', '011-EG-A09']);
  assert.deepEqual(n.neighbours('020-EG-A09'), { sameTable: [], adjacent: ['021-EG-A09'] });
  assert.equal(n.neighbours('099-EG-A09'), null);
  assert.equal(n.neighbours('nope'), null);
  assert.equal(n.clusterOf.has('099-EG-A09'), false);
});

test('cross-floor isolation', () => {
  const n = buildNeighbours([spot('001-EG-A09', 'eg', 0, 0), spot('201-OG-A09', 'og', 0, 0), spot('202-OG-A09', 'og', 12, 0)]);
  assert.deepEqual(n.neighbours('001-EG-A09'), { sameTable: [], adjacent: [] });
  assert.deepEqual(n.neighbours('201-OG-A09'), { sameTable: ['202-OG-A09'], adjacent: [] });
});

test('OG distances are scaled by 1.064', () => {
  const pair = (floor) => buildNeighbours([spot(`1-${floor.toUpperCase()}-A09`, floor, 0, 0), spot(`2-${floor.toUpperCase()}-A09`, floor, 20, 0)])
    .neighbours(`1-${floor.toUpperCase()}-A09`);
  assert.equal(pair('eg').adjacent.length, 1); // gap 10 on EG
  const wide = (floor) => buildNeighbours([spot(`1-${floor.toUpperCase()}-A09`, floor, 0, 0), spot(`2-${floor.toUpperCase()}-A09`, floor, 29.5, 0)])
    .neighbours(`1-${floor.toUpperCase()}-A09`);
  assert.equal(wide('eg').adjacent.length, 1); // 19.5 <= 20
  assert.equal(wide('og').adjacent.length, 0); // 19.5 * 1.064 = 20.7 > 20
});

test('real geometry: clusters, floors, spot checks', () => {
  const geo = JSON.parse(readFileSync(new URL('../docs/library-map/a09-geometry.json', import.meta.url), 'utf8'));
  const spots = ['eg', 'og'].flatMap((floor) => geo[floor].places.map((p) => ({ id: p.spot_id, floor, bookable: p.bookable, shape: p.shape, points: p.points })));
  const n = buildNeighbours(spots);
  const count = (floor) => new Set([...n.clusterOf].filter(([id]) => id.includes(`-${floor.toUpperCase()}-`)).map(([, c]) => c)).size;
  const eg = count('eg'), og = count('og');
  console.log(`clusters eg=${eg} og=${og}`);
  assert.equal(eg, 62, 'eg: 32 table clusters + 30 boxes');
  assert.ok(og >= 40 && og <= 50, `og clusters ${og}`);
  for (const s of spots.filter((x) => x.bookable)) {
    const r = n.neighbours(s.id);
    assert.ok(r, s.id);
    for (const id of [...r.sameTable, ...r.adjacent]) assert.equal(n.clusterOf.get(id).slice(0, 2), s.floor);
    assert.ok(r.adjacent.length <= 12);
    assert.ok(!r.sameTable.includes(s.id) && !r.adjacent.includes(s.id));
    assert.ok(!r.adjacent.some((id) => r.sameTable.includes(id)));
  }
  assert.equal(n.neighbours('001-EG-A09'), null); // non-bookable
  // 007/008/009 sit in one column (x~150, y 350-393, ~21 apart): one table, nothing else within 20 units.
  assert.deepEqual(n.neighbours('008-EG-A09'), { sameTable: ['007-EG-A09', '009-EG-A09'], adjacent: [] });
  // 090 (503.6,236.4) is on a 10-desk table; 133 (501.2,294.4) sits on the table ~58 below, across a narrow aisle.
  assert.equal(n.clusterOf.get('088-EG-A09'), n.clusterOf.get('090-EG-A09'));
  assert.ok(n.neighbours('090-EG-A09').adjacent.includes('133-EG-A09'));
  // 171 is a study pod (box): own cluster, never same-table.
  assert.deepEqual(n.neighbours('171-EG-A09').sameTable, []);
});
