#!/usr/bin/env node
/** Flat plans (EG, OG) for the A09 map v2. Run: node docs/library-map-v2/build-flat.mjs
 * Static shapes are merged into one path per style (seats stay individual). No filters, masks or clip paths. */
import fs from 'node:fs';
import pathMod from 'node:path';
import { DIR, T, FONT, FLOORS, COLUMNS, DOORS, shade, seatCss, shelfRuns, bbox, r1, esc, isMain } from './lib.mjs';

const UNDER_STAIRS = new Set(['001-EG-A09', '002-EG-A09', '003-EG-A09', '004-EG-A09', '108-EG-A09', '109-EG-A09']);
import { ROOMS } from './rooms.mjs';

const WALL = 2.4;            // slab edge wall thickness
const SHADOW = [1.6, 2.0];   // light from the upper left: sides fall to the lower right
const f = r1;
const pts = (p) => p.map(([x, y]) => `${f(x)} ${f(y)}`).join('L');
const poly = (p) => `M${pts(p)}Z`;
const line = (p) => `M${pts(p)}`;
const move = (p, [dx, dy]) => p.map(([x, y]) => [x + dx, y + dy]);
const rectD = (x0, y0, x1, y1) => `M${f(x0)} ${f(y0)}H${f(x1)}V${f(y1)}H${f(x0)}Z`;
const circD = (cx, cy, r) => `M${f(cx - r)} ${f(cy)}a${f(r)} ${f(r)} 0 1 0 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 0 ${f(-2 * r)} 0Z`;
const path = (attrs, d) => (d ? `<path ${attrs} d="${d}"/>` : '');
const rrect = (cx, cy, w, h, r) => { const [x0, y0, x1, y1] = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2].map(f); return `M${x0 + r} ${y0}H${x1 - r}Q${x1} ${y0} ${x1} ${y0 + r}V${y1 - r}Q${x1} ${y1} ${x1 - r} ${y1}H${x0 + r}Q${x0} ${y1} ${x0} ${y1 - r}V${y0 + r}Q${x0} ${y0} ${x0 + r} ${y0}Z`; };

/* ---- geometry helpers ---- */
// convex polygon moved inward by `inset` (negative = outward); each edge offset, neighbours intersected
function insetPoly(P, inset) {
  const area = P.reduce((a, [x, y], i) => { const [x2, y2] = P[(i + 1) % P.length]; return a + x * y2 - x2 * y; }, 0);
  const sgn = area > 0 ? 1 : -1;
  const lines = P.map(([x, y], i) => { const [x2, y2] = P[(i + 1) % P.length]; const L = Math.hypot(x2 - x, y2 - y); const nx = (-(y2 - y) / L) * sgn; const ny = ((x2 - x) / L) * sgn; return { px: x + nx * inset, py: y + ny * inset, dx: x2 - x, dy: y2 - y }; });
  return lines.map((b, i) => { const a = lines[(i + lines.length - 1) % lines.length]; const den = a.dx * b.dy - a.dy * b.dx; const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / den; return [a.px + a.dx * t, a.py + a.dy * t]; });
}
// open polyline moved sideways by d (left of travel for d > 0), corners mitred
function offsetLine(p, d) {
  const seg = p.slice(1).map(([bx, by], i) => { const [ax, ay] = p[i]; const L = Math.hypot(bx - ax, by - ay); return { px: ax - ((by - ay) / L) * d, py: ay + ((bx - ax) / L) * d, dx: bx - ax, dy: by - ay }; });
  const out = [[seg[0].px, seg[0].py]];
  for (let i = 1; i < seg.length; i++) { const a = seg[i - 1]; const b = seg[i]; const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / (a.dx * b.dy - a.dy * b.dx); out.push([a.px + a.dx * t, a.py + a.dy * t]); }
  const z = seg[seg.length - 1];
  out.push([z.px + z.dx, z.py + z.dy]);
  return out;
}
// Sutherland-Hodgman: subject polygon clipped to a convex polygon
function clipConvex(S, C) {
  const s = Math.sign(C.reduce((a, [x, y], i) => { const [x2, y2] = C[(i + 1) % C.length]; return a + x * y2 - x2 * y; }, 0));
  let out = S;
  C.forEach((a, i) => {
    const b = C[(i + 1) % C.length];
    const side = (p) => s * ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]));
    const inp = out;
    out = [];
    inp.forEach((p, j) => {
      const q = inp[(j + 1) % inp.length];
      const [sp, sq] = [side(p), side(q)];
      if (sp >= 0) out.push(p);
      if ((sp >= 0) !== (sq >= 0)) { const t = sp / (sp - sq); out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]); }
    });
  });
  return out;
}

