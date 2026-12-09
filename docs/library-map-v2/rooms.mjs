/**
 * Room geometry for the A09 map v2 (flat plans and 3D stack share it). Pure Node ESM, zero dependencies.
 * Coordinates are raw floor coordinates of each source drawing (same frame as FLOORS[k]).
 *
 * ROOMS[k] = {
 *   walls:   [{ x0, y0, x1, y1, t, glass? }]   axis-aligned centre lines, ALREADY SPLIT at every door
 *   lifts:   [{ x0, y0, x1, y1 }]              lift shaft inner box
 *   escapes: [{ x0, y0, x1, y1, axis, flights, up }]  emergency stair inner box; up = direction of travel of flight 1
 *   doors:   [{ id, kind: 'door', label, x, y, axis, width }]  extra doors (lib DOORS stay in lib.mjs)
 * }
 * The slab outline is NOT in `walls` (the builders draw it), nor are shelves, stairs or furniture.
 *
 * How the numbers were read (source = FLOORS[k].linesPath, axis-aligned runs >= 6 units):
 * the source draws every wall as a double or hatched line pair. Centre = middle of the pair, t = its
 * width, capped at 3.5. Door positions come from the closed door leaf lines and swing arcs.
 * Self-check: node docs/library-map-v2/rooms.mjs
 */
import { FLOORS, DOORS, bbox, r1, isMain } from './lib.mjs';

const H = (y, x0, x1, t, extra = {}) => ({ x0, y0: y, x1, y1: y, t, ...extra });
const V = (x, y0, y1, t, extra = {}) => ({ x0: x, y0, x1: x, y1, t, ...extra });
const door = (id, x, y, axis, width) => ({ id, kind: 'door', label: 'Door', x, y, axis, width });

/* ------------------------------------------------------------------ source walls (unsplit) */
const RAW = {
  /* EG. Inside FLOORS.eg.rooms the source holds only two things:
   *  - the lobby rear wall (reading room | lobby), a solid wall with the owner-approved passage at x 376;
   *  - the glass box around the statue (source x 426-622, y 275-470). Its sides stop 16.5 short of the
   *    top and bottom lines, and the top and bottom lines have a 4.8 gap at the centre (door posts). */
  eg: {
    walls: [
      H(570, 246, 644, 2.4),
      H(275.3, 443, 521.7, 1, { glass: true }), H(275.3, 526.5, 605.2, 1, { glass: true }),
      H(470.6, 443, 521.7, 1, { glass: true }), H(470.6, 526.5, 605.2, 1, { glass: true }),
      V(426.4, 291.8, 454, 1, { glass: true }), V(621.7, 291.8, 454, 1, { glass: true }),
    ],
    lifts: [],
    escapes: [],
    doors: [],
  },

  /* OG. Everything sits in the south strip (y 555-630). The north and middle of the floor hold only
   * the atrium and the slab edge. Three blocks, west to east. */
  og: {
    walls: [
      // 1. West room (x 320-432.5): top wall and two side walls; the south side is the slab edge.
      H(555.6, 320, 432.5, 2.4), V(320, 555.6, 630.5, 2.7), V(432.5, 555.6, 630.5, 2.7),
      // 2. Glass facade between the west room and the east block (source double line y 591-593.4).
      H(592.4, 432.5, 653.8, 2.4, { glass: true }),
      // 3. East block (x 652-768, y 555-630): office | lift | emergency stair, with a corridor on the slab edge.
      H(557, 653.8, 766.4, 3), // north wall
      V(653.8, 557, 611.5, 3), V(653.8, 611.5, 630.5, 1.4), // west wall, then corridor west wall
      V(766.4, 557, 611.5, 2.6), V(766.4, 611.5, 630.5, 1.4), // east wall, then corridor east wall
      V(690.8, 557, 609, 3.3), // office | lift
      V(727.7, 557, 609, 2.9), V(727.7, 609, 630.5, 1.2), // lift | stair, then corridor partition
      H(609, 653.8, 690.8, 3.5), // office south wall (door at x 662.6)
      H(609, 727.7, 766.4, 3.5), // stair south wall (door at x 757). The lift lobby x 692-726 is open to the corridor.
      H(600, 690.8, 727.7, 1.6), // south wall of the lift shaft
    ],
    // Lift shaft: the empty 34 x 41.5 box between the office and the stair (source x 692.3-726.5, y 558.5-600).
    lifts: [{ x0: 692.5, y0: 558.5, x1: 726.2, y1: 600 }],
    // Emergency stair: two straight flights side by side (treads y 576.7-605.8), landing in the north 18 units.
    // Arrows in the source: right flight up to the north, left flight down to the south. Entry from the door at x 757.
    escapes: [{ x0: 729.2, y0: 558.5, x1: 765, y1: 605.8, axis: 'v', flights: 2, up: 'n' }],
    doors: [
      door('og-room-door-1', 329.4, 630.5, 'h', 16.1), // west room, south-west (closed leaf x 321.3-337.4)
      door('og-room-door-2', 423.7, 630.5, 'h', 15.5), // west room, south-east (closed leaf x 415.9-431.4)
      door('og-room-door-3', 662.6, 609, 'h', 12), // office (closed leaf x 656.6-668.6)
      door('og-room-door-4', 757, 609, 'h', 13.1), // emergency stair (leaf x 750.4-763.5)
      door('og-room-door-5', 662.6, 630.5, 'h', 16.3), // corridor, outside (closed leaf x 654.5-670.8)
    ],
  },
};
/* Source details left out on purpose:
 *  - office furniture (desk box x 659-671 y 559.5-564.7, cupboard x 681.6-689 y 558.6-595.6, wall box x 684-689 y 598-604);
 *  - the diagonal break line across the emergency stair's left flight (plan cut symbol);
 *  - two 17-wide door-like panels on the south edge at x 766-802 (no swing arcs, no walls around them);
 *  - the hatched thick slab-edge walls and the north mullion strips (the slab outline covers them). */

