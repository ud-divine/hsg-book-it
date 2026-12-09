#!/usr/bin/env node
/**
 * Deterministic generator for HSG Library A09 floor maps (EG & OG).
 * Reads offline anonymized static geometry from docs/library-map/a09-geometry.json
 * (already projected into a shared 1:1 1040x800 viewBox, tables pre-inset)
 * and writes flat, solid-tile SVGs plus CSVs.
 *
 * Zero external dependencies; runs identically on macOS and Windows via Node.js.
 * Usage: node docs/library-map/build-maps.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const GEOM_PATH = path.join(__dirname, 'a09-geometry.json');

const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif";
const C = {
  backdrop: '#F1F0EA',
  slab: '#FCFBF6',
  slabStroke: '#A6ADA2',
  slabEdge: '#A9B0A3',
  wellEdge: '#CBCDC2',
  aisle: '#DFE2D9',
  wall: '#A5AEA1',
  table: '#437761',
  box: '#245443',
  boxStroke: '#1E4839',
  nonbookable: '#B5B3A8',
  stairFill: '#E5E8DF',
  stairTread: '#D5DDD2',
  stairDeep: '#C3CFC2',
  stairLight: '#F3F5EE',
  stairRail: '#849587',
  stairStroke: '#778779',
  fixture: '#E3E1D7',
  fixtureEdge: '#A4A99D',
  aisleSide: '#BCC8BA',
  tableSide: '#275943',
  boxSide: '#173D31',
  fixtureSide: '#A7AB9F',
  ink: '#202B24',
  sub: '#4F5D52',
};
const LEGEND_Y = 756;

// Screenshot annotations projected into the existing viewBox; catalog coordinates are not changed.
const lobby = { left: 246, right: 644, rear: 570, front: 688, entry: 493, passage: 376, half: 12 };

const r1 = (n) => Math.round(n * 10) / 10;
const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
const escCsv = (s) => (/[",\n]/.test(String(s)) ? `"${String(s).replaceAll('"', '""')}"` : String(s));
const polyD = (pts) => 'M' + pts.map(([x, y]) => `${r1(x)} ${r1(y)}`).join('L') + 'Z';
const profile = (paths) => `<g class="object-relief" visibility="hidden" pointer-events="none" aria-hidden="true">${paths}</g>`;
const offsetFace = (d, fill, drop = 2.3) => `<path d="${d}" fill="${fill}" transform="translate(-1.1 ${drop})"/>`;

// Local stair runs start at the clear opening and turn around the shared landing.
function stairFrame(s) {
  if (s.openDir === 'down') return [`matrix(1 0 0 -1 ${s.x} ${r1(s.y + s.h)})`, s.w, s.h];
  if (s.openDir === 'up') return [`matrix(-1 0 0 1 ${r1(s.x + s.w)} ${s.y})`, s.w, s.h];
  if (s.openDir === 'left') return [`matrix(0 1 1 0 ${s.x} ${s.y})`, s.h, s.w];
  if (s.openDir === 'right') return [`matrix(0 -1 -1 0 ${r1(s.x + s.w)} ${r1(s.y + s.h)})`, s.h, s.w];
  throw new Error(`Unsupported stair openDir "${s.openDir}" on ${s.id}`);
}

function flightSvg(x, width, run, risesInward) {
  const step = run / 9;
  const lines = (offset) => Array.from({ length: 9 }, (_, i) => `M${r1(x)} ${r1(i * step + offset)}h${r1(width)}`).join('');
  const shades = Array.from({ length: 9 }, (_, i) => {
    const contrast = (risesInward ? i : 8 - i) * .022;
    return `<rect x="${r1(x)}" y="${r1(i * step)}" width="${r1(width)}" height="${r1(step + .1)}" fill="${C.stairStroke}" opacity="${contrast.toFixed(2)}"/>`;
  }).join('');
  return `<rect x="${r1(x)}" width="${r1(width)}" height="${r1(run)}" fill="${C.stairTread}"/>
    ${shades}<path d="${lines(1.1)}" stroke="${C.stairLight}" stroke-width=".65"/>
    <path d="${lines(0)}" stroke="${C.stairStroke}" stroke-width=".75" opacity=".65"/>`;
}

function stairSvg(s, isGround) {
  const [transform, w, depth] = stairFrame(s);
  const width = r1(w);
  const d = r1(depth);
  const radius = r1(Math.min(width * .24, d * .23));
  const run = r1(d * .72);
  const railX = r1(width / 2);
  const padding = 3;
  const stringer = 3.4;
  const flightWidth = railX - padding - stringer / 2;
  const housing = `M0 0V${d - radius}Q0 ${d} ${radius} ${d}H${width - radius}Q${width} ${d} ${width} ${d - radius}V0`;
  return `<g class="stair" data-stair-id="${esc(s.id)}" data-open-dir="${esc(s.openDir)}">
    ${profile(`<g transform="translate(-1.1 2.6)"><path transform="${transform}" d="${housing}Z" fill="${C.aisleSide}"/></g>`)}
    <g transform="${transform}">
      <path d="${housing}Z" fill="${C.stairFill}"/>
      ${flightSvg(padding, flightWidth, run, !isGround)}
      ${flightSvg(railX + stringer / 2, flightWidth, run, isGround)}
      <path d="M${padding} ${run}H${width - padding}" stroke="${C.stairStroke}" stroke-width="1.15"/>
      <path d="M${railX} 0V${run}" stroke="${C.stairDeep}" stroke-width="${stringer}"/>
      <path d="M${railX} 1V${run - 3}" stroke="${C.stairRail}" stroke-width="1.2" stroke-linecap="round"/>
      <path d="${housing}" fill="none" stroke="${C.stairStroke}" stroke-width="1.4"/>
    </g>
  </g>`;
}

// Book aisles are composed of consecutive 4 × 15 bays in the source geometry.
function shelfBays(d) {
  return (d.match(/M[^M]+Z/g) ?? []).filter((bay) => {
    const points = bay.slice(1, -1).split('L').map((p) => p.split(' ').map(Number));
    if (points.length !== 4) return false;
    const xs = points.map(([x]) => x);
    const ys = points.map(([, y]) => y);
    const w = Math.max(...xs) - Math.min(...xs);
    const h = Math.max(...ys) - Math.min(...ys);
    const thin = Math.min(w, h);
    const long = Math.max(w, h);
    return thin >= 3.5 && thin <= 4.6 && long >= 13.5 && long <= 15.8;
  }).join('');
}

function lobbyFixtures() {
  // Existing geometry shows two lounge clusters, small fixtures, a pair of worktops, and a segmented counter.
  const rounded = ([x, y, w, h], rx = 1) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}"/>`;
  const lounge = (cx, cy, seats) => `<circle cx="${cx}" cy="${cy}" r="5.5"/>${seats.map((seat) => rounded(seat, 3.2)).join('')}`;
  const furnishings = {
    lounge: lounge(282.9, 663.3, [[269.2,649.2,11.3,11.2], [286.1,648.5,11.2,11.2], [268.5,666.5,11.2,11.2], [285.9,666.3,11.2,11.2]])
      + lounge(327, 664.1, [[313.4,650,11.2,11.2], [330.2,649.4,11.2,11.2], [312.6,667.4,11.2,11.2], [330,667.1,11.2,11.2]]),
    worktops: [[411.5,584.8,18.9,37.8], [464.1,584.9,18.9,37.8], [402.8,590.3,7,7.1], [402.8,610,7,7.1],
      [432.1,590.3,7.1,7.1], [432.1,610,7.1,7.1]].map((seat) => rounded(seat, 1.4)).join(''),
    'low-fixtures': [[269.6,620.9,11.8,17.4], [297.1,620.9,11.9,17.4], [324.7,620.9,11.8,17.4]].map((seat) => rounded(seat)).join(''),
    counter: rounded([526.9,573.3,14.2,92.9], 1.4) + '<circle cx="515.4" cy="619.1" r="6.3"/>',
  };
  const labeledFixtures = Object.entries(furnishings).map(([kind, shapes]) => `<g data-lobby-element="${kind}">${shapes}</g>`).join('');
  return `<g id="layer-lobby-fixtures" aria-hidden="true" pointer-events="none">
    ${profile(`<g fill="${C.fixtureSide}" transform="translate(-1 2.2)">${Object.values(furnishings).join('')}</g>`)}
    <g fill="${C.fixture}" stroke="${C.fixtureEdge}" stroke-width=".8">${labeledFixtures}
      <path d="M526.9 592.2h14.2m-14.2 22h14.2m-14.2 11h14.2m-14.2 22h14.2" fill="none"/>
    </g>
  </g>`;
}

function slabFaces(polygons, fill) {
  return polygons.flatMap((poly) => poly.map(([x, y], i) => {
    const [x2, y2] = poly[(i + 1) % poly.length];
    if (x2 >= x) return '';
    return `<path d="${polyD([[x,y], [x2,y2], [x2,y2 + 15], [x,y + 15]])}" fill="${fill}"/>`;
  })).join('');
}

/* ---------------- Legend ---------------- */
function legendSvg(hasBoxes) {
  const items = [
    ['Bookable table', C.table],
    ['Individual box', C.box],
    ['Not bookable', C.nonbookable],
    ['Book aisles', C.aisle],
  ].filter(([label]) => hasBoxes || label !== 'Individual box');
  return `<g id="layer-legend" transform="translate(28 ${LEGEND_Y})">${items.map(([label, fill], i) =>
    `<g transform="translate(${i * 140} 0)"><rect width="14" height="11" rx="1" fill="${fill}"/><text x="21" y="10" fill="${C.ink}" font-size="12">${label}</text></g>`
  ).join('')}</g>`;
}