/* ---- walls: slab edge (cut at its doors) + room walls from rooms.mjs, all as rectangles ---- */
function outlineRects(outline, doors, t) {
  const rects = [];
  outline.forEach((a, i) => {
    const b = outline[(i + 1) % outline.length];
    const h = Math.abs(a[1] - b[1]) < 0.01;
    if (!h && Math.abs(a[0] - b[0]) >= 0.01) throw new Error('slab edge is not axis-aligned');
    const c = h ? a[1] : a[0];
    const lo = h ? Math.min(a[0], b[0]) : Math.min(a[1], b[1]);
    const hi = h ? Math.max(a[0], b[0]) : Math.max(a[1], b[1]);
    let spans = [[lo, hi]];
    for (const d of doors) {
      if ((d.axis === 'h') !== h || Math.abs((h ? d.y : d.x) - c) > 1.5) continue;
      const m = h ? d.x : d.y;
      const [c0, c1] = [m - d.width / 2, m + d.width / 2];
      spans = spans.flatMap(([s0, s1]) => (c1 <= s0 || c0 >= s1 ? [[s0, s1]] : [[s0, Math.max(s0, c0)], [Math.min(s1, c1), s1]].filter(([p, q]) => q - p > 0.4)));
    }
    for (const [s0, s1] of spans) { // ends that sit on a slab corner reach past it so the corner stays square
      const [p0, p1] = [s0 - (s0 === lo ? t / 2 : 0), s1 + (s1 === hi ? t / 2 : 0)];
      rects.push(h ? [p0, c - t / 2, p1, c + t / 2] : [c - t / 2, p0, c + t / 2, p1]);
    }
  });
  return rects;
}
const wallRect = (w) => (w.y0 === w.y1
  ? [Math.min(w.x0, w.x1), w.y0 - w.t / 2, Math.max(w.x0, w.x1), w.y0 + w.t / 2]
  : [w.x0 - w.t / 2, Math.min(w.y0, w.y1), w.x0 + w.t / 2, Math.max(w.y0, w.y1)]);
const rectsD = (list, g = 0) => list.map(([x0, y0, x1, y1]) => rectD(x0 - g, y0 - g, x1 + g, y1 + g)).join('');

/* ---- stairs: architect stair plans ---- */
const STEPS = 10;
// Emergency stair: same model as stairModel (u across, v from the entry), flights side by side, flight 0 climbs from the entry.
function escModel(e) {
  const v = e.axis === 'v';
  const across = v ? e.x1 - e.x0 : e.y1 - e.y0;
  const length = v ? e.y1 - e.y0 : e.x1 - e.x0;
  const toPlan = { n: (u, w) => [e.x1 - u, e.y1 - w], s: (u, w) => [e.x0 + u, e.y0 + w], e: (u, w) => [e.x0 + w, e.y1 - u], w: (u, w) => [e.x1 - w, e.y0 + u] }[e.up];
  const landing = f(length * 0.385);
  const run = length - landing;
  return { id: 'escape', width: across, length, steps: 7, toPlan, gap: 0, landingDepth: landing,
    flights: [{ u0: 0, u1: across / 2, v0: 0, v1: run }, { u0: across / 2, u1: across, v0: 0, v1: run }],
    landing: { u0: 0, u1: across, v0: run, v1: length },
    footprint: [toPlan(0, 0), toPlan(across, 0), toPlan(across, length), toPlan(0, length)] };
}

