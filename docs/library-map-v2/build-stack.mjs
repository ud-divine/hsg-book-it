#!/usr/bin/env node
/**
 * Library A09 map v2: 3D exploded stack (EG + OG), true axonometric projection computed in Node.
 * Pure ESM, zero dependencies, deterministic. Output: stack-eg.svg, stack-og.svg, stack-roof.svg (one <svg> per layer, moved by GPU transforms in the page) and stack.svg (all layers combined)
 */
import fs from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { T, FLOORS, COLUMNS, REG, ogToEg, shelfRuns, seatCss, r1, esc, FONT, isMain, DIR } from './lib.mjs';

/* ---------- camera ---------- */
const DEG = Math.PI / 180;
const TH = 28 * DEG;       // plan rotation
const PH = 47 * DEG;       // elevation
const G = 135;             // OG slab top above EG slab top
const sT = Math.sin(TH), cT = Math.cos(TH), sP = Math.sin(PH), cP = Math.cos(PH);
const CX = 514, CY = 386;
const SLAB = 6, WALL_H = 11, SHELF_H = 16, RAIL_H = 9;
const V = [-sT, cT]; // plan direction pointing at the viewer

let B = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
const ext = (x, y) => { B.x0 = Math.min(B.x0, x); B.y0 = Math.min(B.y0, y); B.x1 = Math.max(B.x1, x); B.y1 = Math.max(B.y1, y); };
const P = (x, y, z = 0) => {
  const dx = x - CX, dy = y - CY;
  const X = dx * cT + dy * sT;
  const Y = (-dx * sT + dy * cT) * sP - z * cP;
  ext(X, Y);
  return [X, Y];
};
const depthOf = (x, y) => -(x - CX) * sT + (y - CY) * cT;
const pd = (pts, close = true) => 'M' + pts.map((p) => `${r1(p[0])} ${r1(p[1])}`).join(' ') + (close ? 'Z' : '');

