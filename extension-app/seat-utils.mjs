// Pure A09 seat matching, favourite management, and catalog filtering rules.
export const MAX_FAVOURITES = 40;
export const SEAT_ID_RE = /^\d{1,5}-[A-Z0-9]{1,8}-A09$/;

const SEAT_PARTS_RE = /^(\d{1,5})(-[a-z0-9]{1,8}-a09)$/i;
const SEAT_RANGE_RE = /^(\d{1,5}-[a-z0-9]{1,8}-a09)\s*(?:to|à|–|—|\.\.|-)\s*(\d{1,5}-[a-z0-9]{1,8}-a09)$/iu;

/** Normalize text or seat entries for case-insensitive matching. */
export function normalizeKey(value) {
  return String(value ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

/** Normalize a seat ID to trimmed NFKC uppercase while preserving leading zeros. */
export function normalizeSeatId(value) {
  return String(value ?? '').normalize('NFKC').trim().toUpperCase();
}

/** Return true when value is a complete normalized A09 seat ID (e.g. 006-EG-A09). */
export function isExactSeatId(value) {
  return SEAT_ID_RE.test(normalizeSeatId(value));
}

/** Extract 'eg' or 'og' from a valid A09 seat ID, or null if unknown/invalid. */
export function floorFromSeatId(seatId) {
  const normalized = normalizeSeatId(seatId);
  if (!SEAT_ID_RE.test(normalized)) return null;
  const section = normalized.split('-')[1];
  return section === 'EG' ? 'eg' : section === 'OG' ? 'og' : null;
}

function parseSeatRange(entryKey) {
  const match = SEAT_RANGE_RE.exec(entryKey);
  if (!match) return null;
  const [, firstNum, firstSection] = SEAT_PARTS_RE.exec(match[1]);
  const [, lastNum, lastSection] = SEAT_PARTS_RE.exec(match[2]);
  const first = Number(firstNum);
  const last = Number(lastNum);
  return firstSection === lastSection && first <= last ? { section: firstSection, first, last } : null;
}

function isProfileBooking(booking, profile) {
  return profile?.id == null || booking?.profileId == null || booking.profileId === profile.id;
}

/** Analyze a catalog spot against a profile's preferences, exclusions, and bookings. */
export function analyzeSeat(spot, profile, bookings = []) {
  const spotKey = normalizeKey(spot?.id);
  const furnitureKey = normalizeKey(spot?.furniture);
  const [, spotNumStr, spotSection] = SEAT_PARTS_RE.exec(spotKey) ?? [];
  const spotNum = spotNumStr ? Number(spotNumStr) : NaN;
  const seats = Array.isArray(profile?.seats) ? profile.seats : [];

  const favouriteIndex = spotKey ? seats.findIndex((entry) => normalizeKey(entry) === spotKey) : -1;
  const isExactFavourite = favouriteIndex >= 0;
  const broadMatches = seats.filter((entry) => {
    const entryKey = normalizeKey(entry);
    if (!entryKey || entryKey === spotKey) return false;
    if (furnitureKey && entryKey === furnitureKey) return true;
    const bounds = spotSection && Number.isFinite(spotNum) ? parseSeatRange(entryKey) : null;
    return Boolean(bounds && bounds.section === spotSection && spotNum >= bounds.first && spotNum <= bounds.last);
  });

  const excludedKeys = Array.isArray(profile?.excludedTypes)
    ? profile.excludedTypes.map(normalizeKey).filter(Boolean)
    : [];
  const isExcluded = excludedKeys.length > 0 && Boolean(furnitureKey) && excludedKeys.includes(furnitureKey);

  const bookingsForSeat = (Array.isArray(bookings) ? bookings : [])
    .filter((booking) => isProfileBooking(booking, profile) && Boolean(spotKey) && normalizeKey(booking?.seat) === spotKey)
    .sort((a, b) => `${a.date ?? ''} ${a.start ?? ''}`.localeCompare(`${b.date ?? ''} ${b.start ?? ''}`));

  return {
    isExactFavourite,
    favouriteIndex,
    favouriteRank: isExactFavourite ? favouriteIndex + 1 : null,
    broadMatches,
    isExcluded,
    bookingsForSeat,
    bookable: Boolean(spot?.bookable),
  };
}

/** Toggle an exact A09 seat ID in a preference list without mutating the input array. */
export function toggleFavouriteSeat(seats = [], seatId) {
  const normalized = normalizeSeatId(seatId);
  if (!SEAT_ID_RE.test(normalized)) {
    throw new Error('Enter a full A09 seat ID, for example 006-EG-A09.');
  }
  const list = Array.isArray(seats) ? seats : [];
  const targetKey = normalizeKey(normalized);
  if (list.some((entry) => normalizeKey(entry) === targetKey)) {
    return list.filter((entry) => normalizeKey(entry) !== targetKey);
  }
  if (list.length >= MAX_FAVOURITES) {
    throw new Error(`Use up to ${MAX_FAVOURITES} entries per preference list.`);
  }
  return [...list, normalized];
}

/** Swap an exact A09 seat ID by delta (-1 up / +1 down) without mutating the input array. */
export function moveFavouriteSeat(seats = [], seatId, delta) {
  const list = Array.isArray(seats) ? [...seats] : [];
  if (!isExactSeatId(seatId) || !Number.isInteger(delta) || delta === 0) return list;
  const targetKey = normalizeKey(seatId);
  const index = list.findIndex((entry) => normalizeKey(entry) === targetKey);
  const nextIndex = index + delta;
  if (index < 0 || nextIndex < 0 || nextIndex >= list.length) return list;
  [list[index], list[nextIndex]] = [list[nextIndex], list[index]];
  return list;
}

function hasCatalogSpot(catalogById, seatId) {
  if (!catalogById) return false;
  const key = normalizeKey(seatId);
  return catalogById instanceof Map
    ? catalogById.has(seatId) || catalogById.has(key)
    : Object.hasOwn(catalogById, seatId) || Object.hasOwn(catalogById, key);
}

/** Collect deduplicated exact A09 seat IDs in favourites and bookings absent from catalogById. */
export function collectUnmappedSeats(profile, bookings = [], catalogById) {
  const dedupeUnmapped = (items) => {
    const out = [];
    const seen = new Set();
    for (const raw of items) {
      if (!isExactSeatId(raw)) continue;
      const id = normalizeSeatId(raw);
      if (!hasCatalogSpot(catalogById, id) && !seen.has(id)) {
        seen.add(id);
        out.push(id);
      }
    }
    return out;
  };
  const favouriteIds = dedupeUnmapped(Array.isArray(profile?.seats) ? profile.seats : []);
  const activeBookings = (Array.isArray(bookings) ? bookings : [])
    .filter((booking) => isProfileBooking(booking, profile))
    .map((booking) => booking?.seat);
  return { favouriteIds, bookingEntries: dedupeUnmapped(activeBookings) };
}

/** Filter catalog spots by floor ('all'|'eg'|'og'), mode ('all'|'favourites'|'booked'|'bookable'), and query. */
export function filterCatalog(catalog = [], { floor = 'all', filter = 'all', query = '', profile, bookings = [] } = {}) {
  const floorKey = normalizeKey(floor);
  const filterKey = normalizeKey(filter);
  const q = normalizeKey(query);

  return (Array.isArray(catalog) ? catalog : []).filter((spot) => {
    if (floorKey && floorKey !== 'all' && normalizeKey(spot?.floor) !== floorKey) return false;
    if (q && ![spot?.id, spot?.furniture, spot?.floorLabel].some((f) => normalizeKey(f).includes(q))) return false;
    if (filterKey === 'bookable') return Boolean(spot?.bookable);
    if (filterKey === 'favourites') return analyzeSeat(spot, profile, bookings).isExactFavourite;
    if (filterKey === 'booked') return analyzeSeat(spot, profile, bookings).bookingsForSeat.length > 0;
    return true;
  });
}

// --- Neighbouring desks (pure geometry, same floor only) ---------------------
// 8: desks of one table are 0-8 units apart; EG has nothing in 8-14 and OG only 3 pairs in 8-12, so 8 is the conservative edge of the valley.
export const SAME_TABLE_GAP = 8;
// 20: the common aisle between adjacent table groups is 14-19 units; counts drop sharply at 20.
export const ADJACENT_GAP = 20;
const OG_SCALE = 1.064; // OG raw coordinates are about 6% smaller than EG.
const MAX_ADJACENT = 12;

function pointSegmentDistance(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], len = dx * dx + dy * dy;
  const t = len ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len)) : 0;
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

