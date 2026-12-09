/**
 * Shared contract for the A09 map v2 (Claude). Pure Node ESM, zero dependencies.
 * Reads the same source geometry as v1 and never writes to docs/library-map/.
 * Owners: lib.mjs = main agent. build-stack.mjs, build-flat.mjs, build-preview.mjs import from here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DIR = path.dirname(fileURLToPath(import.meta.url));
export const GEOMETRY_PATH = path.join(DIR, '..', 'library-map', 'a09-geometry.json');
const geom = JSON.parse(fs.readFileSync(GEOMETRY_PATH, 'utf8'));

export const VIEW = { w: 1040, h: 800 };
export const FONT = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', system-ui, sans-serif";

/* ---------- small helpers ---------- */
export const r1 = (n) => Math.round(n * 10) / 10;
export const r2 = (n) => Math.round(n * 100) / 100;
export const esc = (s) => String(s).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
export const polyD = (pts) => 'M' + pts.map(([x, y]) => `${r1(x)} ${r1(y)}`).join('L') + 'Z';
export const bbox = (pts) => {
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
};
export const pathToPolys = (d) => (d.match(/M[^M]+/g) ?? [])
  .map((s) => s.slice(1).replace(/Z/g, '').split('L').map((p) => p.trim().split(/\s+/).map(Number)));
/** True when this module is the script Node was started with. */
export const isMain = (metaUrl) => process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(metaUrl);

/* ---------- colour tokens (light, "architect model") ----------
 * Model surfaces stay white and grey; colour is reserved for seat status.
 * UI chrome uses ink, never a status colour (one colour = one meaning). */
export const T = {
  canvas: '#F5F5F7',
  ink: '#1D1D1F',
  ink2: '#6E6E73',
  ink3: '#86868B',
  hairline: '#D2D2D7',
  // model surfaces: top / lit side / shaded side
  slab: ['#FFFFFF', '#E8E8ED', '#D6D6DC'],
  wall: ['#FBFBFD', '#E3E3E8', '#CFCFD5'],
  shelf: ['#F2F2F5', '#DEDEE3', '#C9C9CF'],
  fixture: ['#F4F4F6', '#E2E2E7', '#D0D0D6'],
  column: ['#EDEDF0', '#DCDCE1', '#C8C8CE'],
  stair: ['#F0F0F3', '#DCDCE1', '#C6C6CC'],
  stairLine: '#BDBDC4',
  floorLine: '#D9D9DE',
  edge: '#C7C7CC',
  glassFill: 'rgba(168, 198, 222, 0.16)',
  glassStroke: 'rgba(96, 128, 156, 0.55)',
  glassFrame: '#8A9BAA',
  doorTrack: '#AEAEB2',
  doorPanel: '#5F7E96',
  bronze: ['#7C6B58', '#6A5A49', '#58493A'],
  shadow: 'rgba(29, 29, 31, 0.10)',
  // seats: plain = bookable desk in Apple systemGray; status fills; non-bookable = hatched light grey
  seat: {
    plain: '#8E8E93',      // Apple systemGray (owner, 9 Dec: stand out from the white slab, 3.26:1; hue stays for status)
    nonbookable: '#E5E5EA',
    hatch: '#B9B9C0',
    booked: '#0A6CFF',     // my recorded booking (wins over everything)
    best: '#146C33',       // favourite AND available (darkened 9 Dec so it stays apart from the cooler green)
    available: '#2DC26B',  // returned for this window (slightly cool, keeps golden yellow apart for protan)
    favourite: '#F5B800',  // favourite, not (known) available: warm golden yellow (owner, 9 Dec)
    selected: '#1D1D1F',
  },
};