/* ---------- small geometry helpers ---------- */
const area = (ring) => ring.reduce((a, p, i) => { const q = ring[(i + 1) % ring.length]; return a + (p[0] * q[1] - q[0] * p[1]); }, 0) / 2;
const centroid = (pts) => [pts.reduce((a, p) => a + p[0], 0) / pts.length, pts.reduce((a, p) => a + p[1], 0) / pts.length];
function hull(pts) {
  const p = [...pts].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  if (p.length < 3) return p;
  const cr = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lo = [];
  for (const q of p) { while (lo.length >= 2 && cr(lo[lo.length - 2], lo[lo.length - 1], q) <= 0) lo.pop(); lo.push(q); }
  const up = [];
  for (const q of [...p].reverse()) { while (up.length >= 2 && cr(up[up.length - 2], up[up.length - 1], q) <= 0) up.pop(); up.push(q); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
function simplify(pts, eps) {
  const line = [...pts, pts[0]];
  const rec = (a, b) => {
    let mx = 0, mi = -1;
    const [x1, y1] = line[a], [x2, y2] = line[b];
    const L = Math.hypot(x2 - x1, y2 - y1) || 1;
    for (let i = a + 1; i < b; i++) {
      const d = Math.abs((x2 - x1) * (y1 - line[i][1]) - (x1 - line[i][0]) * (y2 - y1)) / L;
      if (d > mx) { mx = d; mi = i; }
    }
    return mx > eps ? [...rec(a, mi).slice(0, -1), ...rec(mi, b)] : [line[a], line[b]];
  };
  const out = rec(0, line.length - 1).slice(0, -1);
  return out.length >= 3 ? out : pts;
}
const rectRing = (x0, y0, x1, y1) => [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
const circRing = (cx, cy, r, n = 14) => Array.from({ length: n }, (_, i) => [cx + r * Math.cos((i / n) * 2 * Math.PI), cy + r * Math.sin((i / n) * 2 * Math.PI)]);

/* ---------- face emitters ---------- */
const beta = (na, nb, nz) => -0.5 * na + 0.25 * nb + 0.83 * nz;
const toneOf = (b) => (b >= 0.7 ? 0 : b >= 0.3 ? 1 : 2);

/** Visible side quads of an extruded ring. hole = ring bounds a void (solid lies outside). */
function ringSides(ring, z0, z1, hole = false) {
  const A = area(ring);
  const out = [];
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    const dx = q[0] - p[0], dy = q[1] - p[1];
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    let nx = dy / len, ny = -dx / len;
    if (A < 0) { nx = -nx; ny = -ny; }
    if (hole) { nx = -nx; ny = -ny; }
    const nb = -nx * sT + ny * cT;
    if (nb <= 1e-3) continue;
    const na = nx * cT + ny * sT;
    out.push({ tone: beta(na, nb, 0) > 0.3 ? 1 : 2, quad: [P(p[0], p[1], z1), P(q[0], q[1], z1), P(q[0], q[1], z0), P(p[0], p[1], z0)], d: depthOf((p[0] + q[0]) / 2, (p[1] + q[1]) / 2) });
  }
  return out;
}
/** Extruded prism(s). rings: [{pts, hole}]. Returns path elements (sides by tone, then top). */
function emitPrism(rings, z0, z1, cls, topExtra = '') {
  const bySide = { 1: [], 2: [] };
  for (const r of rings) for (const f of ringSides(r.pts, z0, z1, r.hole)) bySide[f.tone].push(pd(f.quad));
  let s = '';
  for (const t of [2, 1]) if (bySide[t].length) s += `<path class="${cls}${t}" d="${bySide[t].join('')}"/>`;
  s += `<path class="${cls}0" d="${rings.map((r) => pd(r.pts.map((p) => P(p[0], p[1], z1)))).join('')}${topExtra}"/>`;
  return s;
}
const prism = (ring, z0, z1, cls, topExtra) => emitPrism([{ pts: ring }], z0, z1, cls, topExtra);

/** Convex polyhedron from 3D verts and faces (index lists). */
function solid(verts, faces, cls) {
  const cen = verts.reduce((a, v) => [a[0] + v[0], a[1] + v[1], a[2] + v[2]], [0, 0, 0]).map((c) => c / verts.length);
  const byTone = [[], [], []];
  for (const f of faces) {
    const pts = f.map((i) => verts[i]);
    let n = [0, 0, 0];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      n = [n[0] + (a[1] - b[1]) * (a[2] + b[2]), n[1] + (a[2] - b[2]) * (a[0] + b[0]), n[2] + (a[0] - b[0]) * (a[1] + b[1])];
    }
    const fc = pts.reduce((a, v) => [a[0] + v[0], a[1] + v[1], a[2] + v[2]], [0, 0, 0]).map((c) => c / pts.length);
    if (n[0] * (fc[0] - cen[0]) + n[1] * (fc[1] - cen[1]) + n[2] * (fc[2] - cen[2]) < 0) n = n.map((c) => -c);
    const l = Math.hypot(...n) || 1;
    n = n.map((c) => c / l);
    const nb = -n[0] * sT + n[1] * cT;
    if (nb * cP + n[2] * sP <= 1e-4) continue;
    const na = n[0] * cT + n[1] * sT;
    byTone[toneOf(beta(na, nb, n[2]))].push(pd(pts.map((p) => P(p[0], p[1], p[2]))));
  }
  let s = '';
  for (const t of [2, 1, 0]) if (byTone[t].length) s += `<path class="${cls}${t}" d="${byTone[t].join('')}"/>`;
  return s;
}
/** Extrude a convex (v, z) profile along u in [u0, u1] of a stair frame. */
function extrudeProfile(toPlan, prof, u0, u1) {
  const verts = [];
  for (const [v, z] of prof) { verts.push([...toPlan(u0, v), z]); }
  for (const [v, z] of prof) { verts.push([...toPlan(u1, v), z]); }
  const n = prof.length;
  const faces = [Array.from({ length: n }, (_, i) => i), Array.from({ length: n }, (_, i) => n + i)];
  for (let i = 0; i < n; i++) faces.push([i, (i + 1) % n, n + ((i + 1) % n), n + i]);
  return { verts, faces };
}

/** Vertical glass panel between plan points p, q from z to z+h (with per-end heights). */
function glassPanel(p, q, za, zb, h, posts = true) {
  const a0 = P(p[0], p[1], za), a1 = P(p[0], p[1], za + h), b0 = P(q[0], q[1], zb), b1 = P(q[0], q[1], zb + h);
  let s = `<path class="gp" d="${pd([a0, b0, b1, a1])}"/><path class="rail" d="${pd([a1, b1], false)}"/>`;
  if (posts) s += `<path class="post" d="${pd([a0, a1], false)}${pd([b0, b1], false)}"/>`;
  return s;
}

/* ---------- pieces + painter ordering ---------- */
const mk = (svg, ring, z0, z1) => {
  const foot = hull(ring);
  const sb = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  for (const p of foot) for (const z of [z0, z1]) {
    const [X, Y] = P(p[0], p[1], z);
    sb.x0 = Math.min(sb.x0, X); sb.x1 = Math.max(sb.x1, X); sb.y0 = Math.min(sb.y0, Y); sb.y1 = Math.max(sb.y1, Y);
  }
  const axes = [];
  for (let i = 0; i < foot.length; i++) {
    const p = foot[i], q = foot[(i + 1) % foot.length];
    const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
    axes.push([(q[1] - p[1]) / l, -(q[0] - p[0]) / l]);
  }
  const c = centroid(foot);
  return { svg, foot, sb, axes, key: depthOf(c[0], c[1]) };
};
const proj = (foot, n) => { let lo = Infinity, hi = -Infinity; for (const p of foot) { const d = p[0] * n[0] + p[1] * n[1]; if (d < lo) lo = d; if (d > hi) hi = d; } return [lo, hi]; };
/** Negative: A is drawn before B (B nearer). */
function rel(A, B) {
  for (const n of [...A.axes, ...B.axes]) {
    const dir = n[0] * V[0] + n[1] * V[1];
    if (Math.abs(dir) < 0.03) continue;
    const [a0, a1] = proj(A.foot, n), [b0, b1] = proj(B.foot, n);
    if (a1 <= b0 + 0.05) return dir > 0 ? -1 : 1;
    if (b1 <= a0 + 0.05) return dir > 0 ? 1 : -1;
  }
  return A.key === B.key ? 0 : A.key < B.key ? -1 : 1;
}
function order(ps) {
  const n = ps.length;
  const pre = Array.from({ length: n }, () => []);
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const a = ps[i].sb, b = ps[j].sb;
      if (a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0) continue;
      const r = rel(ps[i], ps[j]);
      if (r < 0) pre[j].push(i); else if (r > 0) pre[i].push(j);
    }
  }
  const idx = ps.map((_, i) => i).sort((a, b) => ps[a].key - ps[b].key || a - b);
  const seen = new Uint8Array(n);
  const out = [];
  const visit = (i) => {
    if (seen[i]) return;
    seen[i] = 1;
    for (const p of pre[i].sort((a, b) => ps[a].key - ps[b].key)) visit(p);
    out.push(ps[i].svg);
  };
  for (const i of idx) visit(i);
  return out;
}

/* ---------- cylinders / statue ---------- */
function cyl(cx, cy, r, z0, z1, cls, bodyFill) {
  const [x, yt] = P(cx, cy, z1), [, yb] = P(cx, cy, z0);
  const ry = r * sP;
  const body = `M${r1(x - r)} ${r1(yt)}L${r1(x - r)} ${r1(yb)}A${r1(r)} ${r1(ry)} 0 0 0 ${r1(x + r)} ${r1(yb)}L${r1(x + r)} ${r1(yt)}Z`;
  ext(x - r, yt - ry); ext(x + r, yb + ry);
  return `<path class="${cls}b" fill="${bodyFill}" d="${body}"/><ellipse class="${cls}0" cx="${r1(x)}" cy="${r1(yt)}" rx="${r1(r)}" ry="${r1(ry)}"/>`;
}
function statue(s) {
  const base = 4;
  let out = cyl(s.cx, s.cy, s.r, 0, base, 'd', 'url(#v2-stack-eg-fix)');
  const prof = [[0, 3.8], [1.5, 3.1], [9, 2.0], [12.5, 2.9], [15.5, 2.6], [17, 1.1], [18, 1.0]];
  const L = [], R = [];
  for (const [dz, r] of prof) { const [x, y] = P(s.cx, s.cy, base + dz); L.push([x - r, y]); R.push([x + r, y]); }
  out += `<path class="br" fill="url(#v2-stack-eg-bronze)" d="${pd([...L, ...R.reverse()])}"/>`;
  const [hx, hy] = P(s.cx, s.cy, base + 20.2);
  out += `<ellipse class="br" fill="url(#v2-stack-eg-bronze)" cx="${r1(hx)}" cy="${r1(hy)}" rx="2.3" ry="2.3"/>`;
  ext(hx - 3, hy - 3);
  return out;
}