function crosses(a1, a2, b1, b2) {
  const o = (p, q, r) => Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  return o(a1, a2, b1) * o(a1, a2, b2) < 0 && o(b1, b2, a1) * o(b1, b2, a2) < 0;
}

// Minimum edge-to-edge distance between two polygons; 0 when they touch or overlap.
export function polygonGap(a, b) {
  let min = Infinity;
  for (let i = 0; i < a.length; i += 1) {
    const a1 = a[i], a2 = a[(i + 1) % a.length];
    for (let j = 0; j < b.length; j += 1) {
      const b1 = b[j], b2 = b[(j + 1) % b.length];
      if (crosses(a1, a2, b1, b2)) return 0;
      min = Math.min(min, pointSegmentDistance(a1, b1, b2), pointSegmentDistance(a2, b1, b2),
        pointSegmentDistance(b1, a1, a2), pointSegmentDistance(b2, a1, a2));
    }
  }
  if (min === 0) return 0;
  // Containment without edge contact (one polygon fully inside the other).
  const inside = (p, poly) => {
    let c = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      if ((poly[i][1] > p[1]) !== (poly[j][1] > p[1])
        && p[0] < ((poly[j][0] - poly[i][0]) * (p[1] - poly[i][1])) / (poly[j][1] - poly[i][1]) + poly[i][0]) c = !c;
    }
    return c;
  };
  return inside(a[0], b) || inside(b[0], a) ? 0 : min;
}

