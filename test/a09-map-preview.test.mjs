import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../docs/library-map/', import.meta.url));
const read = (name) => readFileSync(join(source, name), 'utf8');
const deskIds = (text) => [...text.matchAll(/data-spot-id="([^"]+)"/g)].map((match) => match[1]);

test('the preview and both generated floors reproduce the exact source inventory', () => {
  const dir = mkdtempSync(join(tmpdir(), 'a09-map-'));
  try {
    for (const file of ['build-maps.mjs', 'build-preview.mjs', 'a09-geometry.json']) {
      copyFileSync(join(source, file), join(dir, file));
    }
    for (const builder of ['build-maps.mjs', 'build-preview.mjs']) {
      execFileSync(process.execPath, [join(dir, builder)]);
    }
    for (const file of ['A09-ground-floor.svg', 'A09-upper-floor.svg', 'A09-ground-floor.csv', 'A09-upper-floor.csv', 'map-preview.html']) {
      assert.equal(readFileSync(join(dir, file), 'utf8'), read(file), file);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const geometry = JSON.parse(read('a09-geometry.json'));
  const expected = ['eg', 'og'].flatMap((key) => geometry[key].places.map((place) => place.spot_id)).sort();
  const actual = deskIds(read('map-preview.html')).sort();
  assert.deepEqual(actual, expected);
  assert.equal(new Set(actual).size, 504);
});

test('the EG lobby keeps both openings and both trimmed wings, with furnishings inside the lobby', () => {
  const ground = read('A09-ground-floor.svg');
  assert.match(ground, /slab-top" d="M143\.4 84\.3L884\.9 84\.3L884\.9 570L644 570L644 688L246 688L246 570L143\.4 570Z"/);
  assert.match(ground, /d="M481 688H246[^"]+H505"/);
  assert.match(ground, /d="M246 570H364M388 570H644"/);
  assert.match(ground, /<g id="layer-lobby-fixtures"[^>]*>\s*<(?:g|path|rect|circle)\b/);
});

test('the lower-left EG stair faces the room without stretching or shifting its center', () => {
  const ground = read('A09-ground-floor.svg');
  const sourceStair = JSON.parse(read('a09-geometry.json')).eg.stairs.find(({ id }) => id === 'stair-bl');
  const stair = ground.match(/data-stair-id="stair-bl" data-open-dir="right">[\s\S]*?<path transform="matrix\(0 -1 -1 0 ([\d.]+) ([\d.]+)\)" d="M0 0V[\d.]+Q0 ([\d.]+) [^"]+Q([\d.]+) /);
  assert.ok(stair, 'the lower-left EG stair opens right with its rounded landing on the left');
  const [right, bottom, depth, width] = stair.slice(1).map(Number);
  assert.equal(depth, sourceStair.h);
  assert.equal(width, sourceStair.w);
  assert.ok(Math.abs(right - depth / 2 - (sourceStair.x + sourceStair.w / 2)) < .051);
  assert.ok(Math.abs(bottom - width / 2 - (sourceStair.y + sourceStair.h / 2)) < .051);
  assert.match(ground, /data-stair-id="stair-br" data-open-dir="left"/);
});

test('both stacked floors have separate stairs and noninteractive furniture relief', () => {
  const ground = read('A09-ground-floor.svg');
  const upper = read('A09-upper-floor.svg');
  const preview = read('map-preview.html');
  assert.match(upper, /class="slab-top"[^>]+fill-rule="evenodd"/);
  for (const floor of [ground, upper]) {
    assert.equal([...floor.matchAll(/data-stair-id="/g)].length, 4);
    assert.match(floor, /<g(?=[^>]*class="[^"]*\bobject-relief\b)(?=[^>]*pointer-events="none")(?=[^>]*aria-hidden="true")[^>]*>/);
    assert.equal([...floor.matchAll(/class="spot-face"/g)].length, deskIds(floor).length);
  }
  assert.doesNotMatch(preview, /data-bridge=|stack-bridges|flightBridge/);
});

test('the floors have no permanent desk IDs, range labels or stair arrows', () => {
  const preview = read('map-preview.html');
  for (const artifact of [read('A09-ground-floor.svg'), read('A09-upper-floor.svg'), preview]) {
    assert.doesNotMatch(artifact, /<text[^>]*>[^<]*(?:\d{3}-(?:EG|OG)-A09|\d{3}\.\.\d{3}|[↑↓])/);
  }
  const label = preview.match(/<span class="desk-label"[^>]*>/)?.[0];
  assert.ok(label);
  assert.match(label, /aria-hidden="true"/);
  assert.match(label, /\shidden(?:\s|>)/);
});