/* ---------- stairs ---------- */
function stairGroups(S) {
  const { width: W, length: L, landingDepth: ld, toPlan, steps: n } = S;
  const Lf = L - ld, dv = Lf / n, r = (G / 2) / n;
  const [f0, f1] = S.flights;
  const half = f0.u1;
  const Wp = toPlan;
  const quad = (u0, u1, v0, v1) => [Wp(u0, v0), Wp(u1, v0), Wp(u1, v1), Wp(u0, v1)];
  const foot = S.footprint;
  const zl0 = (v) => r * (1 + v / dv) + 2;
  const zl1 = (v) => G / 2 + r * (1 + (Lf - v) / dv) + 2;

  const link = [];
  const add = (arr, ring, z0, z1, cls = 'f') => arr.push(mk(prism(ring, z0, z1, cls), ring, z0, z1));
  const addSolid = (arr, s, ring, z0, z1) => arr.push(mk(s, ring, z0, z1));
  for (let k = 0; k < n; k++) add(link, quad(f0.u0, f0.u1, k * dv, (k + 1) * dv), 0, (k + 1) * r);
  for (let j = 0; j < n; j++) {
    const top = G / 2 + (j + 1) * r;
    add(link, quad(f1.u0, f1.u1, Lf - (j + 1) * dv, Lf - j * dv), top - 11, top);
  }
  add(link, quad(0, W, Lf, L), G / 2 - 10, G / 2);
  add(link, quad(0, 4, L - 4, L), 0, G / 2 - 10);
  add(link, quad(W - 4, W, L - 4, L), 0, G / 2 - 10);
  add(link, quad(f0.u1, f1.u0, Lf, L), 0, G / 2 - 10);
  // stringers
  const t = 1.5;
  const strg0 = [[0, 0], [Lf, 0], [Lf, zl0(Lf)], [0, zl0(0)]];
  const vc = Lf - dv * (n - 1 - 2 / r);
  const strg1 = [[0, zl1(0) - 22], [Lf, zl1(Lf) - 22], [Lf, zl1(Lf)], [vc, G], [0, G]];
  for (const [prof, ua, ub, fl] of [[strg0, f0.u0, f0.u0 + t, 0], [strg0, f0.u1 - t, f0.u1, 0], [strg1, f1.u0, f1.u0 + t, 1], [strg1, f1.u1 - t, f1.u1, 1]]) {
    const { verts, faces } = extrudeProfile(Wp, prof, ua, ub);
    addSolid(link, solid(verts, faces, 'f'), quad(ua, ub, 0, Lf), fl ? G / 2 - 12 : 0, fl ? G : G / 2 + 10);
  }
  // railings on flights (top of rail stays below the OG floor)
  const rail = (arr, u, va, vb, za, zb, z0, z1) => {
    const p = Wp(u, va), q = Wp(u, vb);
    const lo = Math.min(za, zb);
    arr.push(mk(glassPanel(p, q, za, zb, RAIL_H), [p, q, [p[0] + 0.5, p[1] + 0.5], [q[0] + 0.5, q[1] + 0.5]], lo, Math.max(za, zb) + RAIL_H));
  };
  for (const u of [f0.u0 + t / 2, f0.u1 - t / 2]) {
    for (let k = 0; k < n; k++) rail(link, u, k * dv, (k + 1) * dv, zl0(k * dv), zl0((k + 1) * dv));
  }
  for (const u of [f1.u0 + t / 2, f1.u1 - t / 2]) {
    for (let k = 0; k < n; k++) {
      const va = k * dv, vb = (k + 1) * dv;
      if (Math.max(zl1(va), zl1(vb)) + RAIL_H > G - 1) continue;
      rail(link, u, va, vb, zl1(va), zl1(vb));
    }
  }
  const lz = G / 2;
  const flat = (u0, v0, u1, v1) => {
    const len = Math.hypot(...[Wp(u0, v0), Wp(u1, v1)].reduce((a, p, i) => (i ? [p[0] - a[0], p[1] - a[1]] : p)));
    const m = Math.max(1, Math.ceil(len / 26));
    for (let i = 0; i < m; i++) {
      const p = Wp(u0 + ((u1 - u0) * i) / m, v0 + ((v1 - v0) * i) / m), q = Wp(u0 + ((u1 - u0) * (i + 1)) / m, v0 + ((v1 - v0) * (i + 1)) / m);
      link.push(mk(glassPanel(p, q, lz, lz, RAIL_H), [p, q, [p[0] + 0.5, p[1] + 0.5], [q[0] + 0.5, q[1] + 0.5]], lz, lz + RAIL_H));
    }
  };
  flat(t / 2, Lf, t / 2, L - 0.7);
  flat(t / 2, L - 0.7, W - t / 2, L - 0.7);
  flat(W - t / 2, L - 0.7, W - t / 2, Lf);
  flat(f0.u1 - t / 2, Lf, f1.u0 + t / 2, Lf);

  return { link: mk(`<g class="stair-link">${order(link).join('')}</g>`, foot, 0, G) };
}