export function buildNeighbours(spots = [], { sameTableGap = SAME_TABLE_GAP, adjacentGap = ADJACENT_GAP } = {}) {
  const items = spots
    .filter((s) => s && s.bookable && Array.isArray(s.points) && s.points.length >= 3)
    .map((s) => ({ id: s.id, floor: s.floor, shape: s.shape, points: s.points }));
  const scale = (floor) => (floor === 'og' ? OG_SCALE : 1);
  const gapOf = (a, b) => polygonGap(a.points, b.points) * scale(a.floor);

  // Union-find over table desks; boxes stay singletons.
  const parent = items.map((_, i) => i);
  const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
  const gaps = new Map(); // "i,j" -> gap for same-floor pairs within adjacentGap
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      if (items[i].floor !== items[j].floor) continue;
      const g = gapOf(items[i], items[j]);
      if (g > Math.max(sameTableGap, adjacentGap)) continue;
      gaps.set(`${i},${j}`, g);
      if (g <= sameTableGap && items[i].shape !== 'box' && items[j].shape !== 'box') parent[find(i)] = find(j);
    }
  }
  const idx = new Map(items.map((it, i) => [it.id, i]));
  const clusterOf = new Map();
  const members = new Map(); // root -> [indices]
  items.forEach((it, i) => {
    const root = find(i);
    clusterOf.set(it.id, `${it.floor}:${items[root].id}`);
    if (!members.has(root)) members.set(root, []);
    members.get(root).push(i);
  });
  // Normalise cluster id to the smallest member ID so it is stable.
  const clusterName = new Map();
  for (const [root, list] of members) {
    const name = `${items[root].floor}:${list.map((i) => items[i].id).sort()[0]}`;
    clusterName.set(root, name);
  }
  items.forEach((it, i) => clusterOf.set(it.id, clusterName.get(find(i))));

  const pairGap = (i, j) => gaps.get(i < j ? `${i},${j}` : `${j},${i}`);
  const byGapThenId = (a, b) => a.gap - b.gap || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

  function neighbours(id) {
    const i = idx.get(id);
    if (i === undefined) return null;
    const mine = find(i);
    const sameTable = members.get(mine).filter((j) => j !== i)
      .map((j) => ({ id: items[j].id, gap: gapOf(items[i], items[j]) })).sort(byGapThenId).map((x) => x.id);
    // Closest gap from any desk in my cluster to any desk in another same-floor cluster.
    const best = new Map(); // root -> gap
    for (const m of members.get(mine)) {
      for (let j = 0; j < items.length; j += 1) {
        if (find(j) === mine || items[j].floor !== items[i].floor) continue;
        const g = pairGap(m, j);
        if (g === undefined || g > adjacentGap) continue;
        const r = find(j);
        if (!best.has(r) || g < best.get(r)) best.set(r, g);
      }
    }
    const adjacent = [];
    for (const r of best.keys()) for (const j of members.get(r)) adjacent.push({ id: items[j].id, gap: gapOf(items[i], items[j]) });
    adjacent.sort(byGapThenId);
    return { sameTable, adjacent: adjacent.slice(0, MAX_ADJACENT).map((x) => x.id) };
  }

  return { clusterOf, neighbours };
}