/** Mix a hex colour toward black (amt 0..1). */
export function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => Math.round(c * (1 - amt)));
  return '#' + ch.map((c) => c.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** Seat statuses in priority order. The preview sets data-status on every bookable .seat. */
export const STATUSES = [
  { key: 'booked', label: 'My booking', hint: 'Recorded by you' },
  { key: 'best', label: 'Favourite, available', hint: 'Best pick for this window' },
  { key: 'available', label: 'Available', hint: 'Returned by Book it' },
  { key: 'favourite', label: 'Favourite', hint: 'Not returned or not checked' },
  { key: 'none', label: 'Bookable', hint: 'No status' },
];

/**
 * Shared CSS for seats, used by stack.svg, eg.svg, og.svg and preview.html.
 * Seat markup contract: <g class="seat" data-spot-id data-bookable data-shape [data-status]>
 *   with child faces .top (always), .side-a (lit side), .side-b (shaded side) when drawn.
 */
export function seatCss() {
  const s = T.seat;
  const status = (key, hex) => `.seat[data-status="${key}"]{--seat-top:${hex};--seat-a:${shade(hex, 0.14)};--seat-b:${shade(hex, 0.28)};--seat-edge:${shade(hex, 0.32)}}`;
  return [
    `.seat{--seat-top:${s.plain};--seat-a:${shade(s.plain, 0.14)};--seat-b:${shade(s.plain, 0.28)};--seat-edge:${shade(s.plain, 0.32)}}`,
    '.seat .top{fill:var(--seat-top);stroke:var(--seat-edge);stroke-width:.5;stroke-linejoin:round}',
    '.seat .side-a{fill:var(--seat-a)}',
    '.seat .side-b{fill:var(--seat-b)}',
    `.seat[data-bookable="false"]{--seat-top:${s.nonbookable};--seat-a:${shade(s.nonbookable, 0.08)};--seat-b:${shade(s.nonbookable, 0.16)};--seat-edge:${shade(s.nonbookable, 0.18)}}`,
    status('booked', s.booked),
    status('best', s.best),
    status('available', s.available),
    status('favourite', s.favourite),
    `.seat.is-selected .top{stroke:${s.selected};stroke-width:1.6}`,
  ].join('\n');
}

/** Deterministic demo statuses (fake data, preview only). Returns Map spot_id -> status key. */
export function demoStatuses(places) {
  const hash = (str) => {
    let h = 2166136261;
    for (const c of str) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); }
    return (h >>> 0) / 4294967296;
  };
  const out = new Map();
  for (const p of places) {
    if (!p.bookable) continue;
    const v = hash(p.spot_id);
    out.set(p.spot_id, v < 0.012 ? 'booked' : v < 0.05 ? 'best' : v < 0.30 ? 'available' : v < 0.37 ? 'favourite' : 'none');
  }
  return out;
}

/* ---------- registration: OG drawing -> EG frame ----------
 * The two source drawings use different scales. One uniform scale + shift (no stretch, no rotation)
 * fitted on the four stair centres. Measured: s ~ 1.064, residuals 4-10 units, and the OG atrium
 * centre lands ~4 units from the EG statue. Use only for the 3D stack; flat plans keep their own frame. */
const centre = (s) => [s.x + s.w / 2, s.y + s.h / 2];
function fitUniform(src, dst) {
  const n = src.length;
  const ms = [0, 1].map((k) => src.reduce((a, p) => a + p[k], 0) / n);
  const md = [0, 1].map((k) => dst.reduce((a, p) => a + p[k], 0) / n);
  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) for (const k of [0, 1]) { num += (src[i][k] - ms[k]) * (dst[i][k] - md[k]); den += (src[i][k] - ms[k]) ** 2; }
  const s = num / den;
  return { s, tx: md[0] - s * ms[0], ty: md[1] - s * ms[1] };
}
export const REG = fitUniform(geom.og.stairs.map(centre), geom.eg.stairs.map(centre));
export const ogToEg = ([x, y]) => [REG.s * x + REG.tx, REG.s * y + REG.ty];

