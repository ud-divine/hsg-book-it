import { snapshotStatusForSeat } from './availability.mjs';
import { analyzeSeat, normalizeKey } from './seat-utils.mjs';

/* A09 map v2 (built by docs/library-map-v2/sync-extension-assets.mjs).
 * Five stacked layers inside #stage, in paint order: EG 3D, EG plan, OG 3D, glass roof, OG plan.
 * Only their transform and opacity animate (Web Animations), so the GPU moves them without repainting.
 * Motion is ported from docs/library-map-v2/build-preview.mjs: 3D -> plan tilts the plan up from its exact
 * 3D floor pose, plan -> plan slides, a new mode mid-animation starts from the current pose. */

const MODES = ['stacked', 'eg', 'og'];
const FLOORS = ['eg', 'og'];
const LAYERS = ['eg', 'peg', 'og', 'roof', 'pog']; // eg/og/roof = 3D, peg/pog = plans
const ASSETS = {
  peg: './assets/a09-map-eg.svg',
  pog: './assets/a09-map-og.svg',
  eg: './assets/a09-map-stack-eg.svg',
  og: './assets/a09-map-stack-og.svg',
  roof: './assets/a09-map-roof.svg',
};
const CATALOG = './assets/a09-map-catalog.json';
const EASE = 'cubic-bezier(.32,.72,0,1)';
const TILT = 550;
const SLIDE = 320;
const ID = [0, 0, 1, 0, 0]; // pose: [tx px, ty px, scale, rotateX deg, rotateZ deg]
const DIRECTIONS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const DEFAULT_FLOOR_LABELS = { eg: 'Ground floor (EG)', og: 'Upper floor (OG)' };

/**
 * One map status per seat, plus whether to fade it. Priority: my booking > favourite and free > free > favourite.
 * "Free" = returned by the last complete check (eligible, outside-preferences or excluded).
 * Faded (never my booking): excluded furniture type, returned but excluded, not returned by a complete check,
 * or, with the "My preferences" filter, anything that is not an eligible match.
 * @param {Object|null} analysis analyzeSeat() result
 * @param {Object|null} avail snapshotStatusForSeat() result, or null when there is no complete snapshot
 * @param {'all'|'matches'} [filter]
 * @returns {{ status: 'booked'|'best'|'available'|'favourite'|'none', dim: boolean }}
 */
export function seatOverlayState(analysis, avail, filter = 'all') {
  const booked = Array.isArray(analysis?.bookingsForSeat) && analysis.bookingsForSeat.length > 0;
  const fav = Boolean(analysis?.isExactFavourite);
  const free = Boolean(avail?.returned);
  const status = booked ? 'booked' : free && fav ? 'best' : free ? 'available' : fav ? 'favourite' : 'none';
  const checked = Boolean(avail?.checked);
  const dim = !booked && (
    Boolean(analysis?.isExcluded)
    || avail?.status === 'excluded'
    || (checked && !free)
    || (checked && filter === 'matches' && avail.status !== 'eligible')
  );
  return { status, dim };
}

/** Fetch a text or JSON asset next to this module, through an optional test loader (v1 loader contract). */
async function loadMapAssets(loader) {
  if (loader && typeof loader === 'object' && typeof loader.loadAssets === 'function') return loader.loadAssets();
  const read = async (relativePath, asJson) => {
    const url = new URL(relativePath, import.meta.url);
    if (typeof loader === 'function') {
      const result = await loader(relativePath, url);
      if (asJson) return typeof result === 'string' ? JSON.parse(result) : result;
      return String(result);
    }
    const response = loader && typeof loader.fetch === 'function' ? await loader.fetch(url) : await fetch(url);
    if (!response.ok) throw new Error(`Failed to load ${relativePath}: ${response.status}`);
    return asJson ? response.json() : response.text();
  };
  const keys = Object.keys(ASSETS);
  const [catalog, ...texts] = await Promise.all([read(CATALOG, true), ...keys.map((k) => read(ASSETS[k]))]);
  return { catalog, svgs: Object.fromEntries(keys.map((k, i) => [k, texts[i]])) };
}

