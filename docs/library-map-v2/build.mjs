#!/usr/bin/env node
/** Build every v2 output: node docs/library-map-v2/build.mjs */
import fs from 'node:fs';
import path from 'node:path';
import { DIR } from './lib.mjs';
import { buildStack, buildStackLayers } from './build-stack.mjs';
import { buildFlat } from './build-flat.mjs';
import { buildPreview } from './build-preview.mjs';

const layers = buildStackLayers();
const out = {
  'stack-eg.svg': layers.layers.eg,
  'stack-og.svg': layers.layers.og,
  'stack-roof.svg': layers.layers.roof,
  'stack.svg': buildStack(),
  'eg.svg': buildFlat('eg'),
  'og.svg': buildFlat('og'),
};
out['preview.html'] = buildPreview({ layers, eg: out['eg.svg'], og: out['og.svg'] });
for (const [name, text] of Object.entries(out)) fs.writeFileSync(path.join(DIR, name), text, 'utf8');
console.log(Object.entries(out).map(([n, t]) => `${n} ${Math.round(Buffer.byteLength(t) / 1024)} KB`).join(' · '));
