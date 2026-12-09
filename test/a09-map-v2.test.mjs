import test from 'node:test';
import assert from 'node:assert/strict';
import { FLOORS } from '../docs/library-map-v2/lib.mjs';
import { ROOMS } from '../docs/library-map-v2/rooms.mjs';
import { buildStack, buildStackLayers } from '../docs/library-map-v2/build-stack.mjs';
import { buildFlat } from '../docs/library-map-v2/build-flat.mjs';
import { buildPreview } from '../docs/library-map-v2/build-preview.mjs';

const stack = buildStack();
const layers = buildStackLayers();
const eg = buildFlat('eg');
const og = buildFlat('og');
const preview = buildPreview({ layers, eg, og });
const seatIds = (svg) => [...svg.matchAll(/<g class="seat[^"]*"[^>]*data-spot-id="([^"]+)"/g)].map((m) => m[1]);
const sourceIds = (key) => FLOORS[key].places.map((p) => p.spot_id).sort();

test('v2 builds are deterministic', () => {
  assert.equal(buildStack(), stack);
  assert.equal(buildFlat('eg'), eg);
  assert.equal(buildFlat('og'), og);
  assert.equal(buildPreview({ layers: buildStackLayers(), eg, og }), preview);
});

test('v2 plans keep every exact seat id, leading zeros included', () => {
  assert.deepEqual(seatIds(eg).sort(), sourceIds('eg'));
  assert.deepEqual(seatIds(og).sort(), sourceIds('og'));
  assert.deepEqual(seatIds(stack).sort(), [...sourceIds('eg'), ...sourceIds('og')].sort());
  assert.ok(seatIds(eg).includes('006-EG-A09'));
});

test('v2 seat colours come only from CSS status rules', () => {
  for (const svg of [stack, eg, og]) {
    for (const [, inner] of svg.matchAll(/<g class="seat[^"]*"[^>]*>([\s\S]*?)<\/g>/g)) {
      assert.doesNotMatch(inner.replace(/<path class="hatch"[^>]*>/g, ''), / fill="/);
    }
  }
});

test('v2 stack has connected stairs, floor targets and the glass roof', () => {
  assert.ok((stack.match(/class="[^"]*stair-link/g) ?? []).length >= 4);
  assert.match(stack, /class="floor-hit"[^>]*data-floor="eg"/);
  assert.match(stack, /class="floor-hit"[^>]*data-floor="og"/);
  assert.match(stack, /class="[^"]*glass-roof/);
});

test('v2 flat plans draw every sliding door', () => {
  for (const [key, svg] of [['eg', eg], ['og', og]]) {
    for (const door of [...FLOORS[key].doors, ...ROOMS[key].doors]) assert.ok(svg.includes(door.id), `${door.id} missing`);
  }
});

test('v2 preview is self-contained with unique ids', () => {
  const ids = [...preview.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'duplicate id in preview');
  const urls = [...preview.matchAll(/https?:\/\/[^\s"')]+/g)].map((m) => m[0]);
  assert.deepEqual(urls.filter((u) => !u.startsWith('http://www.w3.org/')), []);
});

test('v2 stack layers share one viewBox and split the seats by floor', () => {
  const vb = layers.viewBox.join(' ');
  for (const k of ['eg', 'og', 'roof']) assert.match(layers.layers[k], new RegExp(`^<svg[^>]*viewBox="${vb}"`));
  assert.deepEqual(seatIds(layers.layers.eg).sort(), sourceIds('eg'));
  assert.deepEqual(seatIds(layers.layers.og).sort(), sourceIds('og'));
  assert.match(layers.layers.roof, /class="[^"]*glass-roof/);
  for (const k of ['eg', 'og']) assert.equal(layers.planToStack[k].length, 6);
});

test('v2 outputs drop removed features and SVG filters', () => {
  for (const out of [stack, eg, og, preview]) {
    assert.doesNotMatch(out, /<filter|stair-stub|data-seethrough|See-through|Connect stairs/);
  }
});
