#!/usr/bin/env node
// Sync sanitized A09 floor SVGs and catalog JSON into extension-app/assets/.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DEFAULT_SOURCE_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_OUTPUT_DIR = path.resolve(DEFAULT_SOURCE_DIR, '..', '..', 'extension-app', 'assets');

const EXPECTED_HEADERS = [
  'spot_id',
  'external_id',
  'floor_label',
  'approx_x',
  'approx_y',
  'shape',
  'bookable',
  'furniture_type',
  'source',
];

const FLOORS = {
  eg: {
    code: 'EG',
    label: 'Ground floor',
    selector: 'A 09-00.EG',
    svgIn: 'A09-ground-floor.svg',
    svgOut: 'a09-ground-floor.svg',
    csvIn: 'A09-ground-floor.csv',
    expectedCount: 206,
  },
  og: {
    code: 'OG',
    label: 'Upper floor',
    selector: 'A 09-01.OG',
    svgIn: 'A09-upper-floor.svg',
    svgOut: 'a09-upper-floor.svg',
    csvIn: 'A09-upper-floor.csv',
    expectedCount: 298,
  },
};

const SEAT_ID_RE = /^\d{1,5}-[A-Z0-9]{1,8}-A09$/;

/**
 * Sanitize a generated floor SVG for embedding inside extension-app.
 * Matches build-preview.mjs floorSvg() while adding a .map-markers layer.
 */