/* ---------- stairs: square U ----------
 * Real stairs (owner photo, 9 Dec 2026): square U with sharp corners. Two parallel flights, a flat
 * landing across the closed end of the U, entry/exit at the open end. `open` = side of the footprint
 * that faces the room (entry/exit). The landing sits on the opposite side. */
function egStairs() {
  return geom.eg.stairs.map((s) => {
    // Owner correction (v1 lessons): the lower-left EG stair opens right; rotate about its centre.
    if (s.id !== 'stair-bl') return { ...s, open: s.openDir };
    const shift = (s.w - s.h) / 2;
    return { ...s, open: 'right', x: s.x + shift, y: s.y - shift, w: s.h, h: s.w };
  });
}
const ogStairs = () => geom.og.stairs.map((s) => ({ ...s, open: s.openDir }));

/**
 * Local stair frame: u across the U (0..width), v from the open side (0) to the closed side (length).
 * Returns { width, length, landingDepth, gap, steps, toPlan(u, v) -> [x, y], flights, landing }.
 * flights[0] climbs from the open side up to the landing; flights[1] climbs from the landing back to
 * the open side (upper floor). Each flight: { u0, u1, v0, v1 } with v0 at the open side.
 */
export function stairModel(s) {
  const across = s.open === 'up' || s.open === 'down' ? s.w : s.h;
  const length = s.open === 'up' || s.open === 'down' ? s.h : s.w;
  const toPlan = (u, v) => {
    if (s.open === 'down') return [s.x + u, s.y + s.h - v];
    if (s.open === 'up') return [s.x + s.w - u, s.y + v];
    if (s.open === 'left') return [s.x + v, s.y + u];
    if (s.open === 'right') return [s.x + s.w - v, s.y + s.h - u];
    throw new Error(`Unsupported stair open side "${s.open}" on ${s.id}`);
  };
  const landingDepth = r1(length * 0.3);
  const gap = r1(across * 0.08);
  const half = (across - gap) / 2;
  return {
    id: s.id, label: s.label, open: s.open, width: across, length, landingDepth, gap, steps: 10, toPlan,
    flights: [
      { u0: 0, u1: half, v0: 0, v1: length - landingDepth },
      { u0: half + gap, u1: across, v0: 0, v1: length - landingDepth },
    ],
    landing: { u0: 0, u1: across, v0: length - landingDepth, v1: length },
    footprint: [toPlan(0, 0), toPlan(across, 0), toPlan(across, length), toPlan(0, length)],
  };
}

/* ---------- doors: all sliding, bi-parting ----------
 * axis 'h' = door in a horizontal wall, 'v' = vertical wall. width in plan units.
 * EG entrance + lobby passage are owner-approved positions from v1 (screenshot annotations).
 * Exits are approximate: the small door boxes drawn just outside the walls in the source plan. */
const LOBBY = { left: 246, right: 644, rear: 570, front: 688 };
export const DOORS = {
  eg: [
    { id: 'eg-entrance', kind: 'entrance', label: 'Entrance', x: 493, y: LOBBY.front, axis: 'h', width: 24 },
    { id: 'eg-lobby', kind: 'passage', label: 'Lobby', x: 376, y: LOBBY.rear, axis: 'h', width: 24 },
    { id: 'eg-exit-sw', kind: 'exit', label: 'Exit', x: 143.4, y: 127.3, axis: 'v', width: 11 },
    { id: 'eg-exit-se', kind: 'exit', label: 'Exit', x: 143.4, y: 483.5, axis: 'v', width: 11 },
    { id: 'eg-exit-nw', kind: 'exit', label: 'Exit', x: 884.9, y: 105.3, axis: 'v', width: 11 },
  ],
  og: [
    { id: 'og-exit-se', kind: 'exit', label: 'Exit', x: 182.4, y: 600.5, axis: 'v', width: 10.5 },
    // Room doors on the south side: source door boxes, matched to the source swing arcs and wall centres (worker B, 9 Dec).
    { id: 'og-door-1', kind: 'door', label: 'Door', x: 756.7, y: 630.5, axis: 'h', width: 14.8 },
    { id: 'og-door-2', kind: 'door', label: 'Door', x: 738.1, y: 630.5, axis: 'h', width: 14.8 },
    { id: 'og-door-3', kind: 'door', label: 'Door', x: 626.8, y: 592.4, axis: 'h', width: 16.8 },
    { id: 'og-door-4', kind: 'door', label: 'Door', x: 459.5, y: 592.4, axis: 'h', width: 16.8 },
  ],
};