/** Parse SVG markup safely (DOMParser, no innerHTML) into a node for this document. */
function parseSvg(text, name) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml');
  if (doc.querySelector('parsererror') || doc.documentElement?.tagName.toLowerCase() !== 'svg') {
    throw new Error(`Invalid SVG markup for map layer "${name}".`);
  }
  return document.importNode(doc.documentElement, true);
}

/** Accessible label for a desk and its overlay state (unchanged from v1). */
function buildSpotAriaLabel(spot, analysis, availStatus = null) {
  const parts = [spot.id, spot.furniture || 'Seat', spot.bookable ? 'bookable' : 'not bookable'];
  if (analysis) {
    if (analysis.isExactFavourite) {
      parts.push(Number.isInteger(analysis.favouriteRank) && analysis.favouriteRank > 0 ? `favourite #${analysis.favouriteRank}` : 'favourite');
    } else if (Array.isArray(analysis.broadMatches) && analysis.broadMatches.length > 0) {
      parts.push('matches preference');
    }
    if (analysis.isExcluded) parts.push('excluded type');
    const bookingCount = Array.isArray(analysis.bookingsForSeat) ? analysis.bookingsForSeat.length : 0;
    if (bookingCount > 0) parts.push(bookingCount === 1 ? 'recorded booking' : `${bookingCount} recorded bookings`);
  }
  if (availStatus && typeof availStatus === 'object' && availStatus.checked && availStatus.label) parts.push(availStatus.label);
  return parts.join(', ');
}

function resolveFloorLabel(floorsMeta, floor) {
  const entry = floorsMeta?.[floor];
  if (typeof entry === 'string' && entry.trim()) return entry.trim();
  if (entry && typeof entry === 'object' && entry.name && entry.code) return `${entry.name} (${entry.code})`;
  return DEFAULT_FLOOR_LABELS[floor];
}

/**
 * Create the interactive A09 map: a 3D model of both floors ('stacked') and one flat plan per floor ('eg', 'og').
 * @param {Object} options
 * @param {HTMLElement} options.stageWrap scroll container
 * @param {HTMLElement} options.stage empty element; the map fills it
 * @param {(spot: Object|null) => void} [options.onSelectSpot]
 * @param {(mode: string, moveFocus: boolean) => void} [options.onModeChange]
 * @param {(zoom: number) => void} [options.onZoomChange]
 * @param {(error: Error) => void} [options.onError]
 * @param {(spot: Object) => void} [options.onFavouriteToggle] called instead of selecting a desk while setFavouriteMode(true)
 * @param {Function|Object} [options.loader] test hook: (relativePath, url) => text|json, { fetch }, or { loadAssets }
 */