/* ---------------- Floor ---------------- */
function buildFloor(F, cfg) {
  const { floor_label: floorLabel, viewBoxWidth: W, viewBoxHeight: H, places, buildingLinesPath, buildingPolysPath, slabPolys, atriumHole, stairs } = F;
  const isGround = cfg.isGround;
  const byId = new Set();
  for (const p of places) {
    if (byId.has(p.spot_id)) throw new Error(`Duplicate spot_id ${p.spot_id} on ${floorLabel}`);
    byId.add(p.spot_id);
  }

  const csv = ['spot_id,external_id,floor_label,approx_x,approx_y,shape,bookable,furniture_type,source'];
  const layers = {
    nonbookable: { face: C.nonbookable, edge: 'none', side: C.fixtureSide, drop: 2, kind: 'spot-nonbookable', tops: [], shapes: [] },
    tables: { face: C.table, edge: C.table, side: C.tableSide, drop: 2, kind: 'spot-table', tops: [], shapes: [] },
    boxes: { face: C.box, edge: C.boxStroke, side: C.boxSide, drop: 3, kind: 'spot-box', tops: [], shapes: [] },
  };
  for (const p of places) {
    csv.push([p.spot_id, p.external_id, p.floor_label, p.x, p.y, p.shape, p.bookable ? 'true' : 'false', escCsv(p.furniture), 'official_map'].join(','));
    const attrs = `data-spot-id="${esc(p.spot_id)}" data-external-id="${esc(p.external_id)}" data-shape="${esc(p.shape)}" data-bookable="${p.bookable}" data-furniture="${esc(p.furniture)}" data-source="official_map"`;
    // These two non-bookable lounge chairs read as arrowheads at plan scale.
    const loungeSeat = isGround && ['205-EG-A09', '206-EG-A09'].includes(p.spot_id);
    const d = loungeSeat
      ? polyD([[p.x - 6, p.y - 3], [p.x + 6, p.y - 3], [p.x + 6, p.y + 3], [p.x - 6, p.y + 3]])
      : polyD(p.points);
    const style = !p.bookable ? layers.nonbookable : p.shape === 'box' ? layers.boxes : layers.tables;
    style.shapes.push(d);
    const note = p.bookable ? p.furniture : 'Not bookable';
    style.tops.push(`<g class="${style.kind}" ${attrs}><path class="spot-face" d="${d}" fill="${style.face}" stroke="${style.edge}" stroke-width="${p.shape === 'box' ? '.6' : '.4'}" stroke-linejoin="round"/><title>${esc(p.spot_id)} · ${esc(note)}</title></g>`);
  }

  const bookable = places.filter((p) => p.bookable).length;
  const nonBookable = places.length - bookable;
  const boxes = places.filter((p) => p.shape === 'box').length;
  const e = cfg.expect;
  if (places.length !== e.total || bookable !== e.bookable || nonBookable !== e.nonBookable || boxes !== e.boxes) {
    throw new Error(`${floorLabel} counts ${places.length}/${bookable}/${nonBookable}/${boxes} != expected ${e.total}/${e.bookable}/${e.nonBookable}/${e.boxes}`);
  }

  const [[west, top], [east]] = slabPolys[0];
  const outline = isGround ? [[
    ...slabPolys[0].slice(0, 2), [east, lobby.rear], [lobby.right, lobby.rear],
    [lobby.right, lobby.front], [lobby.left, lobby.front], [lobby.left, lobby.rear], [west, lobby.rear],
  ]] : slabPolys;
  const slabD = outline.map(polyD).join('') + (atriumHole ? polyD(atriumHole) : '');
  const border = isGround
    ? `M${lobby.entry - lobby.half} ${lobby.front}H${lobby.left}V${lobby.rear}H${west}V${top}H${east}V${lobby.rear}H${lobby.right}V${lobby.front}H${lobby.entry + lobby.half}`
    : slabD;
  const slab = `<path class="slab-top" d="${slabD}" fill="${C.slab}" fill-rule="evenodd"/>
    ${atriumHole ? `<path class="atrium-interior" d="${polyD(atriumHole)}" fill="none"/><g class="well-relief" visibility="hidden" pointer-events="none">${slabFaces([[...atriumHole].reverse()], C.wellEdge)}</g>` : ''}
    <path d="${border}" fill="none" stroke="${C.slabStroke}" stroke-width="1.7" stroke-linejoin="round"/>`;
  const relief = `<g class="slab-relief" visibility="hidden" pointer-events="none" aria-hidden="true">${slabFaces(outline, C.slabEdge)}</g>`;
  const lobbyPlan = isGround ? `<g id="layer-entrance">
    <path d="M${lobby.left} ${lobby.rear}H${lobby.passage - lobby.half}M${lobby.passage + lobby.half} ${lobby.rear}H${lobby.right}" stroke="${C.wall}" stroke-width="2.5" fill="none"/>
    <path d="M${lobby.passage - lobby.half} ${lobby.rear - 3}v6m${lobby.half * 2} -6v6M${lobby.entry - lobby.half} ${lobby.front - 4}v8m${lobby.half * 2} -8v8" stroke="${C.stairStroke}" stroke-width="2" fill="none"/>
    <text x="${lobby.entry}" y="${lobby.front + 19}" text-anchor="middle" fill="${C.sub}" font-size="13">Entrance</text>
  </g>` : '';
  const floorStairs = stairs.map((s) => {
    if (!isGround || s.id !== 'stair-bl') return s;
    const shift = (s.w - s.h) / 2;
    return { ...s, openDir: 'right', x: s.x + shift, y: s.y - shift, w: s.h, h: s.w };
  });

  const title = `HSG Library A09 · ${isGround ? 'Ground Floor (EG)' : 'Upper Floor (OG)'}`;
  const subtitle = `${floorLabel} · Approximate layout, not live availability`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="${FONT}" role="img" aria-labelledby="map-title map-desc">
  <title id="map-title">${esc(title)}</title>
  <desc id="map-desc">${esc(subtitle)} (${bookable} bookable spots, ${nonBookable} non-bookable spots).</desc>
  <rect id="svg-backdrop" width="${W}" height="${H}" fill="${C.backdrop}"/>
  <g id="layer-header">
    <text x="28" y="34" dominant-baseline="middle" fill="${C.ink}" font-size="17" font-weight="650">${esc(title)}</text>
    <text x="28" y="51" dominant-baseline="middle" fill="${C.sub}" font-size="11.5">${esc(subtitle)} · ${bookable} bookable${boxes ? ` (${boxes} individual boxes)` : ''} · ${nonBookable} non-bookable</text>
  </g>
  ${isGround ? '<defs><clipPath id="reading-room"><rect width="1040" height="558"/></clipPath></defs>' : ''}
  ${relief}
  <g id="layer-slab">${slab}</g>
  <g id="layer-building"${isGround ? ' clip-path="url(#reading-room)"' : ''}>
    ${profile(offsetFace(shelfBays(buildingPolysPath), C.aisleSide, 2.9))}
    <path d="${buildingPolysPath}" fill="${C.aisle}" stroke="none"/>
    <path d="${buildingLinesPath}" fill="none" stroke="${C.wall}" stroke-width="0.9" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
  <g id="layer-stairs">${floorStairs.map((s) => stairSvg(s, isGround)).join('')}</g>
  ${isGround ? lobbyFixtures() : ''}
  ${profile(Object.values(layers).map(({ shapes, side, drop }) => offsetFace(shapes.join(''), side, drop)).join(''))}
  <g id="layer-nonbookable">
    ${layers.nonbookable.tops.join('\n    ')}
  </g>
  <g id="layer-tables">
    ${layers.tables.tops.join('\n    ')}
  </g>
  <g id="layer-boxes">
    ${layers.boxes.tops.join('\n    ')}
  </g>
  ${lobbyPlan}
  ${legendSvg(boxes > 0)}
</svg>
`;

  fs.writeFileSync(path.join(__dirname, cfg.csvName), csv.join('\n') + '\n', 'utf8');
  fs.writeFileSync(path.join(__dirname, cfg.svgName), svg, 'utf8');
  return { floorLabel, total: places.length, bookable, nonBookable, boxes, svgKB: r1(Buffer.byteLength(svg, 'utf8') / 1024) };
}

const geom = JSON.parse(fs.readFileSync(GEOM_PATH, 'utf8'));

const eg = buildFloor(geom.eg, {
  isGround: true,
  csvName: 'A09-ground-floor.csv',
  svgName: 'A09-ground-floor.svg',
  expect: { total: 206, bookable: 174, nonBookable: 32, boxes: 30 },
});

const og = buildFloor(geom.og, {
  isGround: false,
  csvName: 'A09-upper-floor.csv',
  svgName: 'A09-upper-floor.svg',
  expect: { total: 298, bookable: 292, nonBookable: 6, boxes: 0 },
});

console.log(JSON.stringify({ eg, og }, null, 2));