function transformFloorSvg(rawSvg, floor) {
  return rawSvg
    .replace(/<rect id="svg-backdrop"[^>]*\/>\s*|<g id="layer-header">[\s\S]*?<\/g>\s*/g, '')
    .replace(/<g id="layer-legend"[\s\S]*?(?=<\/svg>)/, '')
    .replace(/<title>[^<]*<\/title>/g, '')
    .replace(/(\sid="|url\(#)([\w-]+)/g, `$1${floor}-$2`)
    .replace(/aria-labelledby="map-title map-desc"/, `aria-labelledby="${floor}-map-title ${floor}-map-desc"`)
    .replace('role="img"', 'role="group"')
    .replace('<svg ', '<svg class="floor-svg" ')
    .replace(
      '</svg>',
      '<g class="map-markers" aria-hidden="true"></g><g class="focus-contour" aria-hidden="true"><path/><path/></g></svg>',
    );
}

/**
 * Parse a single CSV line with RFC-4180 quote handling.
 */
function parseCsvLine(line) {
  const fields = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      fields.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (inQuotes) {
    throw new Error(`Unterminated CSV quote in line: ${line}`);
  }
  fields.push(current);
  return fields;
}

/**
 * Parse a floor CSV file into normalized catalog spot objects without external_id.
 */
function parseFloorCsv(csvText, floorKey, expectedSelector) {
  const lines = csvText.trim().split(/\r?\n/).filter((line) => line.length > 0);
  if (lines.length < 2) {
    throw new Error(`CSV for floor "${floorKey}" contains no data rows.`);
  }

  const headers = parseCsvLine(lines[0]);
  if (
    headers.length !== EXPECTED_HEADERS.length ||
    headers.some((header, index) => header !== EXPECTED_HEADERS[index])
  ) {
    throw new Error(`Unexpected CSV header for floor "${floorKey}": ${lines[0]}`);
  }

  const indexOf = Object.fromEntries(headers.map((name, index) => [name, index]));
  const spots = [];

  for (let rowIndex = 1; rowIndex < lines.length; rowIndex += 1) {
    const cols = parseCsvLine(lines[rowIndex]);
    if (cols.length !== headers.length) {
      throw new Error(`Malformed CSV row ${rowIndex + 1} on floor "${floorKey}".`);
    }

    const id = cols[indexOf.spot_id].normalize('NFKC').trim().toUpperCase();
    if (!SEAT_ID_RE.test(id)) {
      throw new Error(`Invalid seat ID "${id}" on floor "${floorKey}" row ${rowIndex + 1}.`);
    }

    const floorLabel = cols[indexOf.floor_label].trim();
    if (floorLabel !== expectedSelector) {
      throw new Error(`Floor label mismatch "${floorLabel}" on floor "${floorKey}" row ${rowIndex + 1}.`);
    }

    const x = Number(cols[indexOf.approx_x]);
    const y = Number(cols[indexOf.approx_y]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      throw new Error(`Invalid coordinates for "${id}" on floor "${floorKey}".`);
    }

    const rawBookable = cols[indexOf.bookable].trim().toLowerCase();
    if (rawBookable !== 'true' && rawBookable !== 'false') {
      throw new Error(`Invalid bookable flag "${rawBookable}" for "${id}".`);
    }

    spots.push({
      id,
      floor: floorKey,
      floorLabel,
      x,
      y,
      shape: cols[indexOf.shape].trim(),
      bookable: rawBookable === 'true',
      furniture: cols[indexOf.furniture_type].trim(),
    });
  }

  return spots;
}

/**
 * Sync sanitized A09 SVGs and a09-catalog.json into outputDir.
 */
export function syncExtensionAssets(options = {}) {
  const sourceDir = options.sourceDir ? path.resolve(options.sourceDir) : DEFAULT_SOURCE_DIR;
  const outputDir = options.outputDir ? path.resolve(options.outputDir) : DEFAULT_OUTPUT_DIR;

  fs.mkdirSync(outputDir, { recursive: true });

  const allSpots = [];
  const counts = { total: 0, eg: 0, og: 0 };
  const writtenFiles = [];

  for (const [floorKey, meta] of Object.entries(FLOORS)) {
    const rawSvg = fs.readFileSync(path.join(sourceDir, meta.svgIn), 'utf8');
    const cleanSvg = transformFloorSvg(rawSvg, floorKey);
    const svgOutPath = path.join(outputDir, meta.svgOut);
    fs.writeFileSync(svgOutPath, cleanSvg, 'utf8');
    writtenFiles.push(svgOutPath);

    const rawCsv = fs.readFileSync(path.join(sourceDir, meta.csvIn), 'utf8');
    const floorSpots = parseFloorCsv(rawCsv, floorKey, meta.selector);
    if (floorSpots.length !== meta.expectedCount) {
      throw new Error(
        `Expected ${meta.expectedCount} spots for "${floorKey}", found ${floorSpots.length}.`,
      );
    }
    counts[floorKey] = floorSpots.length;
    allSpots.push(...floorSpots);
  }

  counts.total = allSpots.length;
  if (counts.total !== 504) {
    throw new Error(`Expected 504 total spots, found ${counts.total}.`);
  }

  const seenIds = new Set();
  for (const spot of allSpots) {
    if (seenIds.has(spot.id)) {
      throw new Error(`Duplicate normalized seat ID detected: ${spot.id}`);
    }
    seenIds.add(spot.id);
  }

  const catalog = {
    version: 1,
    floors: {
      eg: { code: FLOORS.eg.code, label: FLOORS.eg.label, selector: FLOORS.eg.selector },
      og: { code: FLOORS.og.code, label: FLOORS.og.label, selector: FLOORS.og.selector },
    },
    spots: allSpots,
  };

  const catalogPath = path.join(outputDir, 'a09-catalog.json');
  fs.writeFileSync(catalogPath, `${JSON.stringify(catalog, null, 2)}\n`, 'utf8');
  writtenFiles.push(catalogPath);

  return { outputDir, counts, catalog, files: writtenFiles };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Since 9 Dec 2026 the extension uses map v2, and the v1 files were deleted from extension-app/assets/ (owner approved).
  // Running this command now refreshes the v2 assets, so documented rebuild steps keep working and never bring v1 back.
  const { syncExtensionAssets: syncV2 } = await import('../library-map-v2/sync-extension-assets.mjs');
  const result = syncV2();
  console.log(`v1 extension assets are retired; synced map v2 to ${result.outputDir} (${result.counts.total} spots).`);
}