/* ---------- source furniture ---------- */
// Source polygons are shelf bays (4 x 15), 11 x 11 door markers, and the statue plinth (handled
// by DOORS and `statue`), so only shelf bays are kept as furniture.
function shelfBays(d) {
  return pathToPolys(d).filter((poly) => {
    const b = bbox(poly);
    const thin = Math.min(b.x1 - b.x0, b.y1 - b.y0);
    const long = Math.max(b.x1 - b.x0, b.y1 - b.y0);
    return poly.length === 4 && thin >= 3.5 && thin <= 4.6 && long >= 13.5 && long <= 15.8;
  });
}

// Owner-approved lobby furniture from v1 (rectangles [x, y, w, h]; circles [cx, cy, r]).
const LOBBY_FIXTURES = {
  rects: [
    [269.2, 649.2, 11.3, 11.2], [286.1, 648.5, 11.2, 11.2], [268.5, 666.5, 11.2, 11.2], [285.9, 666.3, 11.2, 11.2],
    [313.4, 650, 11.2, 11.2], [330.2, 649.4, 11.2, 11.2], [312.6, 667.4, 11.2, 11.2], [330, 667.1, 11.2, 11.2],
    [411.5, 584.8, 18.9, 37.8], [464.1, 584.9, 18.9, 37.8], [402.8, 590.3, 7, 7.1], [402.8, 610, 7, 7.1],
    [432.1, 590.3, 7.1, 7.1], [432.1, 610, 7.1, 7.1],
    [269.6, 620.9, 11.8, 17.4], [297.1, 620.9, 11.9, 17.4], [324.7, 620.9, 11.8, 17.4],
    [526.9, 573.3, 14.2, 92.9],
  ],
  circles: [[282.9, 663.3, 5.5], [327, 664.1, 5.5], [515.4, 619.1, 6.3]],
};