/* ------------------------------------------------------------------ build: join corners, split at doors */
const horiz = (w) => w.y0 === w.y1;
const span = (w) => (horiz(w) ? [Math.min(w.x0, w.x1), Math.max(w.x0, w.x1)] : [Math.min(w.y0, w.y1), Math.max(w.y0, w.y1)]);
const TOL = 0.6;

/** Extend a wall end that lands on another wall's centre line by half that wall's thickness (fills corner notches). */
function join(walls) {
  return walls.map((w) => {
    const h = horiz(w);
    const [lo, hi] = span(w);
    const c = h ? w.y0 : w.x0;
    const reach = (end) => {
      const p = h ? [end, c] : [c, end];
      const hit = walls.find((o) => o !== w && horiz(o) !== h && (h ? Math.abs(o.x0 - p[0]) <= TOL && p[1] >= span(o)[0] - TOL && p[1] <= span(o)[1] + TOL
        : Math.abs(o.y0 - p[1]) <= TOL && p[0] >= span(o)[0] - TOL && p[0] <= span(o)[1] + TOL));
      return hit ? hit.t / 2 : 0;
    };
    const [a, b] = [lo - reach(lo), hi + reach(hi)];
    return h ? { ...w, x0: a, x1: b } : { ...w, y0: a, y1: b };
  });
}

/** Cut every wall that carries a door (same axis, centre line within 1.5) at the door opening. */
function split(walls, doors) {
  let out = walls;
  for (const d of doors) {
    const h = d.axis === 'h';
    const [c, a] = h ? [d.y, d.x] : [d.x, d.y];
    const [cut0, cut1] = [a - d.width / 2, a + d.width / 2];
    out = out.flatMap((w) => {
      const [lo, hi] = span(w);
      if (horiz(w) !== h || Math.abs((h ? w.y0 : w.x0) - c) > 1.5 || cut1 <= lo || cut0 >= hi) return [w];
      const piece = (p0, p1) => (p1 - p0 < 0.4 ? [] : [h ? { ...w, x0: p0, x1: p1 } : { ...w, y0: p0, y1: p1 }]);
      return [...piece(lo, Math.max(lo, cut0)), ...piece(Math.min(hi, cut1), hi)];
    });
  }
  return out;
}

const round = (w) => ({ x0: r1(w.x0), y0: r1(w.y0), x1: r1(w.x1), y1: r1(w.y1), t: w.t, ...(w.glass ? { glass: true } : {}) });
const sortKey = (w) => [horiz(w) ? 0 : 1, horiz(w) ? w.y0 : w.x0, w.x0, w.y0];