export function createA09Map({ stageWrap, stage, onSelectSpot, onModeChange, onZoomChange, onError, onFavouriteToggle, loader }) {
  if (!stageWrap || !stage) throw new TypeError('createA09Map requires stageWrap and stage elements.');

  let initialized = false;
  let destroyed = false;
  let initPromise = null;
  let currentMode = 'stacked';
  let zoom = 1;
  let active = null;
  let pinned = null;
  let resizeObserver = null;
  let abortController = null;
  let reducedMotion = null;
  let favouriteMode = false; // a click on a desk toggles it as favourite (onFavouriteToggle) instead of selecting it

  let catalogVersion = 1;
  let catalogFloors = {};
  let catalogSpots = [];
  let byKey = new Map();
  let pendingOverlays = null;
  let currentOverlays = { profile: null, bookings: [], snapshot: null, availabilityFilter: 'all' };

  const L = {}; // layer divs by LAYERS key
  const flats = {}; // plan <svg> by floor
  const hits = {}; // 3D floor click areas by floor
  const planBox = {}; // plan viewBox by floor
  let stackBox = [0, 0, 1, 1];
  let planToStack = {};
  let W = 0;
  let H = 0;
  const peekSources = new Set();
  const groups = { eg: [], og: [] };
  const remembered = {};
  const spotElByKey = new Map();
  const stackElByKey = new Map();
  const spotRecordByEl = new WeakMap();
  let deskLabel = null;

  /* ---------------- motion ---------------- */

  const probe = document.createElement('i').style;
  const canon = (t) => { probe.transform = t; return probe.transform; }; // the browser's own form, so strings compare
  const poseCss = (p) => canon(`translate(${p[0]}px,${p[1]}px) scale(${p[2]}) rotateX(${p[3]}deg) rotateZ(${p[4]}deg)`);
  const ty = (y) => [0, y, 1, 0, 0];
  const sized = () => W > 0 && H > 0;
  const quick = () => Boolean(reducedMotion?.matches);

  function measure() {
    W = stage.clientWidth;
    H = stage.clientHeight;
  }

  /** Pose that lays plan f (filling the stage, centred, as the SVG does) exactly on its 3D floor top. */
  function slab(f) {
    const v = planBox[f];
    const k = Math.min(W / v.width, H / v.height);
    const x = (W - v.width * k) / 2;
    const y = (H - v.height * k) / 2;
    const [a, b, c, d, e, g] = planToStack[f];
    const [vx, vy, vw, vh] = stackBox;
    const ks = Math.min(W / vw, H / vh);
    const r = ks / k;
    const ux = v.x - x / k;
    const uy = v.y - y / k;
    const ox = W / 2;
    const oy = H / 2;
    const A = a * r, B = b * r, C = c * r, D = d * r;
    const sc = Math.hypot(A, C);
    const gx = ks * (a * ux + c * uy + e) + (W - vw * ks) / 2 - vx * ks;
    const gy = ks * (b * ux + d * uy + g) + (H - vh * ks) / 2 - vy * ks;
    return [gx - ox + A * ox + C * oy, gy - oy + B * ox + D * oy, sc,
      (Math.acos(Math.min(1, Math.hypot(B, D) / sc)) * 180) / Math.PI, (Math.atan2(-C, A) * 180) / Math.PI];
  }

  function targets(mode) {
    const rm = quick();
    const d1 = rm ? 0 : H * 0.45;
    const dp = rm ? 0 : Math.min(96, H * 0.12);
    const peek = mode === 'stacked' && peekSources.size > 0;
    const lift = peek && !rm ? -H * 0.03 : 0; // the roof has about 3 % of the stage height above it, so the lift never clips
    const po = peek ? 0.12 : 1;
    const slabOf = (f) => (sized() && planToStack[f] ? slab(f) : ID);
    if (mode === 'stacked') return { eg: [ID, 1], og: [ty(lift), po], roof: [ty(lift), po], peg: [slabOf('eg'), 0], pog: [slabOf('og'), 0] };
    if (mode === 'eg') return { eg: [ID, 0], og: [ty(-d1), 0], roof: [ty(-d1), 0], peg: [ID, 1], pog: [ty(-dp), 0] };
    return { eg: [ty(d1), 0], og: [ID, 0], roof: [ty(-d1 / 2), 0], peg: [ty(dp), 0], pog: [ID, 1] };
  }

  /** Move layers to targets(currentMode). spec(key) -> [duration, opacity delay, opacity duration, easing] or null = snap. */
  function run(prevMode, spec, keys = LAYERS) {
    if (!L.eg) return;
    const T = targets(currentMode);
    const P = prevMode && targets(prevMode);
    const animate = spec && sized() && !stageWrap.closest('[hidden]');
    const from = keys.map((k) => {
      const el = L[k];
      const running = el.getAnimations();
      for (const a of running) {
        try { a.commitStyles(); } catch { /* not rendered: keep the last committed pose */ }
        a.cancel();
      }
      const o = el.style.opacity === '' ? 1 : Number(el.style.opacity);
      return [!running.length && !o && P ? poseCss(P[k][0]) : el.style.transform || poseCss(ID), o];
    });
    keys.forEach((k, i) => {
      const el = L[k];
      const [t0, o0] = from[i];
      const t1 = poseCss(T[k][0]);
      const o1 = T[k][1];
      const s = animate && spec(k);
      el.style.transform = t1;
      el.style.opacity = String(o1);
      if (k !== 'roof') el.classList.toggle('out', o1 < 1);
      const token = {};
      el._mapToken = token;
      if (!s || (!o0 && !o1)) {
        el.classList.toggle('off', !o1);
        el.style.willChange = '';
        return;
      }
      el.classList.remove('off');
      el.style.willChange = 'transform, opacity';
      const [dur, od, odu, oe] = quick() ? [150, 0, 150, 'linear'] : s;
      const done = [];
      if (t0 !== t1) done.push(el.animate({ transform: [t0, t1] }, { duration: dur, easing: quick() ? (o0 ? 'step-end' : 'step-start') : EASE }).finished);
      if (o0 !== o1) done.push(el.animate({ opacity: [o0, o1] }, { duration: odu, delay: od, easing: oe, fill: 'backwards' }).finished);
      Promise.all(done).then(() => {
        if (el._mapToken !== token) return;
        el.style.willChange = '';
        if (!o1) el.classList.add('off');
        positionLabel();
      }, () => {});
    });
  }

  // 3D -> plan: the plan and its 3D floor crossfade in the first third while the rest moves away and fades.
  // plan -> 3D: the same path backwards; with the ease-out curve the plan lands early, so the crossfade sits at 25-60 %.
  const tilt = (f, toPlan) => (k) => {
    const pair = k === f || k === `p${f}`;
    if (k[0] === 'p' && !pair) return null;
    return toPlan ? [TILT, 0, TILT / 3, pair ? 'linear' : 'ease-out'] : [TILT, TILT * (pair ? 0.25 : 0.2), TILT * (pair ? 0.35 : 0.4), 'linear'];
  };
  const slide = (k) => (k[0] === 'p' ? [SLIDE, 0, SLIDE * 0.6, 'ease-out'] : null);

  /** Lift the upper floor and roof while the ground floor is pointed at or focused in 3D. */
  function setPeek(source, on) {
    const was = peekSources.size > 0;
    if (on) peekSources.add(source);
    else peekSources.delete(source);
    if ((peekSources.size > 0) !== was) run(null, () => [260, 0, 260, EASE], ['og', 'roof']);
  }

  /* ---------------- desk label and selection ---------------- */

  const activeSpot = (node) => (currentMode === 'stacked' ? null : node?.closest?.('.map-plan .seat[data-spot-id]') ?? null);
  const floorOf = (node) => node?.closest?.('.floor-hit, .floor-label')?.getAttribute('data-floor') ?? null;
  const twin = (spotEl) => stackElByKey.get(normalizeKey(spotEl.dataset.spotId || ''));

  /** Place the floating .desk-label above or below the inspected desk, inside the visible part of stageWrap. */
  function positionLabel() {
    if (!deskLabel || !active) return;
    if (L[`p${currentMode}`]?.getAnimations().length) {
      deskLabel.hidden = true; // re-placed when the move ends
      return;
    }
    const desk = active.getBoundingClientRect();
    const map = stage.getBoundingClientRect();
    const view = stageWrap.getBoundingClientRect();
    const left = Math.max(map.left, view.left);
    const right = Math.min(map.right, view.left + stageWrap.clientWidth);
    const top = Math.max(map.top, view.top);
    const bottom = Math.min(map.bottom, view.top + stageWrap.clientHeight);
    deskLabel.hidden = desk.right <= left || desk.left >= right || desk.bottom <= top || desk.top >= bottom;
    if (deskLabel.hidden) return;
    const width = deskLabel.offsetWidth;
    const height = deskLabel.offsetHeight;
    const x = Math.max(left + 6, Math.min(right - width - 6, (desk.left + desk.right - width) / 2));
    const above = desk.top - height - 6;
    const y = Math.max(top + 6, Math.min(bottom - height - 6, above < top + 6 ? desk.bottom + 6 : above));
    deskLabel.style.transform = `translate(${x - map.left}px, ${y - map.top}px)`;
  }

  /** Outline a desk and show its label, or clear when null. */
  function inspect(spot) {
    if (active === spot) return;
    active?.classList.remove('spot-active');
    active = spot ?? null;
    if (!deskLabel) return;
    deskLabel.hidden = !active;
    if (!active) {
      deskLabel.textContent = '';
      return;
    }
    active.classList.add('spot-active');
    deskLabel.textContent = active.dataset.spotId || '';
    positionLabel();
  }

  /** Set the pinned desk (both its plan and 3D copies) and notify onSelectSpot when it changes. */
  function pinSpot(spot, { notify = true } = {}) {
    const next = spot ?? null;
    const changed = pinned !== next;
    for (const el of [pinned, pinned && twin(pinned)]) el?.classList.remove('is-selected');
    pinned = next;
    for (const el of [pinned, pinned && twin(pinned)]) el?.classList.add('is-selected');
    if (notify && changed) onSelectSpot?.(pinned ? spotRecordByEl.get(pinned) ?? null : null);
  }

  /** Roving tabindex: make spot the floor's one tab stop, focus and inspect it. */
  function focusSpot(spot, { preventScroll = false } = {}) {
    const floor = spot.dataset.floor === 'og' ? 'og' : 'eg';
    remembered[floor] = spot;
    flats[floor]?.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    spot.setAttribute('tabindex', '0');
    spot.focus({ preventScroll });
    inspect(spot);
  }

  /** Zoom the plans, clamped to [1, 2.4]. The stage grows and stageWrap scrolls. */
  function setZoom(value) {
    const numeric = Number(value);
    const rounded = Number.isFinite(numeric) ? Math.round(numeric * 100) / 100 : 1;
    zoom = Math.min(2.4, Math.max(1, rounded));
    stage.style.setProperty('--zoom', String(zoom));
    onZoomChange?.(zoom);
    positionLabel();
    return zoom;
  }

  /** Switch between 'stacked' (3D), 'eg' and 'og'. */
  function setMode(mode, moveFocus = false) {
    if (!MODES.includes(mode)) throw new RangeError(`Unsupported map mode: ${mode}`);
    pinSpot(null);
    inspect(null);
    const prevMode = currentMode;
    currentMode = mode;

    stageWrap.closest('.map-shell')?.setAttribute('data-map-mode', mode);
    const mapRoot = stageWrap.closest('[data-map-root]');
    if (mapRoot) mapRoot.dataset.mode = mode;
    stageWrap.setAttribute('data-map-mode', mode);
    stage.setAttribute('data-map-mode', mode);
    stage.dataset.mode = mode;

    for (const floor of FLOORS) {
      const plan = L[`p${floor}`];
      if (!plan) continue;
      plan.inert = mode !== floor; // cheap: a hidden plan skips rendering (content-visibility)
      plan.setAttribute('aria-hidden', String(mode !== floor));
      // not inert on the 3D layers: that restyles ~2,500 SVG nodes per switch; their one tab stop is the floor button
      L[floor].firstElementChild.setAttribute('aria-hidden', String(mode !== 'stacked'));
      hits[floor]?.setAttribute('tabindex', mode === 'stacked' ? '0' : '-1');
      flats[floor].querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
      if (mode === floor) (remembered[floor] || groups[floor][0])?.setAttribute('tabindex', '0');
    }

    const wasZoomed = zoom !== 1;
    setZoom(1);
    if (mode === 'stacked') peekSources.clear();
    if (wasZoomed) measure(); // the stage just shrank; poses must use its new size (otherwise the ResizeObserver keeps W, H current)
    const toOrFrom3d = prevMode === 'stacked' || mode === 'stacked';
    run(prevMode, prevMode === mode ? null : toOrFrom3d ? tilt(mode === 'stacked' ? prevMode : mode, mode !== 'stacked') : slide);
    onModeChange?.(mode, Boolean(moveFocus));
  }

  function handleEscape() {
    if (currentMode === 'stacked') return false;
    setMode('stacked', true);
    return true;
  }

  /** Colour every desk (plan and 3D) by one status, fade where needed, and refresh labels. */
  function applyOverlays({ profile = null, bookings = [], snapshot = null, availabilityFilter = 'all' } = {}) {
    currentOverlays = {
      profile: profile ?? null,
      bookings: Array.isArray(bookings) ? bookings : [],
      snapshot: snapshot ?? null,
      availabilityFilter: availabilityFilter === 'matches' ? 'matches' : 'all',
    };
    if (!initialized) {
      pendingOverlays = currentOverlays;
      return;
    }
    const hasSnapshot = currentOverlays.snapshot?.coverage === 'complete';
    for (const floor of FLOORS) {
      for (const spotEl of groups[floor]) {
        const record = spotRecordByEl.get(spotEl);
        if (!record) continue;
        const analysis = analyzeSeat(record, currentOverlays.profile, currentOverlays.bookings);
        const avail = hasSnapshot ? snapshotStatusForSeat(record.id, currentOverlays.snapshot) : null;
        const { status, dim } = seatOverlayState(analysis, avail, currentOverlays.availabilityFilter);
        for (const el of [spotEl, twin(spotEl)]) {
          if (!el) continue;
          if (status === 'none') el.removeAttribute('data-status');
          else el.setAttribute('data-status', status);
          el.setAttribute('data-dim', String(dim));
        }
        spotEl.setAttribute('aria-label', buildSpotAriaLabel(record, analysis, avail));
      }
    }
  }

  /* ---------------- input ---------------- */

  function handleStageWrapClick(event) {
    if (currentMode === 'stacked') {
      const floor = floorOf(event.target);
      if (floor) setMode(floor, true);
      return;
    }
    const spot = activeSpot(event.target);
    if (spot && favouriteMode) {
      focusSpot(spot);
      onFavouriteToggle?.(spotRecordByEl.get(spot));
      return;
    }
    if (spot) {
      pinSpot(spot);
      focusSpot(spot);
      return;
    }
    pinSpot(null);
    activeSpot(document.activeElement)?.blur();
    inspect(null);
    // A click on the floor itself (slab, atrium) keeps the plan open; anywhere outside it goes back to 3D.
    if (event.target.closest?.('.map-plan svg')) return;
    setMode('stacked', true);
  }

  function handleStageKeyDown(event) {
    const floor = currentMode === 'stacked' ? floorOf(event.target) : null;
    if (floor && (event.key === 'Enter' || event.key === ' ')) {
      event.preventDefault();
      setMode(floor, true);
      return;
    }
    const spot = activeSpot(event.target);
    if (!spot) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (favouriteMode) {
        onFavouriteToggle?.(spotRecordByEl.get(spot));
        return;
      }
      pinSpot(spot);
      inspect(spot);
      return;
    }
    const direction = DIRECTIONS[event.key];
    if (!direction) return;
    const [dx, dy] = direction;
    const { x, y, width, height } = spot.getBBox();
    let nearest = null;
    let distance = Infinity;
    for (const next of groups[currentMode]) {
      const box = next.getBBox();
      const vx = box.x + box.width / 2 - x - width / 2;
      const vy = box.y + box.height / 2 - y - height / 2;
      const ahead = vx * dx + vy * dy;
      const score = ahead + 2.5 * Math.abs(vx * dy - vy * dx);
      if (ahead > 0.5 && score < distance) {
        nearest = next;
        distance = score;
      }
    }
    if (nearest) {
      event.preventDefault();
      focusSpot(nearest);
    }
  }

  function attachListeners() {
    abortController = new AbortController();
    const { signal } = abortController;
    stageWrap.addEventListener('scroll', positionLabel, { signal, passive: true });
    stageWrap.addEventListener('click', handleStageWrapClick, { signal });
    stage.addEventListener('pointerover', (event) => {
      if (currentMode === 'stacked') setPeek('pointer', floorOf(event.target) === 'eg');
      if (event.pointerType !== 'mouse') return;
      const spot = activeSpot(event.target);
      if (spot) inspect(spot);
    }, { signal });
    stage.addEventListener('pointerleave', () => setPeek('pointer', false), { signal });
    stage.addEventListener('pointerout', (event) => {
      if (event.pointerType !== 'mouse') return;
      const spot = activeSpot(event.target);
      if (spot && !activeSpot(event.relatedTarget)) {
        const focused = activeSpot(document.activeElement);
        let isFocusVisible = false;
        try { isFocusVisible = Boolean(focused?.matches?.(':focus-visible')); } catch { isFocusVisible = false; }
        inspect(isFocusVisible ? focused : pinned);
      }
    }, { signal });
    stage.addEventListener('focusin', (event) => {
      if (currentMode === 'stacked') setPeek('focus', floorOf(event.target) === 'eg');
      const spot = activeSpot(event.target);
      if (spot) inspect(spot);
    }, { signal });
    stage.addEventListener('focusout', (event) => {
      if (!stage.contains(event.relatedTarget)) setPeek('focus', false);
      if (!activeSpot(event.relatedTarget)) inspect(pinned);
    }, { signal });
    stage.addEventListener('keydown', handleStageKeyDown, { signal });
    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || currentMode === 'stacked') return;
      if (stageWrap.closest('[hidden]')) return;
      const root = stageWrap.closest('.map-shell, [data-map-root]') ?? stageWrap;
      if (root.contains(event.target) || root.contains(document.activeElement)) {
        event.preventDefault();
        handleEscape();
      }
    }, { signal });
    reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        const w = stage.clientWidth;
        const h = stage.clientHeight;
        if (w === W && h === H) return;
        W = w;
        H = h;
        run(null, null); // re-pose (also the first time the hidden map gets a size)
        positionLabel();
      });
      resizeObserver.observe(stage);
    }
  }

  /* ---------------- init ---------------- */

  async function runInit() {
    const { catalog, svgs } = await loadMapAssets(loader);
    if (destroyed) return api;

    catalogVersion = catalog?.version ?? 1;
    catalogFloors = catalog?.floors ? structuredClone(catalog.floors) : {};
    catalogSpots = Array.isArray(catalog?.spots) ? structuredClone(catalog.spots) : [];
    stackBox = catalog?.stack?.viewBox ?? stackBox;
    planToStack = catalog?.stack?.planToStack ?? {};
    byKey = new Map(catalogSpots.map((spot) => [normalizeKey(spot.id), spot]));
    const floorLabels = { eg: resolveFloorLabel(catalogFloors, 'eg'), og: resolveFloorLabel(catalogFloors, 'og') };

    for (const key of LAYERS) {
      const el = document.createElement('div');
      el.className = key[0] === 'p' ? 'map-layer map-plan off out' : 'map-layer';
      el.dataset.layer = key;
      el.append(parseSvg(svgs[key], key));
      L[key] = el;
    }
    deskLabel = document.createElement('span');
    deskLabel.className = 'desk-label';
    deskLabel.setAttribute('aria-hidden', 'true');
    deskLabel.hidden = true;
    stage.replaceChildren(...LAYERS.map((k) => L[k]), deskLabel);
    L.peg.style.opacity = '0';
    L.pog.style.opacity = '0';

    L.roof.inert = true;
    L.roof.firstElementChild.setAttribute('aria-hidden', 'true');
    for (const floor of FLOORS) {
      const svg = L[floor].firstElementChild;
      svg.removeAttribute('aria-hidden');
      svg.setAttribute('role', 'group');
      svg.setAttribute('aria-label', `3D view, ${floorLabels[floor]}`);
      hits[floor] = svg.querySelector('.floor-hit');
      hits[floor]?.setAttribute('tabindex', '0');
      hits[floor]?.setAttribute('role', 'button');
      hits[floor]?.setAttribute('aria-label', `Open ${floorLabels[floor]} plan`);

      const plan = L[`p${floor}`].firstElementChild;
      flats[floor] = plan;
      plan.setAttribute('role', 'group');
      plan.setAttribute('aria-label', floorLabels[floor]);
      const box = plan.viewBox.baseVal;
      planBox[floor] = { x: box.x, y: box.y, width: box.width, height: box.height };
    }

    spotElByKey.clear();
    stackElByKey.clear();
    for (const floor of FLOORS) {
      for (const el of L[floor].querySelectorAll('.seat[data-spot-id]')) stackElByKey.set(normalizeKey(el.dataset.spotId), el);
      const spots = [...flats[floor].querySelectorAll('.seat[data-spot-id]')];
      groups[floor] = spots;
      for (const spotEl of spots) {
        const spotId = spotEl.dataset.spotId || '';
        const key = normalizeKey(spotId);
        const record = byKey.get(key) ?? {
          id: spotId, floor, floorLabel: floorLabels[floor], x: NaN, y: NaN, shape: '',
          bookable: spotEl.dataset.bookable === 'true', furniture: spotEl.dataset.furniture || 'Seat', points: [],
        };
        spotElByKey.set(key, spotEl);
        spotRecordByEl.set(spotEl, record);
        spotEl.setAttribute('role', 'button');
        spotEl.setAttribute('tabindex', '-1');
        spotEl.setAttribute('aria-label', buildSpotAriaLabel(record, null));
      }
    }

    attachListeners();
    initialized = true;
    applyOverlays(pendingOverlays ?? currentOverlays);
    pendingOverlays = null;
    setMode('stacked', false);
    // Render each plan once while idle; content-visibility keeps that work, so the first open does not stall.
    const idle = typeof requestIdleCallback === 'function' ? requestIdleCallback : (fn) => setTimeout(fn, 200);
    idle(() => {
      for (const key of ['peg', 'pog']) {
        const el = L[key];
        if (destroyed || !el.classList.contains('off')) continue;
        el.classList.remove('off');
        el.firstElementChild.getBoundingClientRect();
        el.classList.add('off');
      }
    });
    return api;
  }

  const api = {
    async init() {
      if (destroyed) throw new Error('Map instance has been destroyed.');
      if (initialized) return api;
      if (initPromise) return initPromise;
      initPromise = runInit().catch((error) => {
        initPromise = null;
        onError?.(error);
        throw error;
      });
      return initPromise;
    },
    setMode,
    setZoom,
    /** Favourite spots mode: desk clicks (and Enter/Space) call onFavouriteToggle and do not select. Clears the selection. */
    setFavouriteMode(on) {
      favouriteMode = Boolean(on);
      pinSpot(null);
      stage.dataset.favouriteMode = String(favouriteMode);
      return favouriteMode;
    },
    getFavouriteMode: () => favouriteMode,
    getMode: () => currentMode,
    getZoom: () => zoom,
    /** Spots carry v1 fields plus points: [[x, y], ...] in raw floor coordinates (OG is not scaled to EG). */
    getCatalog: () => {
      const spots = structuredClone(catalogSpots);
      return { version: catalogVersion, floors: structuredClone(catalogFloors), spots, byId: new Map(spots.map((s) => [s.id, s])) };
    },
    getPinnedSpot: () => (pinned ? structuredClone(spotRecordByEl.get(pinned) ?? {}) : null),
    clearSelection() {
      pinSpot(null);
      activeSpot(document.activeElement)?.blur();
      inspect(null);
    },
    selectSpotById(seatId, { switchFloor = true, moveFocus = false } = {}) {
      if (!initialized || !seatId) return { ok: false, reason: 'unmapped', seatId };
      const key = normalizeKey(String(seatId));
      const spotRecord = byKey.get(key);
      const spotEl = spotElByKey.get(key);
      if (!spotRecord || !spotEl) return { ok: false, reason: 'unmapped', seatId };
      const switching = currentMode !== spotRecord.floor;
      if (switching) {
        if (!switchFloor) return { ok: false, reason: 'wrong-floor', seatId, spot: structuredClone(spotRecord) };
        setMode(spotRecord.floor, false);
      }
      remembered[spotRecord.floor] = spotEl;
      flats[spotRecord.floor]?.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
      spotEl.setAttribute('tabindex', '0');
      pinSpot(spotEl);
      inspect(spotEl);
      if (!switching) spotEl.scrollIntoView?.({ block: 'nearest', inline: 'nearest' }); // after a switch: zoom 1, the plan fits, and it is still mid-tilt
      positionLabel();
      if (moveFocus) spotEl.focus({ preventScroll: true });
      return { ok: true, spot: structuredClone(spotRecord) };
    },
    updateOverlays(state = {}) {
      applyOverlays(state);
    },
    handleEscape,
    destroy() {
      destroyed = true;
      resizeObserver?.disconnect();
      resizeObserver = null;
      abortController?.abort();
      abortController = null;
      pinned = null;
      active = null;
    },
  };

  return api;
}