/** Stairwell glass railing on the OG slab: every hole edge except the arrival side of flight 1. */
function stairwellRails(S, zb) {
  const { width: W, length: L, toPlan } = S;
  const half = S.flights[0].u1, gap = S.gap;
  const out = [];
  const seg = (u0, v0, u1, v1) => {
    const a = toPlan(u0, v0), b = toPlan(u1, v1);
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const m = Math.max(1, Math.ceil(len / 22));
    for (let i = 0; i < m; i++) {
      const p = [a[0] + ((b[0] - a[0]) * i) / m, a[1] + ((b[1] - a[1]) * i) / m], q = [a[0] + ((b[0] - a[0]) * (i + 1)) / m, a[1] + ((b[1] - a[1]) * (i + 1)) / m];
      out.push(mk(glassPanel(p, q, zb, zb, RAIL_H), [p, q, [p[0] + 0.5, p[1] + 0.5], [q[0] + 0.5, q[1] + 0.5]], zb, zb + RAIL_H));
    }
  };
  seg(0, 0, 0, L);
  seg(0, L, W, L);
  seg(W, L, W, 0);
  seg(0, 0, half + gap, 0);
  return out;
}

/* ---------- main build ---------- */

/* ---------- output tidy: unwrap plain <g>, merge adjacent same-attribute paths ---------- */
const KEEP_G = /class="(?:seat|stair-link|glass-roof)[ "]/;
const NO_MERGE = /class="(?:gp|g[0-2]|gl[0-2]|a0)"/; // translucent or even-odd fills must not be unioned
function tidy(svg) {
  const out = [], gs = [];
  let pend = null, inSeat = 0;
  const flush = () => { if (pend) { out.push(`<path${pend.key} d="${pend.d}"/>`); pend = null; } };
  for (const [tok, close, name, attrs] of svg.matchAll(/<(\/?)([a-z]+)([^>]*?)\/?>/g)) {
    if (name === 'g') {
      if (close) { const k = gs.pop(); if (k) { flush(); out.push(tok); if (k === 2) inSeat--; } continue; }
      const keep = KEEP_G.test(attrs);
      gs.push(keep ? (/class="seat[ "]/.test(attrs) ? 2 : 1) : 0);
      if (keep) { flush(); out.push(tok); if (gs[gs.length - 1] === 2) inSeat++; }
      continue;
    }
    const dm = name === 'path' && /^(.*?) d="([^"]*)"(.*)$/.exec(attrs);
    if (!dm || inSeat || NO_MERGE.test(attrs)) { flush(); out.push(tok); continue; }
    const key = dm[1] + dm[3];
    if (pend && pend.key === key) pend.d += dm[2]; else { flush(); pend = { key, d: dm[2] }; }
  }
  flush();
  return out.join('');
}

/* ---------- main build ---------- */
// Non-bookable spots that sit in a stair footprint: EG ones are under the stairs (drawn beneath them), OG ones over the stairwell void (hidden).
const UNDER_STAIRS_EG = new Set(['001', '002', '003', '004', '108', '109'].map((n) => `${n}-EG-A09`));
const HIDDEN_OG = new Set(['276', '277', '394'].map((n) => `${n}-OG-A09`));
const ROOMS = (await import('./rooms.mjs').catch(() => null))?.ROOMS ?? null;

/** CSS-order affine (X = a*x + c*y + e, Y = b*x + d*y + f): flat-plan coords of a floor -> stack units on its slab top. */
function planMatrix(k) {
  const s = k === 'og' ? REG.s : 1, tx = k === 'og' ? REG.tx : 0, ty = k === 'og' ? REG.ty : 0, z = k === 'og' ? G : 0;
  const m = [s * cT, -s * sT * sP, s * sT, s * cT * sP,
    cT * (tx - CX) + sT * (ty - CY), sP * (-sT * (tx - CX) + cT * (ty - CY)) - z * cP].map((n) => Math.round(n * 1e6) / 1e6);
  const keep = { ...B };
  for (const p of FLOORS[k].outline[0].slice(0, 3)) {
    const [X, Y] = P(...(k === 'og' ? ogToEg(p) : p), z);
    assert.ok(Math.abs(m[0] * p[0] + m[2] * p[1] + m[4] - X) < 0.01 && Math.abs(m[1] * p[0] + m[3] * p[1] + m[5] - Y) < 0.01, `planToStack ${k} mismatch`);
  }
  B = keep;
  return m;
}