const cmp = (p, q) => { const [a, b] = [sortKey(p), sortKey(q)]; const i = a.findIndex((v, n) => v !== b[n]); return i < 0 ? 0 : a[i] - b[i]; };

export const ROOMS = Object.fromEntries(['eg', 'og'].map((k) => {
  const R = RAW[k];
  const walls = split(join(R.walls), [...DOORS[k], ...R.doors]).map(round).sort(cmp);
  return [k, { walls, lifts: R.lifts, escapes: R.escapes, doors: R.doors }];
}));

/* ------------------------------------------------------------------ self-check */
const pointInPoly = ([x, y], P) => { let r = false; for (let i = 0, j = P.length - 1; i < P.length; j = i++) if ((P[i][1] > y) !== (P[j][1] > y) && x < ((P[j][0] - P[i][0]) * (y - P[i][1])) / (P[j][1] - P[i][1]) + P[i][0]) r = !r; return r; };
const distSeg = ([x, y], [ax, ay], [bx, by]) => { const t = Math.max(0, Math.min(1, ((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / ((bx - ax) ** 2 + (by - ay) ** 2 || 1))); return Math.hypot(x - ax - t * (bx - ax), y - ay - t * (by - ay)); };
const edgeDist = (p, outline) => Math.min(...outline.flatMap((o) => o.map((a, i) => distSeg(p, a, o[(i + 1) % o.length]))));

export function selfCheck() {
  const assert = (ok, msg) => { if (!ok) throw new Error(msg); };
  for (const k of ['eg', 'og']) {
    const F = FLOORS[k];
    const R = ROOMS[k];
    const doors = [...DOORS[k], ...R.doors];
    const ends = R.walls.flatMap((w) => [[w.x0, w.y0], [w.x1, w.y1]]);
    for (const d of doors) {
      const h = d.axis === 'h';
      const [a0, a1] = [[d.x - (h ? d.width / 2 : 0), d.y - (h ? 0 : d.width / 2)], [d.x + (h ? d.width / 2 : 0), d.y + (h ? 0 : d.width / 2)]];
      const [dc, da] = h ? [d.y, d.x] : [d.x, d.y]; // door line coordinate, position along it
      for (const w of R.walls) {
        const [lo, hi] = span(w);
        const wc = horiz(w) ? w.y0 : w.x0;
        const crosses = horiz(w) === h
          ? Math.abs(wc - dc) <= 1.5 && Math.min(hi, da + d.width / 2) - Math.max(lo, da - d.width / 2) > 0.05
          : Math.abs(wc - da) < d.width / 2 - 0.05 && dc >= lo + 0.05 && dc <= hi - 0.05;
        assert(!crosses, `${k}: wall (${w.x0},${w.y0})-(${w.x1},${w.y1}) crosses door ${d.id}`);
      }
      const onOutline = edgeDist([d.x, d.y], F.outline) <= 1.5;
      const nearEnd = (p) => ends.some((e) => Math.hypot(e[0] - p[0], e[1] - p[1]) <= 1.5);
      assert(onOutline || (nearEnd(a0) && nearEnd(a1)), `${k}: door ${d.id} touches neither the slab outline nor two wall ends`);
    }
    for (const w of R.walls) for (const p of [[w.x0, w.y0], [w.x1, w.y1]]) assert(pointInPoly(p, F.outline[0]) || edgeDist(p, F.outline) <= 1.5 + w.t, `${k}: wall end ${p} outside the slab`);
    for (const l of [...R.lifts, ...R.escapes]) { const b = bbox([[l.x0, l.y0], [l.x1, l.y1]]); assert(pointInPoly([(b.x0 + b.x1) / 2, (b.y0 + b.y1) / 2], F.outline[0]), `${k}: lift/escape outside the slab`); }
  }
}

if (isMain(import.meta.url)) {
  selfCheck();
  for (const k of ['eg', 'og']) { const R = ROOMS[k]; console.log(k, { walls: R.walls.length, glass: R.walls.filter((w) => w.glass).length, lifts: R.lifts.length, escapes: R.escapes.length, doors: R.doors.length }); }
  console.log('rooms.mjs self-check OK');
}
