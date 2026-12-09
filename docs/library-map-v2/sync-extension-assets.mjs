#!/usr/bin/env node
/** Copy the v2 map into the extension: node docs/library-map-v2/sync-extension-assets.mjs
 * Builds in-process (no stale .svg reads) and writes six files to extension-app/assets/.
 * The names start with a09-map- so the v1 sync (docs/library-map/sync-extension-assets.mjs) can never overwrite them. */
import fs from 'node:fs';
import path from 'node:path';
import { DIR, FLOORS, isMain } from './lib.mjs';
import { buildFlat } from './build-flat.mjs';
import { buildStackLayers } from './build-stack.mjs';

const DEFAULT_OUTPUT_DIR = path.resolve(DIR, '..', '..', 'extension-app', 'assets');
const SEAT_ID_RE = /^\d{1,5}-[A-Z0-9]{1,8}-A09$/;
const META = {
  eg: { code: 'EG', label: 'Ground floor', selector: 'A 09-00.EG', count: 206 },
  og: { code: 'OG', label: 'Upper floor', selector: 'A 09-01.OG', count: 298 },
};

/** Catalog spot from a v2 place. Field whitelist: never spread the place (it carries external_id). */
function spotOf(floor, p) {
  if (!SEAT_ID_RE.test(p.spot_id)) throw new Error(`Invalid seat ID "${p.spot_id}" on ${floor}.`);
  if (p.floor_label !== META[floor].selector) throw new Error(`Floor label mismatch for ${p.spot_id}.`);
  return {
    id: p.spot_id,
    floor,
    floorLabel: p.floor_label,
    x: p.x,
    y: p.y,
    shape: p.shape,
    bookable: p.bookable === true,
    furniture: p.furniture,
    points: p.points.map(([x, y]) => [x, y]), // raw floor coordinates, as in a09-geometry.json (OG not registered to EG)
  };
}

export function syncExtensionAssets({ outputDir = DEFAULT_OUTPUT_DIR } = {}) {
  const layers = buildStackLayers();
  const spots = [];
  for (const floor of ['eg', 'og']) {
    const own = FLOORS[floor].places.map((p) => spotOf(floor, p));
    if (own.length !== META[floor].count) throw new Error(`Expected ${META[floor].count} ${floor} spots, found ${own.length}.`);
    spots.push(...own);
  }
  if (new Set(spots.map((s) => s.id)).size !== spots.length) throw new Error('Duplicate seat ID.');

  const catalog = {
    version: 1,
    floors: Object.fromEntries(Object.entries(META).map(([k, m]) => [k, { code: m.code, label: m.label, selector: m.selector }])),
    stack: { viewBox: layers.viewBox, planToStack: layers.planToStack },
    spots,
  };
  const files = {
    'a09-map-eg.svg': buildFlat('eg'),
    'a09-map-og.svg': buildFlat('og'),
    'a09-map-stack-eg.svg': layers.layers.eg,
    'a09-map-stack-og.svg': layers.layers.og,
    'a09-map-roof.svg': layers.layers.roof,
    // one spot per line: diffable, and half the size of fully indented JSON
    'a09-map-catalog.json': `${JSON.stringify({ ...catalog, spots: [] }).slice(0, -2)}\n${spots.map((s) => JSON.stringify(s)).join(',\n')}\n]}\n`,
  };
  fs.mkdirSync(outputDir, { recursive: true });
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(outputDir, name), text, 'utf8');
  return { outputDir, files: Object.keys(files), counts: { total: spots.length, eg: META.eg.count, og: META.og.count }, catalog };
}

if (isMain(import.meta.url)) {
  const r = syncExtensionAssets();
  console.log(`Synced map v2 to ${r.outputDir}: ${r.files.join(', ')} (${r.counts.total} spots).`);
}