function compose() {
  B = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const eg = FLOORS.eg, og = FLOORS.og;
  const toEg = (floor) => (floor === 'eg' ? (p) => p : ogToEg);
  const layers = { eg: [], og: [] };
  const under = [];     // EG spots beneath the stairs: drawn before (under) everything that is ordered
  const staticSvg = { eg: '', og: '' };
  const holesEg = eg.stairs.map((s) => s.footprint);

  const outlines = { eg: eg.outline.map((r) => r), og: og.outline.map((r) => r.map(ogToEg)) };
  const atrium = og.atrium.map(ogToEg);

  const slabRings = (k) => {
    const rings = [{ pts: outlines[k][0] }];
    if (k === 'og') { rings.push({ pts: atrium, hole: true }); for (const f of holesEg) rings.push({ pts: f, hole: true }); }
    return rings;
  };
  const slabSvg = (k) => emitPrism(slabRings(k), (k === 'og' ? G : 0) - SLAB, k === 'og' ? G : 0, 'a');

  for (const k of ['eg', 'og']) {
    const F = FLOORS[k];
    const f = toEg(k);
    const zb = k === 'og' ? G : 0;
    const out = layers[k];
    const sc = k === 'og' ? REG.s : 1;

    /* walls + doors */
    const addWall = (rr, cls = 'b') => out.push(mk(`<g class="wall">${prism(rr, zb, zb + WALL_H, cls)}</g>`, rr, zb, zb + WALL_H));
    const room = ROOMS?.[k]; // walls, lifts, escape stairs and extra doors shared with the flat plans
    const doors = [...F.doors, ...(room?.doors ?? [])].map((d) => { const [x, y] = f([d.x, d.y]); return { ...d, x, y, w: d.width * sc, used: false }; });
    const wallEdges = [];
    const ring = outlines[k][0];
    const A = area(ring);
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
      let nx = (q[1] - p[1]) / l, ny = -(q[0] - p[0]) / l;
      if (A < 0) { nx = -nx; ny = -ny; }
      wallEdges.push({ p, q, nx, ny });
    }
    if (k === 'eg' && !room) wallEdges.push({ p: [246, 570 - 1.2], q: [644, 570 - 1.2], nx: 0, ny: -1, inner: true });
    const t = 2.4;
    for (const e of wallEdges) {
      const horiz = Math.abs(e.p[1] - e.q[1]) < 1e-6;
      const c = horiz ? e.p[1] + (e.inner ? 1.2 : 0) : e.p[0];
      const s0 = Math.min(horiz ? e.p[0] : e.p[1], horiz ? e.q[0] : e.q[1]);
      const s1 = Math.max(horiz ? e.p[0] : e.p[1], horiz ? e.q[0] : e.q[1]);
      const gaps = [];
      for (const d of doors) {
        if ((d.axis === 'h') !== horiz) continue;
        const dc = horiz ? d.y : d.x, ds = horiz ? d.x : d.y;
        if (Math.abs(dc - c) > 6 || ds < s0 - d.w / 2 || ds > s1 + d.w / 2) continue;
        d.used = true; d.snap = c;
        gaps.push([ds - d.w / 2, ds + d.w / 2]);
      }
      gaps.sort((a, b) => a[0] - b[0]);
      const spans = [];
      let cur = s0;
      for (const g of gaps) { if (g[0] > cur) spans.push([cur, g[0]]); cur = Math.max(cur, g[1]); }
      if (cur < s1) spans.push([cur, s1]);
      for (const [a0, a1] of spans) {
        const m = Math.max(1, Math.ceil((a1 - a0) / 44));
        for (let i = 0; i < m; i++) {
          const u0 = a0 + ((a1 - a0) * i) / m, u1 = a0 + ((a1 - a0) * (i + 1)) / m;
          // outline walls sit inside the slab edge; the inner wall is centred on its line
          addWall(e.inner ? rectRing(u0, c - 1.2, u1, c + 1.2) : horiz
            ? rectRing(u0, e.ny > 0 ? c - t : c, u1, e.ny > 0 ? c : c + t)
            : rectRing(e.nx > 0 ? c - t : c, u0, e.nx > 0 ? c : c + t, u1));
        }
      }
    }

    /* room walls (centre lines with thickness; glass ones in glass tones), lifts, escape stairs */
    for (const w of room?.walls ?? []) {
      const horiz = w.y0 === w.y1, hw = w.t / 2;
      const [a0, a1] = horiz ? [w.x0, w.x1] : [w.y0, w.y1];
      const m = Math.max(1, Math.ceil((a1 - a0) / 44));
      for (let i = 0; i < m; i++) {
        const u0 = a0 + ((a1 - a0) * i) / m, u1 = a0 + ((a1 - a0) * (i + 1)) / m;
        const rr = (horiz ? rectRing(u0, w.y0 - hw, u1, w.y0 + hw) : rectRing(w.x0 - hw, u0, w.x0 + hw, u1)).map(f);
        if (!w.glass) { addWall(rr); continue; }
        const p = f(horiz ? [u0, w.y0] : [w.x0, u0]), q = f(horiz ? [u1, w.y0] : [w.x0, u1]);
        out.push(mk(`<g class="wall">${glassPanel(p, q, zb, zb, WALL_H)}</g>`, rr, zb, zb + WALL_H));
      }
    }
    for (const L of room?.lifts ?? []) {
      const rr = rectRing(L.x0, L.y0, L.x1, L.y1).map(f);
      const top = rr.map((q) => P(q[0], q[1], zb + WALL_H));
      out.push(mk(`<g class="lift">${prism(rr, zb, zb + WALL_H, 'h')}<path class="lx" d="${pd([top[0], top[2]], false)}${pd([top[1], top[3]], false)}"/></g>`, rr, zb, zb + WALL_H));
    }
    for (const E of room?.escapes ?? []) { // flat tread lines: treads across each flight, a divider between flights
      const vert = E.axis === 'v';
      const len = vert ? E.y1 - E.y0 : E.x1 - E.x0, wid = vert ? E.x1 - E.x0 : E.y1 - E.y0;
      const at = (u, v) => P(...f(vert ? [E.x0 + v, E.y0 + u] : [E.x0 + u, E.y0 + v]), zb + 0.15);
      const n = Math.max(2, Math.round(len / 3.5));
      let d = '';
      for (let fl = 0; fl < E.flights; fl++) for (let i = 1; i < n; i++) d += pd([at((i * len) / n, (fl * wid) / E.flights), at((i * len) / n, ((fl + 1) * wid) / E.flights)], false);
      for (let fl = 1; fl < E.flights; fl++) d += pd([at(0, (fl * wid) / E.flights), at(len, (fl * wid) / E.flights)], false);
      // arrow along flight 1 (up = n/s/e/w: -y/+y/+x/-x)
      const dir = { n: -1, s: 1, e: 1, w: -1 }[E.up] ?? -1;
      const mid = wid / E.flights / 2, a0 = dir > 0 ? len * 0.3 : len * 0.7, a1 = dir > 0 ? len * 0.7 : len * 0.3, hd = Math.sign(a1 - a0) * -3;
      d += pd([at(a0, mid), at(a1, mid)], false) + pd([at(a1 + hd, mid - 2), at(a1, mid), at(a1 + hd, mid + 2)], false);
      const rr = rectRing(E.x0, E.y0, E.x1, E.y1).map(f);
      out.push(mk(`<path class="tl" d="${d}"/>`, rr, zb, zb + 0.3));
    }

    /* doors */
    const addDoor = (d) => {
      const horiz = d.axis === 'h';
      const c = d.used ? d.snap : (horiz ? d.y : d.x);
      const s = horiz ? d.x : d.y;
      const w = d.w;
      const pw = w * 0.36;
      const at = (a, b) => (horiz ? [a, b] : [b, a]);
      let svg = '';
      const trk = [];
      for (const off of [-0.9, 0.9]) trk.push(pd([P(...at(s - w / 2, c + off), zb + 0.1), P(...at(s + w / 2, c + off), zb + 0.1)], false));
      svg += `<path class="trk" d="${trk.join('')}"/>`;
      const panels = [];
      for (const [a0, a1, off] of [[s - w / 2, s - w / 2 + pw, -0.9], [s + w / 2 - pw, s + w / 2, 0.9]]) {
        panels.push(horiz ? rectRing(a0, c + off - 0.45, a1, c + off + 0.45) : rectRing(c + off - 0.45, a0, c + off + 0.45, a1));
      }
      const tmp = panels.map((rr) => ({ rr, k: depthOf(...centroid(rr)) })).sort((a, b) => a.k - b.k);
      for (const pnl of tmp) svg += prism(pnl.rr, zb + 0.4, zb + 10, 'g');
      const foot = horiz ? rectRing(s - w / 2, c - 1.5, s + w / 2, c + 1.5) : rectRing(c - 1.5, s - w / 2, c + 1.5, s + w / 2);
      out.push(mk(`<g class="door" data-door="${esc(d.id)}">${svg}</g>`, foot, zb, zb + 10));
    };
    for (const d of doors) addDoor(d);

    /* shelves: one prism per whole run; bay joints are open subpaths in the top path (stroke only) */
    for (const run of shelfRuns(F.shelves)) {
      const { x0, y0, x1, y1 } = run;
      const vertical = y1 - y0 > x1 - x0;
      const m = Math.max(1, run.bays);
      const rr = rectRing(x0, y0, x1, y1).map(f);
      let d = '';
      for (let i = 1; i < m; i++) {
        const a = vertical ? [x0, y0 + ((y1 - y0) * i) / m] : [x0 + ((x1 - x0) * i) / m, y0];
        const b = vertical ? [x1, a[1]] : [a[0], y1];
        d += pd([P(...f(a), zb + SHELF_H), P(...f(b), zb + SHELF_H)], false);
      }
      out.push(mk(`<g class="shelf">${prism(rr, zb, zb + SHELF_H, 'c', d)}</g>`, rr, zb, zb + SHELF_H));
    }

    /* seats */
    for (const p of F.places) {
      let pts = p.points.map(f);
      if (pts.length > 16) pts = simplify(pts, 0.7);
      const h = p.shape === 'box' ? 12 : p.shape === 'nonbookable' ? 4 : 4.5;
      const sides = ringSides(pts, zb, zb + h);
      const a = sides.filter((s) => s.tone === 1).map((s) => pd(s.quad)).join('');
      const b = sides.filter((s) => s.tone === 2).map((s) => pd(s.quad)).join('');
      const top = pd(pts.map((q) => P(q[0], q[1], zb + h)));
      const hide = HIDDEN_OG.has(p.spot_id); // in the OG stairwell void
      const beneath = UNDER_STAIRS_EG.has(p.spot_id);
      const svg = `<g class="seat"${hide ? ' visibility="hidden"' : ''} data-spot-id="${esc(p.spot_id)}" data-floor="${k}" data-bookable="${p.bookable ? 'true' : 'false'}" data-shape="${esc(p.shape)}">`
        + (b ? `<path class="side-b" d="${b}"/>` : '') + (a ? `<path class="side-a" d="${a}"/>` : '')
        + `<path class="top" d="${top}"/>` + (p.bookable ? '' : `<path class="hatch" fill="url(#v2-stack-${k}-hatch)" d="${top}"/>`) + '</g>';
      (beneath ? under : out).push(mk(svg, pts, zb, zb + h));
    }

    /* columns */
    for (const c of COLUMNS.eg) {
      out.push(mk(`<g class="column">${cyl(c.x, c.y, c.r, zb, zb + 26, 'e', `url(#v2-stack-${k}-col)`)}</g>`, circRing(c.x, c.y, c.r, 12), zb, zb + 26));
    }

    if (k === 'eg') {
      for (const [x, y, w, h] of eg.lobbyFixtures.rects) {
        const rr = rectRing(x, y, x + w, y + h);
        const hh = w > 20 || h > 30 ? 6 : 4.5;
        out.push(mk(`<g class="fixture">${prism(rr, 0, hh, 'd')}</g>`, rr, 0, hh));
      }
      for (const [x, y, r] of eg.lobbyFixtures.circles) {
        out.push(mk(`<g class="fixture">${cyl(x, y, r, 0, 5, 'd', 'url(#v2-stack-eg-fix)')}</g>`, circRing(x, y, r, 10), 0, 5));
      }
      out.push(mk(`<g class="statue">${statue(eg.statue)}</g>`, circRing(eg.statue.cx, eg.statue.cy, eg.statue.r, 14), 0, 30));
      for (const S of eg.stairs) out.push(stairGroups(S).link);
    } else {
      /* glass gallery railing around the atrium */
      for (let i = 0; i < atrium.length; i++) {
        const a = atrium[i], b = atrium[(i + 1) % atrium.length];
        const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
        const m = Math.max(1, Math.ceil(len / 22));
        for (let j = 0; j < m; j++) {
          const p = [a[0] + ((b[0] - a[0]) * j) / m, a[1] + ((b[1] - a[1]) * j) / m], q = [a[0] + ((b[0] - a[0]) * (j + 1)) / m, a[1] + ((b[1] - a[1]) * (j + 1)) / m];
          out.push(mk(glassPanel(p, q, G, G, RAIL_H), [p, q, [p[0] + 0.5, p[1] + 0.5], [q[0] + 0.5, q[1] + 0.5]], G, G + RAIL_H));
        }
      }
      for (const S of eg.stairs) out.push(...stairwellRails(S, G));
    }
    staticSvg[k] = slabSvg(k);
  }

  /* roof: glass pyramid one storey above the OG slab, on a thin frame, with hairline guides down to the atrium */
  const ZR = 2 * G;
  const [ax0, ay0, ax1, ay1] = atriumBox(atrium);
  const corners = [[ax0, ay0], [ax1, ay0], [ax1, ay1], [ax0, ay1]];
  const FR = 4;
  const roofSvg = `<path class="guide" d="${corners.map(([x, y]) => pd([P(x, y, G), P(x, y, ZR)], false)).join('')}"/>`
    + emitPrism([{ pts: rectRing(ax0 - FR, ay0 - FR, ax1 + FR, ay1 + FR) }, { pts: rectRing(ax0, ay0, ax1, ay1), hole: true }], ZR - 2.5, ZR, 'a')
    + pyramid(atrium, ZR);

  /* shadows: plain translucent offsets (no filters) */
  const egTop = outlines.eg[0].map((p) => P(p[0], p[1], 0));
  const shade = (d, dx, dy, op, extra = '') => `<path d="${d(dx, dy)}" fill="#1D1D1F" fill-opacity="${op}"${extra}/>`;
  const shift = (pts) => (dx, dy) => pd(pts.map(([x, y]) => [x + dx, y + dy]));
  const shadowEg = [[8, 18, 0.035], [6, 14, 0.045], [4, 10, 0.055], [2, 6, 0.065]].map(([dx, dy, o]) => shade(shift(egTop), dx, dy, o)).join('');
  const ogRingsEg = slabRings('og').map((r) => r.pts.map((p) => P(p[0], p[1], 0)));
  const shiftEvenodd = (dx, dy) => ogRingsEg.map((r) => pd(r.map(([x, y]) => [x + dx, y + dy]))).join('');
  const shadowOg = [[1, 3, 0.035], [2, 6, 0.035], [3, 9, 0.035]].map(([dx, dy, o]) => shade(shiftEvenodd, dx, dy, o, ' fill-rule="evenodd" clip-path="url(#v2-stack-og-clip)"')).join('');

  /* labels, north arrow */
  const egLeft = P(143.4, 84.3 + 6, 0), ogLeft = P(outlines.og[0][0][0], outlines.og[0][0][1] + 6, G);
  const label = (k, [x, y], big, small) => {
    ext(x - 96, y - 28); ext(x - 8, y + 24);
    return `<text class="floor-label" data-floor="${k}" x="${r1(x - 16)}" y="${r1(y)}" text-anchor="end" font-family="${esc(FONT)}"><tspan font-size="24" font-weight="700" fill="${T.ink}">${big}</tspan><tspan x="${r1(x - 16)}" dy="16" font-size="12" font-weight="500" fill="${T.ink2}">${small}</tspan></text>`;
  };
  const labelEg = label('eg', egLeft, 'EG', 'Ground floor'), labelOg = label('og', ogLeft, 'OG', 'Upper floor');
  const hit = (k, z, rings) => `<path class="floor-hit" data-floor="${k}" fill-rule="evenodd" d="${rings.map((r) => pd(r.map((p) => P(p[0], p[1], z)))).join('')}" fill="transparent" pointer-events="all"/>`;
  const hitEg = hit('eg', 0, [outlines.eg[0]]);
  const hitOg = hit('og', G, slabRings('og').map((r) => r.pts));

  const nv = [cT, -sT * sP];
  const nl = Math.hypot(...nv);
  const M = 24;
  const ax = B.x0 + 54, ay = B.y0 + 70;
  const ux = nv[0] / nl, uy = nv[1] / nl;
  const tail = [ax - ux * 22, ay - uy * 22], head = [ax + ux * 22, ay + uy * 22];
  const px = -uy, py = ux;
  const north = `<g class="north" font-family="${esc(FONT)}"><path d="${pd([tail, head], false)}" stroke="${T.ink2}" stroke-width="1.6" stroke-linecap="round" fill="none"/><path d="${pd([head, [head[0] - ux * 8 + px * 4, head[1] - uy * 8 + py * 4], [head[0] - ux * 8 - px * 4, head[1] - uy * 8 - py * 4]])}" fill="${T.ink2}"/><text x="${r1(head[0] + ux * 9 - 4)}" y="${r1(head[1] + uy * 9 + 4)}" font-size="12" font-weight="700" fill="${T.ink}">N</text></g>`;
  ext(head[0] + ux * 20, head[1] + uy * 20);
  const viewBox = [B.x0 - M, B.y0 - M, B.x1 - B.x0 + 2 * M, B.y1 - B.y0 + 2 * M].map(r1);

  /* css, defs */
  const surf = [['a', T.slab], ['b', T.wall], ['c', T.shelf], ['d', T.fixture], ['e', T.column], ['f', T.stair], ['h', ['#D2D2D8', '#BBBBC3', '#A7A7B0']]]; // h = lift shaft
  const surfCss = (cs) => [
    `${surf.filter(([c]) => cs.includes(c)).map(([c]) => `.${c}0,.${c}1,.${c}2`).join(',')}{stroke:${T.edge};stroke-width:.4;stroke-linejoin:round}`,
    ...surf.filter(([c]) => cs.includes(c)).map(([c, s]) => `.${c}0{fill:${s[0]}}.${c}1{fill:${s[1]}}.${c}2{fill:${s[2]}}`),
  ];
  const floorCss = [
    ...seatCss().split('\n'),
    '.seat{cursor:pointer}',
    '.seat .side-a{stroke:var(--seat-a);stroke-width:.35;stroke-linejoin:round}',
    '.seat .side-b{stroke:var(--seat-b);stroke-width:.35;stroke-linejoin:round}',
    '.seat .hatch{stroke:none;pointer-events:none}',
    ...surfCss('abcdefh'),
    `.lx{fill:none;stroke:${T.ink3};stroke-width:.7;stroke-linecap:round}`,
    `.tl{fill:none;stroke:${T.stairLine};stroke-width:.5}`,
    '.a0{fill-rule:evenodd}',
    `.eb,.db{stroke:${T.edge};stroke-width:.4}.e0{fill:${T.column[0]};stroke:${T.edge};stroke-width:.4}.d0{fill:${T.fixture[0]}}`,
    '.br{stroke:#4A3E32;stroke-width:.3}',
    '.g0,.g1,.g2{stroke:rgba(95,126,150,.6);stroke-width:.4;stroke-linejoin:round}.g0{fill:rgba(95,126,150,.22)}.g1{fill:rgba(95,126,150,.30)}.g2{fill:rgba(95,126,150,.38)}',
    `.trk{fill:none;stroke:${T.doorTrack};stroke-width:.8}`,
    `.gp{fill:${T.glassFill};stroke:${T.glassStroke};stroke-width:.3}.rail{fill:none;stroke:${T.glassFrame};stroke-width:1;stroke-linecap:round}.post{fill:none;stroke:${T.glassFrame};stroke-width:.7}`,
    'text{user-select:none}',
  ];
  const roofCss = [
    ...surfCss('a'), '.a0{fill-rule:evenodd}',
    `.gl0,.gl1,.gl2{stroke:${T.glassStroke};stroke-width:.5}.gl0{fill:rgba(255,255,255,.30)}.gl1{fill:rgba(168,198,222,.13)}.gl2{fill:rgba(120,150,175,.17)}.mull{fill:none;stroke:${T.glassFrame};stroke-width:.45;stroke-opacity:.8}.rib{fill:none;stroke:#7A8C9B;stroke-width:1.1;stroke-linejoin:round}`,
    `.guide{fill:none;stroke:${T.glassFrame};stroke-opacity:.45;stroke-width:.6;stroke-dasharray:2 2}`,
    '.glass-roof,.glass-roof *{pointer-events:none}',
  ];
  const hatch = (k) => `<pattern id="v2-stack-${k}-hatch" width="3.2" height="3.2" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="3.2" height=".8" fill="${T.seat.hatch}"/></pattern>`;
  const grad = (id, c) => `<linearGradient id="v2-stack-${id}" x1="0" x2="1" y1="0" y2="0"><stop offset="0" stop-color="${c[0]}"/><stop offset=".45" stop-color="${c[1]}"/><stop offset="1" stop-color="${c[2]}"/></linearGradient>`;
  const defs = {
    eg: [hatch('eg'), grad('eg-col', T.column), grad('eg-fix', T.fixture), grad('eg-bronze', T.bronze)],
    og: [hatch('og'), grad('og-col', T.column), `<clipPath id="v2-stack-og-clip"><path d="${pd(egTop)}"/></clipPath>`],
    roof: [],
  };
  const bodies = {
    eg: shadowEg + tidy(staticSvg.eg + under.map((p) => p.svg).join('') + order(layers.eg).join('')) + labelEg + north + hitEg,
    og: shadowOg + tidy(staticSvg.og + order(layers.og).join('')) + labelOg + hitOg,
    roof: tidy(roofSvg),
  };
  const css = { eg: floorCss, og: floorCss, roof: roofCss };
  return { viewBox, bodies, css, defs, planToStack: { eg: planMatrix('eg'), og: planMatrix('og') } };
}

const defsOf = (list) => (list.length ? `<defs>${list.join('')}</defs>\n` : '');

export function buildStackLayers() {
  const { viewBox, bodies, css, defs, planToStack } = compose();
  const layers = {};
  for (const k of ['eg', 'og', 'roof']) {
    layers[k] = `<svg class="v2-layer" data-layer="${k}" xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.join(' ')}" aria-hidden="true" focusable="false">\n<style>${css[k].join('\n')}</style>\n${defsOf(defs[k])}${bodies[k]}\n</svg>\n`;
  }
  return { viewBox, layers, planToStack };
}

/** One combined SVG (tests, standalone viewing): the same parts, stacked eg < og < roof. */
export function buildStack() {
  const { viewBox, bodies, css, defs } = compose();
  const style = [...new Set(['eg', 'og', 'roof'].flatMap((k) => css[k]))].join('\n');
  return `<svg id="v2-stack" xmlns="http://www.w3.org/2000/svg" viewBox="${viewBox.join(' ')}" role="img" aria-label="3D view of library A09, ground and upper floor">
<style>${style}</style>
${defsOf(['eg', 'og'].flatMap((k) => defs[k]))}${bodies.eg}${bodies.og}${bodies.roof}
</svg>
`;
}

/* ---------- glass pyramid on the roof ---------- */
function atriumBox(atrium) {
  const xs = atrium.map((p) => p[0]), ys = atrium.map((p) => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
function pyramid(atrium, zb) {
  const [x0, y0, x1, y1] = atriumBox(atrium);
  const H = 0.4 * (x1 - x0);
  const apex = [(x0 + x1) / 2, (y0 + y1) / 2, zb + H];
  const base = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => [x, y, zb]);
  const faces = [];
  for (let i = 0; i < 4; i++) {
    const a = base[i], b = base[(i + 1) % 4];
    const mid = [(a[0] + b[0]) / 2 - apex[0], (a[1] + b[1]) / 2 - apex[1]];
    const l = Math.hypot(...mid);
    const nxy = [mid[0] / l * H, mid[1] / l * H], nz = (x1 - x0) / 2;
    const n = [nxy[0], nxy[1], nz];
    const nl = Math.hypot(...n);
    const nn = n.map((c) => c / nl);
    const na = nn[0] * cT + nn[1] * sT, nb = -nn[0] * sT + nn[1] * cT;
    faces.push({ a, b, tone: toneOf(beta(na, nb, nn[2])), key: depthOf(...centroid([a, b, apex].map((p) => [p[0], p[1]]))) });
  }
  faces.sort((p, q) => p.key - q.key);
  const lerp = (p, q, t) => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t, p[2] + (q[2] - p[2]) * t];
  const pp = (p) => P(p[0], p[1], p[2]);
  const rows = 6;
  let s = '';
  for (const f of faces) {
    s += `<path class="gl${f.tone}" d="${pd([pp(f.a), pp(f.b), pp(apex)])}"/>`;
    let d = '';
    for (let k = 1; k < rows; k++) d += pd([pp(lerp(f.a, apex, k / rows)), pp(lerp(f.b, apex, k / rows))], false);
    for (let m = 1; m < rows; m++) { const bp = lerp(f.a, f.b, m / rows); d += pd([pp(bp), pp(lerp(bp, apex, 0.67))], false); }
    s += `<path class="mull" d="${d}"/>`;
  }
  s += `<path class="rib" d="${base.map((b) => pd([pp(b), pp(apex)], false)).join('')}${pd(base.map(pp))}"/>`;
  return `<g class="glass-roof">${s}</g>`;
}

if (isMain(import.meta.url)) {
  const { layers } = buildStackLayers();
  const files = { 'stack-eg.svg': layers.eg, 'stack-og.svg': layers.og, 'stack-roof.svg': layers.roof, 'stack.svg': buildStack() };
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(DIR, name), text, 'utf8');
  console.log(Object.entries(files).map(([n, t]) => `${n} ${Math.round(Buffer.byteLength(t) / 1024)} KB`).join(' · '));
}