/** Merge touching, aligned shelf bays into whole shelf runs: [{x0, y0, x1, y1, bays}] (axis-aligned). */
export function shelfRuns(bays) {
  const boxes = bays.map(bbox).map((b) => ({ ...b, vertical: b.y1 - b.y0 > b.x1 - b.x0 }));
  const key = (b) => (b.vertical ? `v${Math.round(b.x0 * 2)}:${Math.round(b.x1 * 2)}` : `h${Math.round(b.y0 * 2)}:${Math.round(b.y1 * 2)}`);
  const groups = new Map();
  for (const b of boxes) groups.set(key(b), [...(groups.get(key(b)) ?? []), b]);
  const runs = [];
  for (const [k, list] of [...groups.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    const v = k.startsWith('v');
    list.sort((a, b) => (v ? a.y0 - b.y0 : a.x0 - b.x0));
    let cur = null;
    for (const b of list) {
      const touches = cur && (v ? b.y0 - cur.y1 < 1.2 : b.x0 - cur.x1 < 1.2);
      if (touches) { cur.x1 = Math.max(cur.x1, b.x1); cur.y1 = Math.max(cur.y1, b.y1); cur.bays++; }
      else { cur = { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1, bays: 1 }; runs.push(cur); }
    }
  }
  return runs.map((r) => ({ x0: r1(r.x0), y0: r1(r.y0), x1: r1(r.x1), y1: r1(r.y1), bays: r.bays }));
}

function inside(poly, outline) {
  const b = bbox(poly);
  return outline.some((o) => { const ob = bbox(o); return b.x0 >= ob.x0 - 0.5 && b.x1 <= ob.x1 + 0.5 && b.y0 >= ob.y0 - 0.5 && b.y1 <= ob.y1 + 0.5; });
}

function floor(key) {
  const F = geom[key];
  const isEg = key === 'eg';
  const [[west, top], [east]] = F.slabPolys[0];
  // EG: reading room + lobby box; the two side wings were removed by the owner (v1 refinement).
  const outline = isEg
    ? [[[west, top], [east, top], [east, LOBBY.rear], [LOBBY.right, LOBBY.rear], [LOBBY.right, LOBBY.front], [LOBBY.left, LOBBY.front], [LOBBY.left, LOBBY.rear], [west, LOBBY.rear]]]
    : F.slabPolys;
  const rooms = isEg ? [[[west, top], [east, top], [east, LOBBY.rear], [west, LOBBY.rear]], [[LOBBY.left, LOBBY.rear], [LOBBY.right, LOBBY.rear], [LOBBY.right, LOBBY.front], [LOBBY.left, LOBBY.front]]] : F.slabPolys;
  // Keep source shelves only inside the approved outline (drops the removed EG wings).
  const keep = (p) => inside(p, isEg ? [rooms[0]] : F.slabPolys);
  return {
    key,
    short: isEg ? 'EG' : 'OG',
    name: isEg ? 'Ground floor' : 'Upper floor',
    sourceLabel: F.floor_label,
    places: F.places,             // exact ids, points, shape, bookable, furniture
    outline,                       // slab outline polygons (plan coordinates of this floor)
    atrium: F.atriumHole ?? null,  // OG only: opening over the EG centre
    stairs: (isEg ? egStairs() : ogStairs()).map(stairModel),
    doors: DOORS[key],
    rooms,                         // EG: [reading room, lobby]; OG: source slab polygons
    shelves: shelfBays(F.buildingPolysPath).filter(keep),
    lobbyFixtures: isEg ? LOBBY_FIXTURES : null,
    linesPath: F.buildingLinesPath, // thin interior lines (source); EG lines outside `rooms` belong to removed wings
    statue: isEg ? { cx: 524.1, cy: 373.1, r: 9.7 } : null, // round plinth in the EG source centre
  };
}

export const FLOORS = { eg: floor('eg'), og: floor('og') };

/* ---------- columns (schematic) ----------
 * The source has no column data. Photos show round concrete columns ringing the atrium, so 4
 * columns sit just outside the OG atrium corners (side midpoints would stand on desks), mapped onto
 * EG with REG so they align in the stack. Positions are schematic, not surveyed. */
function atriumColumns() {
  const a = bbox(FLOORS.og.atrium);
  const o = 6;
  const [x0, y0, x1, y1] = [a.x0 - o, a.y0 - o, a.x1 + o, a.y1 + o];
  return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
}
const ogColumns = atriumColumns();
export const COLUMNS = {
  og: ogColumns.map(([x, y]) => ({ x: r1(x), y: r1(y), r: 4.5 })),
  eg: ogColumns.map((p) => ogToEg(p)).map(([x, y]) => ({ x: r1(x), y: r1(y), r: r1(4.5 * REG.s) })),
};

export const SOURCE_COUNTS = {
  eg: { total: 206, bookable: 174, nonBookable: 32, boxes: 30 },
  og: { total: 298, bookable: 292, nonBookable: 6, boxes: 0 },
};

if (isMain(import.meta.url)) {
  const sum = (f) => ({ places: f.places.length, shelves: f.shelves.length, stairs: f.stairs.map((s) => `${s.id}:${s.open}:${r1(s.width)}x${r1(s.length)}`), doors: f.doors.length });
  console.log(JSON.stringify({ REG: { s: r2(REG.s * 1000) / 1000, tx: r1(REG.tx), ty: r1(REG.ty) }, eg: sum(FLOORS.eg), og: sum(FLOORS.og) }, null, 1));
}