function stairInto(B, lab, S, mode) {
  const P = (u, v) => S.toPlan(u, v);
  const quad = (u0, u1, v0, v1) => [P(u0, v0), P(u1, v0), P(u1, v1), P(u0, v1)];
  const [fl0, fl1] = S.flights;
  const run = fl0.v1;
  const n = S.steps;
  const tread = (u0, u1, v) => line([P(u0, v), P(u1, v)]);
  const treads = (fl, vMin = 0, vMax = run) => { let d = ''; for (let i = 1; i < n; i++) { const v = (run * i) / n; if (v > vMin + 0.01 && v < vMax - 0.01) d += tread(fl.u0, fl.u1, v); } return d; };
  const uc = (fl) => (fl.u0 + fl.u1) / 2;
  const arrow = (u, v0, v1) => { const s = Math.sign(v1 - v0); return line([P(u, v0), P(u, v1)]) + line([P(u - 2.6, v1 - s * 3), P(u, v1), P(u + 2.6, v1 - s * 3)]); };
  const label = (text, u, v) => lab.push(`<text x="${f(P(u, v)[0])}" y="${f(P(u, v)[1])}" text-anchor="middle" dominant-baseline="central" font-size="5.6" letter-spacing=".2" fill="${T.ink2}" stroke="${T.stair[0]}" stroke-width="1.6" paint-order="stroke">${text}</text>`);
  const solid = (d, shadow = true) => { if (shadow) B.shadow += poly(move(d, [2, 2.6])); B.fill += poly(d); };
  if (mode === 'esc') {
    solid(S.footprint);
    B.tread += treads(fl0) + treads(fl1) + line([P(S.width / 2, 0), P(S.width / 2, run)]) + line([P(0, run), P(S.width, run)]);
    const [a, b, y] = [uc(fl0), uc(fl1), run + S.landingDepth / 2];
    B.walk += line([P(a, 3), P(a, y), P(b, y)]) + arrow(b, y, 5);
    return;
  }
  const g0 = fl0.u1;
  const g1 = fl1.u0;
  if (mode === 'eg') {
    // flight 0 is cut at 60 % of its run; the rest of it, the landing and flight 1 are dashed and see-through
    const cut = run * 0.6;
    solid(quad(0, g0, 0, cut));
    B.tread += treads(fl0, 0, cut);
    B.dash += poly(quad(0, g0, cut, run)) + treads(fl0, cut, run) + poly(quad(0, S.width, run, S.length)) + poly(quad(g1, S.width, 0, run)) + treads(fl1);
    B.walk += line([P(0, cut), P(g0 * 0.38, cut), P(g0 * 0.46, cut - 2.2), P(g0 * 0.54, cut + 2.2), P(g0 * 0.62, cut), P(g0, cut)]) + arrow(uc(fl0), 13, run - 2);
    B.rail2 += poly(insetPoly(S.footprint, 0.6)) + poly(insetPoly(S.footprint, -0.6));
    B.rail1 += line([P(g0, 0), P(g0, run)]) + line([P(g1, 0), P(g1, run)]);
    label('Up', uc(fl0), 5.5);
  } else {
    // upper floor: the stairwell is an opening. Flight 1 arrives solid; the rest is a void.
    B.void += poly([P(0, 0), P(g1, 0), P(g1, run), P(S.width, run), P(S.width, S.length), P(0, S.length)]);
    solid(quad(g1, S.width, 0, run), false); // flush with the floor: no shadow
    B.tread += treads(fl1);
    const rail = [P(g1, run), P(g1, 0), P(0, 0), P(0, S.length), P(S.width, S.length), P(S.width, 0)]; // open on the arrival side
    B.rail2 += line(offsetLine(rail, 0.6)) + line(offsetLine(rail, -0.6));
    B.walk += arrow(uc(fl1), 19, run - 2);
    label('Down', uc(fl1), 9.5);
  }
}

/* ---- doors: sliding, bi-parting ---- */
function doorD(d) {
  const w = d.width;
  const t = d.kind === 'entrance' ? 1.8 : 1.5; // panel thickness
  const len = w / 2;                          // each panel is half the opening
  const h = d.axis === 'h';
  const at = (a, b) => (h ? [d.x + a, d.y + b] : [d.x + b, d.y + a]); // a along the wall, b across
  const panel = (a0) => poly([at(a0, -t / 2), at(a0 + len, -t / 2), at(a0 + len, t / 2), at(a0, t / 2)]);
  const tuck = len * 0.7; // open: panels slid apart, mostly tucked into the wall each side of the clear opening
  return line([at(-w, 0), at(w, 0)]) + line([at(-w / 2, -2.2), at(-w / 2, 2.2)]) + line([at(w / 2, -2.2), at(w / 2, 2.2)]) + panel(-w / 2 - tuck) + panel(w / 2 - len + tuck);
}

