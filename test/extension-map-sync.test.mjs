import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after } from 'node:test';
import { syncExtensionAssets } from '../docs/library-map/sync-extension-assets.mjs';

// The extension uses map v2 since 9 Dec 2026 (test/extension-map-v2.test.mjs), so the v1 assets are no longer
// kept in extension-app/assets/. These tests check the v1 sync output in a temporary folder instead.
const assetsDir = mkdtempSync(join(tmpdir(), 'a09-ext-sync-v1-'));
syncExtensionAssets({ outputDir: assetsDir });
after(() => rmSync(assetsDir, { recursive: true, force: true }));
const readAsset = (name) => readFileSync(join(assetsDir, name), 'utf8');

test('syncExtensionAssets deterministically generates all 504 spots', () => {
  const tempDir = mkdtempSync(join(tmpdir(), 'a09-ext-sync-'));
  try {
    const result = syncExtensionAssets({ outputDir: tempDir });
    assert.deepEqual(result.counts, { total: 504, eg: 206, og: 298 });

    for (const file of ['a09-ground-floor.svg', 'a09-upper-floor.svg', 'a09-catalog.json']) {
      assert.equal(readFileSync(join(tempDir, file), 'utf8'), readAsset(file), `${file} is the same on a second sync`);
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

test('a09-catalog.json preserves leading zeros, exact counts, and omits external_id/PII', () => {
  const rawCatalog = readAsset('a09-catalog.json');
  assert.doesNotMatch(rawCatalog, /external_id|assistant\.json|token|secret/i);

  const catalog = JSON.parse(rawCatalog);
  assert.equal(catalog.version, 1);
  assert.deepEqual(catalog.floors, {
    eg: { code: 'EG', label: 'Ground floor', selector: 'A 09-00.EG' },
    og: { code: 'OG', label: 'Upper floor', selector: 'A 09-01.OG' },
  });
  assert.equal(catalog.spots.length, 504);

  const egSpots = catalog.spots.filter((spot) => spot.floor === 'eg');
  const ogSpots = catalog.spots.filter((spot) => spot.floor === 'og');
  assert.equal(egSpots.length, 206);
  assert.equal(ogSpots.length, 298);
  assert.equal(new Set(catalog.spots.map((spot) => spot.id)).size, 504);

  const seat006 = catalog.spots.find((spot) => spot.id === '006-EG-A09');
  assert.ok(seat006, 'leading-zero seat ID 006-EG-A09 is preserved');
  assert.equal(seat006.floor, 'eg');
  assert.equal(seat006.floorLabel, 'A 09-00.EG');
  assert.equal(typeof seat006.x, 'number');
  assert.equal(typeof seat006.y, 'number');
  assert.equal(typeof seat006.bookable, 'boolean');
  assert.equal('external_id' in seat006, false);
});

test('sanitized SVGs include interactive marker/focus layers and keep structural floor paths intact', () => {
  const egSvg = readAsset('a09-ground-floor.svg');
  const ogSvg = readAsset('a09-upper-floor.svg');

  for (const [floor, svg, expectedSpots] of [
    ['eg', egSvg, 206],
    ['og', ogSvg, 298],
  ]) {
    assert.match(svg, /<svg class="floor-svg" /);
    assert.match(svg, /role="group"/);
    assert.match(svg, new RegExp(`aria-labelledby="${floor}-map-title ${floor}-map-desc"`));
    assert.doesNotMatch(svg, /id="[^"]*svg-backdrop"|layer-header|layer-legend|<title>/);
    assert.match(svg, /<g class="map-markers" aria-hidden="true"><\/g><g class="focus-contour" aria-hidden="true"><path\/><path\/><\/g><\/svg>\s*$/);
    assert.match(svg, new RegExp(`<title id="${floor}-map-title">`));
    assert.match(svg, new RegExp(`<desc id="${floor}-map-desc">`));
    assert.equal([...svg.matchAll(/data-spot-id="/g)].length, expectedSpots);
  }

  assert.match(egSvg, /class="slab-top"/);
  assert.match(ogSvg, /class="atrium-interior"/);
});
