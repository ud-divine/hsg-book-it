import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { syncExtensionAssets } from '../docs/library-map-v2/sync-extension-assets.mjs';
import { T } from '../docs/library-map-v2/lib.mjs';
import { seatOverlayState } from '../extension-app/map.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const read = (rel) => readFileSync(join(root, rel), 'utf8');
const ASSETS = ['a09-map-eg.svg', 'a09-map-og.svg', 'a09-map-stack-eg.svg', 'a09-map-stack-og.svg', 'a09-map-roof.svg', 'a09-map-catalog.json'];
const catalog = JSON.parse(read('extension-app/assets/a09-map-catalog.json'));
const ids = (svg) => [...svg.matchAll(/data-spot-id="([^"]+)"/g)].map((m) => m[1]).sort();

test('map v2 sync is deterministic and matches extension-app/assets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'a09-map-v2-'));
  try {
    const result = syncExtensionAssets({ outputDir: dir });
    assert.deepEqual(result.counts, { total: 504, eg: 206, og: 298 });
    assert.deepEqual(result.files, ASSETS);
    for (const name of ASSETS) {
      assert.equal(readFileSync(join(dir, name), 'utf8'), read(`extension-app/assets/${name}`), `${name} is stale: run node docs/library-map-v2/sync-extension-assets.mjs`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('map v2 catalog keeps v1 fields, exact ids and raw polygon points, and no external_id', () => {
  for (const name of ASSETS) assert.doesNotMatch(read(`extension-app/assets/${name}`), /external_id|assistant\.json|token|secret/i, name);
  assert.equal(catalog.version, 1);
  assert.deepEqual(catalog.floors, {
    eg: { code: 'EG', label: 'Ground floor', selector: 'A 09-00.EG' },
    og: { code: 'OG', label: 'Upper floor', selector: 'A 09-01.OG' },
  });
  assert.equal(catalog.stack.viewBox.length, 4);
  for (const f of ['eg', 'og']) assert.equal(catalog.stack.planToStack[f].length, 6);

  assert.equal(catalog.spots.length, 504);
  assert.equal(new Set(catalog.spots.map((s) => s.id)).size, 504);
  const keys = ['id', 'floor', 'floorLabel', 'x', 'y', 'shape', 'bookable', 'furniture', 'points'];
  for (const s of catalog.spots) assert.deepEqual(Object.keys(s), keys, s.id);
  assert.ok(catalog.spots.some((s) => s.id === '006-EG-A09'));

  // the nearby-desks helper reads these: same [[x, y], ...] as a09-geometry.json, OG not scaled to EG
  const geometry = JSON.parse(read('docs/library-map/a09-geometry.json'));
  for (const f of ['eg', 'og']) {
    const mine = catalog.spots.filter((s) => s.floor === f);
    assert.equal(mine.length, geometry[f].places.length);
    for (const p of geometry[f].places) {
      const s = mine.find((x) => x.id === p.spot_id);
      assert.ok(s, p.spot_id);
      assert.deepEqual(s.points, p.points, p.spot_id);
      assert.equal(s.bookable, p.bookable);
    }
  }
});

test('map v2 plans and 3D layers hold every seat of their floor once', () => {
  for (const [f, n] of [['eg', 206], ['og', 298]]) {
    const own = catalog.spots.filter((s) => s.floor === f).map((s) => s.id).sort();
    assert.equal(own.length, n);
    assert.deepEqual(ids(read(`extension-app/assets/a09-map-${f}.svg`)), own);
    assert.deepEqual(ids(read(`extension-app/assets/a09-map-stack-${f}.svg`)), own);
    assert.match(read(`extension-app/assets/a09-map-stack-${f}.svg`), new RegExp(`class="floor-hit" data-floor="${f}"`));
  }
  assert.deepEqual(ids(read('extension-app/assets/a09-map-roof.svg')), []);
});

test('map.css colours and both stage ratios match the v2 build', () => {
  const css = read('extension-app/map.css');
  const names = { booked: 'booked', best: 'best', available: 'available', favourite: 'favourite', plain: 'plain', nonbookable: 'nonbookable', hatch: 'hatch', selected: 'selected' };
  for (const [key, name] of Object.entries(names)) assert.match(css, new RegExp(`--seat-${name}: ${T.seat[key]};`, 'i'), name);
  const [, , w, h] = catalog.stack.viewBox;
  assert.match(css, new RegExp(`aspect-ratio: ${w} / ${h};`));
  assert.match(read('extension-app/styles.css'), new RegExp(`100cqh \\* ${w} / ${h}\\)`));
  assert.doesNotMatch(read('extension-app/styles.css') + read('extension-app/index.html'), /--map-/);
});

test('seatOverlayState gives one status by priority and fades the right desks', () => {
  const fav = { isExactFavourite: true };
  const booked = { bookingsForSeat: [{ id: 'b1' }] };
  const free = (status) => ({ checked: true, returned: true, status });
  const notReturned = { checked: true, returned: false, status: 'unknown' };
  const cases = [
    [null, null, 'all', 'none', false],
    [fav, null, 'all', 'favourite', false],
    [{ ...fav, ...booked }, free('eligible'), 'all', 'booked', false],
    [{ ...booked, isExcluded: true }, notReturned, 'matches', 'booked', false],
    [fav, free('eligible'), 'all', 'best', false],
    [null, free('eligible'), 'matches', 'available', false],
    [null, free('outside-preferences'), 'all', 'available', false],
    [null, free('outside-preferences'), 'matches', 'available', true],
    [fav, free('excluded'), 'all', 'best', true],
    [null, notReturned, 'all', 'none', true],
    [fav, notReturned, 'all', 'favourite', true],
    [{ isExcluded: true }, null, 'all', 'none', true],
    [null, { checked: false, returned: false, status: 'none' }, 'matches', 'none', false],
  ];
  for (const [analysis, avail, filter, status, dim] of cases) {
    assert.deepEqual(seatOverlayState(analysis, avail, filter), { status, dim }, JSON.stringify({ analysis, avail, filter }));
  }
});