export function buildFlat(key) {
  const F = FLOORS[key];
  const R = ROOMS[key];
  const id = `v2-${key}`;
  const isEg = key === 'eg';
  const doors = [...DOORS[key], ...R.doors];
  const out = [];
  const lab = [];

  out.push(`<defs><pattern id="${id}-hatch" width="2.6" height="2.6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="2.6" stroke="${T.seat.hatch}" stroke-width=".7"/></pattern></defs>`);

  // ---- slab: plain offset shapes instead of a drop shadow
  const ol = F.outline[0];
  out.push(path(`class="slab-shadow" fill="${T.shadow}"`, poly(move(ol, [4.6, 6.6]))));
  out.push(path(`class="slab-side" fill="${T.slab[2]}"`, poly(move(ol, [2.4, 3.2]))));
  out.push(path(`class="slab" id="${id}-slab" fill="${T.slab[0]}" stroke="${T.edge}" stroke-width=".8" stroke-linejoin="miter"`, poly(ol)));

  // ---- OG atrium: a void you look down into, under the glass railing (inset so desks stay on the gallery floor)
  if (F.atrium) {
    const AT = insetPoly(F.atrium, 4);
    out.push(path(`class="atrium" id="${id}-atrium" fill="${shade(T.slab[1], 0.12)}"`, poly(AT)));
    out.push(path(`fill="${T.slab[1]}"`, poly(clipConvex(AT, move(AT, [3.4, 4])))));
    out.push(path(`fill="none" stroke="${T.edge}" stroke-width="2.6" stroke-linejoin="miter"`, poly(AT)));
    out.push(path(`fill="${T.glassFill}" stroke="${T.glassStroke}" stroke-width="1.1" stroke-linejoin="miter"`, poly(AT)));
    out.push(path(`fill="none" stroke="${T.glassFrame}" stroke-width=".5" stroke-linejoin="miter" opacity=".55"`, poly(insetPoly(AT, 1.6))));
    out.push(path(`class="railing-posts" fill="${T.slab[0]}" stroke="${T.glassFrame}" stroke-width=".6"`, AT.map(([x, y]) => circD(x, y, 1.1)).join('')));
  }

  // ---- walls
  const solidWalls = [...outlineRects(ol, doors, WALL), ...R.walls.filter((w) => !w.glass).map(wallRect)];
  out.push(path(`class="walls-shadow" fill="${T.wall[2]}" opacity=".7" transform="translate(${SHADOW[0]} ${SHADOW[1]})"`, rectsD(solidWalls)));
  out.push(path(`class="walls-edge" fill="${T.edge}"`, rectsD(solidWalls, 0.5)));
  out.push(path(`class="walls" id="${id}-walls" fill="${T.wall[0]}"`, rectsD(solidWalls)));
  out.push(path(`class="glass-walls" fill="${T.glassFill}" stroke="${T.glassStroke}" stroke-width=".5"`, rectsD(R.walls.filter((w) => w.glass).map(wallRect))));

  // ---- lifts: shaft box with an X
  out.push(path(`class="lifts" fill="${T.fixture[0]}" stroke="${T.stairLine}" stroke-width=".6"`, R.lifts.map((l) => rectD(l.x0, l.y0, l.x1, l.y1) + line([[l.x0, l.y0], [l.x1, l.y1]]) + line([[l.x1, l.y0], [l.x0, l.y1]])).join('')));

  // ---- shelves
  const runs = shelfRuns(F.shelves);
  out.push(path(`fill="${T.shelf[2]}"`, runs.map((r) => rectD(r.x0 + 1.2, r.y0 + 1.5, r.x1 + 1.2, r.y1 + 1.5)).join('')));
  out.push(path(`class="shelves" id="${id}-shelves" fill="${T.shelf[0]}" stroke="${T.edge}" stroke-width=".45"`, runs.map((r) => rectD(r.x0, r.y0, r.x1, r.y1)).join('')));
  const ticks = runs.filter((r) => r.bays > 1).map((r) => {
    const v = r.y1 - r.y0 > r.x1 - r.x0;
    const len = v ? r.y1 - r.y0 : r.x1 - r.x0;
    let d = '';
    for (let i = 1; i < r.bays; i++) { const o = (len * i) / r.bays; d += v ? `M${r.x0} ${f(r.y0 + o)}H${r.x1}` : `M${f(r.x0 + o)} ${r.y0}V${r.y1}`; }
    return d;
  }).join('');
  out.push(path(`fill="none" stroke="${T.shelf[1]}" stroke-width=".4"`, ticks));

  function seatSvg(p) {
    const box = p.shape === 'box';
    const o = box ? [2.4, 3.0] : [1.4, 1.8];
    const pill = p.spot_id === '205-EG-A09' || p.spot_id === '206-EG-A09'; // source outlines are arrowheads; draw 12 x 6 pills
    const d = pill ? rrect(p.x, p.y, 12, 6, 1.4) : poly(p.points);
    return `<g class="seat" data-spot-id="${esc(p.spot_id)}" data-floor="${key}" data-bookable="${p.bookable}" data-shape="${esc(p.shape)}" data-furniture="${esc(p.furniture)}">`
      + `<path class="side-a" d="${pill ? rrect(p.x + o[0], p.y + o[1], 12, 6, 1.4) : poly(move(p.points, o))}"/><path class="top" d="${d}"/>`
      + (p.bookable ? '' : `<path class="hatch" d="${d}" fill="url(#${id}-hatch)" pointer-events="none"/>`)
      + '</g>';
  }
  const seatsUnder = F.places.filter((p) => UNDER_STAIRS.has(p.spot_id)).map(seatSvg).join('');

  // ---- stairs (solid part under the seats, dashed/see-through part and railings over them)
  const B = { shadow: '', fill: '', tread: '', void: '', dash: '', walk: '', rail1: '', rail2: '' };
  F.stairs.forEach((s) => stairInto(B, lab, s, isEg ? 'eg' : 'og'));
  R.escapes.forEach((e) => stairInto(B, lab, escModel(e), 'esc'));
  // Spots under the EG stairs (owner): drawn before the whole stair, so the solid lower flight covers them and they show through the see-through upper part.
  out.push(`<g class="seats seats-under" id="${id}-seats-under">${seatsUnder}</g>`);
  out.push(path(`class="stair-void" fill="${shade(T.slab[1], 0.17)}"`, B.void));
  out.push(path(`class="stair-shadow" fill="${T.stair[2]}"`, B.shadow));
  out.push(path(`class="stairs" id="${id}-stairs" fill="${T.stair[0]}" stroke="${T.stairLine}" stroke-width=".5" stroke-linejoin="miter"`, B.fill));
  out.push(path(`class="stair-treads" fill="none" stroke="${T.stairLine}" stroke-width=".45"`, B.tread));

  // ---- columns
  const cols = COLUMNS[key];
  out.push(path(`fill="${T.column[2]}"`, cols.map((c) => circD(c.x + 1.2, c.y + 1.5, c.r)).join('')));
  out.push(path(`class="columns" id="${id}-columns" fill="${T.column[0]}" stroke="${T.edge}" stroke-width=".6"`, cols.map((c) => circD(c.x, c.y, c.r)).join('')));
  out.push(path('fill="#fff" opacity=".55"', cols.map((c) => circD(c.x - c.r * 0.28, c.y - c.r * 0.28, c.r * 0.45)).join('')));

  // ---- fixtures, statue
  if (F.lobbyFixtures) {
    const fx = F.lobbyFixtures;
    const s = F.statue;
    out.push(path(`fill="${T.fixture[2]}"`, fx.rects.map(([x, y, w, h]) => rectD(x + 1.2, y + 1.5, x + w + 1.2, y + h + 1.5)).join('') + fx.circles.map(([x, y, r]) => circD(x + 1.2, y + 1.5, r)).join('') + circD(s.cx + 2, s.cy + 2.6, s.r)));
    out.push(path(`class="fixtures" id="${id}-fixtures" fill="${T.fixture[0]}" stroke="${T.edge}" stroke-width=".5"`, fx.rects.map(([x, y, w, h]) => rectD(x, y, x + w, y + h)).join('') + fx.circles.map(([x, y, r]) => circD(x, y, r)).join('')));
    out.push(path(`class="statue" id="${id}-statue" fill="${T.slab[0]}" stroke="${T.edge}" stroke-width=".7"`, circD(s.cx, s.cy, s.r)));
    out.push(path(`fill="${T.fixture[0]}" stroke="${T.edge}" stroke-width=".4"`, circD(s.cx, s.cy, s.r * 0.72)));
    out.push(path(`fill="${T.bronze[2]}"`, circD(s.cx + 0.9, s.cy + 1.1, s.r * 0.38)));
    out.push(path(`fill="${T.bronze[0]}"`, circD(s.cx, s.cy, s.r * 0.38)));
  }

  // ---- seats
  const seats = F.places.filter((p) => !UNDER_STAIRS.has(p.spot_id)).map(seatSvg);
  out.push(`<g class="seats" id="${id}-seats">${seats.join('')}</g>`);

  // ---- stairs, over the seats: dashed see-through part, glass railings, cut line and walking lines
  out.push(path(`class="stair-dashed" fill="none" stroke="${T.stairLine}" stroke-width=".5" stroke-dasharray="1.5 1.1"`, B.dash));
  out.push(path(`class="stair-rails" fill="none" stroke="${T.glassFrame}" stroke-width=".4" stroke-linejoin="miter"`, B.rail2));
  out.push(path(`fill="none" stroke="${T.glassFrame}" stroke-width=".6"`, B.rail1));
  out.push(path(`class="stair-walk" fill="none" stroke="${T.ink2}" stroke-width=".8" stroke-linecap="round" stroke-linejoin="round"`, B.walk));

  // ---- doors
  out.push(`<g class="doors" id="${id}-doors">${doors.map((d) => `<path class="door" id="${id}-${d.id}" data-door-id="${d.id}" data-kind="${d.kind}" fill="${T.glassFill}" stroke="${T.doorPanel}" stroke-width=".6" d="${doorD(d)}"/>`).join('')}</g>`);

  // ---- labels
  // Frame the floor tightly: outline bbox plus room for the north arrow (right) and entrance label (below).
  const fit = bbox(ol);
  const vb = [fit.x0 - 20, fit.y0 - 20, fit.x1 + 52, fit.y1 + 32].map(f);
  if (isEg) {
    const e = doors.find((d) => d.kind === 'entrance');
    lab.push(`<text x="${e.x}" y="${e.y + 17}" text-anchor="middle" font-size="9" letter-spacing=".3" fill="${T.ink2}">Entrance</text>`);
  }
  // north = plan +x (plan up = West)
  const [nx, ny] = [f(fit.x1 + 30), f(fit.y0 + 16)];
  lab.push(path(`fill="${T.slab[0]}" stroke="${T.edge}" stroke-width=".7"`, circD(nx, ny, 14)));
  lab.push(path(`fill="none" stroke="${T.ink2}" stroke-width="1.1" stroke-linecap="round" stroke-linejoin="round"`, `M${f(nx - 7)} ${ny}H${f(nx + 8)}M${f(nx + 3.5)} ${f(ny - 4)}L${f(nx + 8)} ${ny}L${f(nx + 3.5)} ${f(ny + 4)}`));
  lab.push(`<text x="${nx}" y="${f(ny - 18)}" text-anchor="middle" font-size="8" fill="${T.ink2}">N</text>`);
  out.push(`<g class="labels" id="${id}-labels" font-family="${esc(FONT)}">${lab.join('')}</g>`);

  const label = isEg ? 'Ground floor (EG) plan' : 'Upper floor (OG) plan';
  return `<svg id="${id}" class="v2-flat" data-floor="${key}" xmlns="http://www.w3.org/2000/svg" viewBox="${vb[0]} ${vb[1]} ${f(vb[2] - vb[0])} ${f(vb[3] - vb[1])}" role="img" aria-label="${label}">\n<style>\n${seatCss()}\n</style>\n${out.filter(Boolean).join('\n')}\n</svg>\n`;
}

if (isMain(import.meta.url)) {
  for (const k of ['eg', 'og']) {
    const svg = buildFlat(k);
    fs.writeFileSync(pathMod.join(DIR, `${k}.svg`), svg, 'utf8');
    console.log(`${k}.svg ${Math.round(Buffer.byteLength(svg) / 1024)} KB, ${(svg.match(/<[a-z]/g) ?? []).length} elements`);
  }
}
