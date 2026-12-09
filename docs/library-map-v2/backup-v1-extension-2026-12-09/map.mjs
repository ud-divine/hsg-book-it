import { snapshotStatusForSeat } from './availability.mjs';
import { analyzeSeat, normalizeKey } from './seat-utils.mjs';

const SVG_NS = 'http://www.w3.org/2000/svg';
const MODES = ['stacked', 'eg', 'og'];
const FLOORS = ['eg', 'og'];
const DIRECTIONS = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};
const DEFAULT_FLOOR_LABELS = {
  eg: 'Ground floor (EG)',
  og: 'Upper floor (OG)',
};

/**
 * Fetch a relative asset URL using the standard Fetch API.
 * @param {string} relativePath
 * @returns {Promise<Response>}
 */
async function fetchRelative(relativePath) {
  const url = new URL(relativePath, import.meta.url);
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Failed to load ${relativePath}: ${response.status} ${response.statusText}`);
  }
  return response;
}

/**
 * Load the A09 floor SVGs and catalog JSON using either a custom loader or fetch().
 * @param {Function|Object|undefined} loader
 * @returns {Promise<{ egSvgText: string, ogSvgText: string, catalog: Object }>}
 */
async function loadMapAssets(loader) {
  if (loader && typeof loader === 'object') {
    if (typeof loader.loadAssets === 'function') {
      return loader.loadAssets();
    }
    if ('egSvg' in loader && 'ogSvg' in loader && 'catalog' in loader) {
      return { egSvgText: loader.egSvg, ogSvgText: loader.ogSvg, catalog: loader.catalog };
    }
  }

  const readAsset = async (relativePath, asJson = false) => {
    const url = new URL(relativePath, import.meta.url);
    if (typeof loader === 'function') {
      const result = await loader(relativePath, url);
      if (asJson) return typeof result === 'string' ? JSON.parse(result) : result;
      return typeof result === 'string' ? result : String(result);
    }
    const response = loader && typeof loader.fetch === 'function'
      ? await loader.fetch(url)
      : await fetchRelative(relativePath);
    if (!response.ok) {
      throw new Error(`Failed to load ${relativePath}: ${response.status}`);
    }
    return asJson ? response.json() : response.text();
  };

  const [egSvgText, ogSvgText, catalog] = await Promise.all([
    readAsset('./assets/a09-ground-floor.svg'),
    readAsset('./assets/a09-upper-floor.svg'),
    readAsset('./assets/a09-catalog.json', true),
  ]);
  return { egSvgText, ogSvgText, catalog };
}

/**
 * Prefix any unprefixed SVG element IDs and internal references so EG and OG do not collide.
 * @param {SVGSVGElement} svg
 * @param {string} floor
 */
function prefixSvgIds(svg, floor) {
  const prefix = `${floor}-`;
  const renameMap = new Map();
  for (const el of svg.querySelectorAll('[id]')) {
    const id = el.getAttribute('id');
    if (id && !id.startsWith(prefix)) {
      const nextId = `${prefix}${id}`;
      renameMap.set(id, nextId);
      el.setAttribute('id', nextId);
    }
  }
  if (renameMap.size === 0) return;

  const replaceUrlRefs = (value) =>
    value.replace(/url\(#([^)]+)\)/g, (match, id) => (renameMap.has(id) ? `url(#${renameMap.get(id)})` : match));

  for (const el of [svg, ...svg.querySelectorAll('*')]) {
    for (const attr of [...el.attributes]) {
      if (attr.name === 'id') continue;
      if (attr.name === 'aria-labelledby') {
        const next = attr.value.split(/\s+/).map((token) => renameMap.get(token) ?? token).join(' ');
        el.setAttribute(attr.name, next);
      } else if ((attr.name === 'href' || attr.name === 'xlink:href') && attr.value.startsWith('#')) {
        const target = attr.value.slice(1);
        if (renameMap.has(target)) el.setAttribute(attr.name, `#${renameMap.get(target)}`);
      } else if (attr.value.includes('url(#')) {
        el.setAttribute(attr.name, replaceUrlRefs(attr.value));
      }
    }
  }
}

/**
 * Ensure focus-contour and non-interactive map-markers groups exist inside the floor SVG.
 * @param {SVGSVGElement} svg
 */
function ensureSvgOverlayGroups(svg) {
  if (!svg.querySelector('.focus-contour')) {
    const contour = document.createElementNS(SVG_NS, 'g');
    contour.setAttribute('class', 'focus-contour');
    contour.setAttribute('aria-hidden', 'true');
    contour.append(
      document.createElementNS(SVG_NS, 'path'),
      document.createElementNS(SVG_NS, 'path'),
    );
    svg.append(contour);
  }
  let markers = svg.querySelector('.map-markers');
  if (!markers) {
    markers = document.createElementNS(SVG_NS, 'g');
    markers.setAttribute('class', 'map-markers');
    markers.setAttribute('aria-hidden', 'true');
    svg.append(markers);
  }
  markers.setAttribute('pointer-events', 'none');
  markers.style.pointerEvents = 'none';
}

/**
 * Parse an SVG markup string safely via DOMParser and prepare it for DOM adoption.
 * @param {string} svgText
 * @param {string} floor
 * @param {string} floorLabel
 * @returns {SVGSVGElement}
 */
function parseFloorSvg(svgText, floor, floorLabel) {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  if (doc.querySelector('parsererror') || !doc.documentElement || doc.documentElement.tagName.toLowerCase() !== 'svg') {
    throw new Error(`Invalid SVG markup for floor "${floor}".`);
  }
  const svg = document.importNode(doc.documentElement, true);
  svg.classList.add('floor-svg');
  svg.setAttribute('role', 'group');
  for (const selector of ['#svg-backdrop', '#layer-header', '#layer-legend']) {
    svg.querySelector(selector)?.remove();
  }
  svg.querySelectorAll('title').forEach((node) => node.remove());
  prefixSvgIds(svg, floor);
  if (!svg.getAttribute('aria-label') && floorLabel) {
    svg.setAttribute('aria-label', floorLabel);
  }
  ensureSvgOverlayGroups(svg);
  return svg;
}

/**
 * Ensure an element matching selector exists inside parent, creating it with defaults if missing.
 * @param {Element} parent
 * @param {string} selector
 * @param {() => Element} createElement
 * @returns {Element}
 */
function ensureChild(parent, selector, createElement) {
  const existing = parent.querySelector(selector);
  if (existing) return existing;
  const created = createElement();
  parent.append(created);
  return created;
}

/**
 * Format a concise, accessible label describing a desk and its overlay state.
 * @param {Object} spot
 * @param {Object|null} analysis
 * @param {Object|string|null} [availStatus]
 * @returns {string}
 */
function buildSpotAriaLabel(spot, analysis, availStatus = null) {
  const parts = [
    spot.id,
    spot.furniture || 'Seat',
    spot.bookable ? 'bookable' : 'not bookable',
  ];
  if (analysis) {
    if (analysis.isExactFavourite) {
      parts.push(
        Number.isInteger(analysis.favouriteRank) && analysis.favouriteRank > 0
          ? `favourite #${analysis.favouriteRank}`
          : 'favourite',
      );
    } else if (Array.isArray(analysis.broadMatches) && analysis.broadMatches.length > 0) {
      parts.push('matches preference');
    }
    if (analysis.isExcluded) {
      parts.push('excluded type');
    }
    const bookingCount = Array.isArray(analysis.bookingsForSeat) ? analysis.bookingsForSeat.length : 0;
    if (bookingCount > 0) {
      parts.push(bookingCount === 1 ? 'recorded booking' : `${bookingCount} recorded bookings`);
    }
  }
  if (availStatus && typeof availStatus === 'object' && availStatus.checked && availStatus.label) {
    parts.push(availStatus.label);
  } else if (typeof availStatus === 'string' && availStatus && availStatus !== 'none') {
    parts.push(availStatus);
  }
  return parts.join(', ');
}

/**
 * Derive a readable floor label from the catalog floors metadata.
 * @param {Object} floorsMeta
 * @param {string} floor
 * @returns {string}
 */
function resolveFloorLabel(floorsMeta, floor) {
  const entry = floorsMeta?.[floor];
  if (typeof entry === 'string' && entry.trim()) return entry.trim();
  if (entry && typeof entry === 'object' && entry.name && entry.code) {
    return `${entry.name} (${entry.code})`;
  }
  return DEFAULT_FLOOR_LABELS[floor];
}

/**
 * Create an interactive 3D stacked / flat A09 library map controller.
 * @param {Object} options
 * @param {HTMLElement} options.stageWrap
 * @param {HTMLElement} options.stage
 * @param {(spot: Object|null) => void} [options.onSelectSpot]
 * @param {(mode: string, moveFocus: boolean) => void} [options.onModeChange]
 * @param {(zoom: number) => void} [options.onZoomChange]
 * @param {(error: Error) => void} [options.onError]
 * @param {Function|Object} [options.loader]
 */
export function createA09Map({
  stageWrap,
  stage,
  onSelectSpot,
  onModeChange,
  onZoomChange,
  onError,
  loader,
}) {
  if (!stageWrap || !stage) {
    throw new TypeError('createA09Map requires stageWrap and stage elements.');
  }

  let initialized = false;
  let destroyed = false;
  let initPromise = null;
  let currentMode = 'stacked';
  let zoom = 1;
  let active = null;
  let pinned = null;
  let resizeObserver = null;
  let abortController = null;

  let catalogVersion = 1;
  let catalogFloors = {};
  let catalogSpots = [];
  let byId = new Map();
  let byKey = new Map();
  let pendingOverlays = null;
  let currentOverlays = { profile: null, bookings: [], snapshot: null, availabilityFilter: 'all' };

  const layers = {};
  const floorSvgs = {};
  const groups = { eg: [], og: [] };
  const remembered = {};
  const spotElByKey = new Map();
  const spotRecordByEl = new WeakMap();
  let deskLabel = null;

  /** Return the interactive desk element matching node when in flat mode. */
  function activeSpot(node) {
    return currentMode === 'stacked' ? null : node?.closest?.('[data-spot-id]') ?? null;
  }

  /** Position the floating .desk-label above or below the inspected desk without clipping stageWrap. */
  function positionLabel() {
    if (!deskLabel || !active) return;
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
    const edgeX = (desk.left + desk.right - width) / 2;
    const x = Math.max(left + 6, Math.min(right - width - 6, edgeX));
    const above = desk.top - height - 6;
    const y = Math.max(top + 6, Math.min(bottom - height - 6, above < top + 6 ? desk.bottom + 6 : above));
    deskLabel.style.transform = `translate(${x - map.left}px, ${y - map.top}px)`;
  }

  /** Highlight a desk with focus contour and floating label, or clear when null. */
  function inspect(spot) {
    if (active === spot) return;
    if (active) {
      active.classList.remove('spot-active');
      active.closest('svg')?.querySelectorAll('.focus-contour path').forEach((path) => path.removeAttribute('d'));
    }
    active = spot ?? null;
    if (!deskLabel) return;

    deskLabel.setAttribute('aria-hidden', 'true');
    deskLabel.hidden = !active;
    if (!active) {
      deskLabel.textContent = '';
      return;
    }

    const outline = (active.querySelector('.spot-face') ?? active.querySelector('path'))?.getAttribute('d');
    if (outline) {
      active.closest('svg')?.querySelectorAll('.focus-contour path').forEach((path) => path.setAttribute('d', outline));
    }
    active.classList.add('spot-active');
    deskLabel.textContent = active.dataset.spotId || '';
    positionLabel();
  }

  /** Update the pinned desk state and notify onSelectSpot when selection changes. */
  function pinSpot(spot, { notify = true } = {}) {
    const next = spot ?? null;
    const changed = pinned !== next;
    if (pinned) pinned.classList.remove('spot-pinned');
    pinned = next;
    if (pinned) pinned.classList.add('spot-pinned');
    if (notify && changed) {
      onSelectSpot?.(pinned ? spotRecordByEl.get(pinned) ?? null : null);
    }
  }

  /** Move roving tabindex to a spot, focus it, and inspect it. */
  function focusSpot(spot, { preventScroll = false } = {}) {
    const floor = spot.closest('.floor-layer') === layers.eg ? 'eg' : 'og';
    remembered[floor] = spot;
    const layer = spot.closest('.floor-layer');
    layer?.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
    spot.setAttribute('tabindex', '0');
    spot.focus({ preventScroll });
    inspect(spot);
  }

  /** Apply zoom factor clamped to [1, 2.4]. */
  function setZoom(value) {
    const numeric = Number(value);
    const rounded = Number.isFinite(numeric) ? Math.round(numeric * 100) / 100 : 1;
    zoom = Math.min(2.4, Math.max(1, rounded));
    stage.style.setProperty('--zoom', String(zoom));
    onZoomChange?.(zoom);
    positionLabel();
    return zoom;
  }

  /** Switch map mode between 'stacked', 'eg', and 'og'. */
  function setMode(mode, moveFocus = false) {
    if (!MODES.includes(mode)) {
      throw new RangeError(`Unsupported map mode: ${mode}`);
    }
    pinSpot(null);
    inspect(null);
    currentMode = mode;

    stageWrap.closest('.map-shell')?.setAttribute('data-map-mode', mode);
    const mapRoot = stageWrap.closest('[data-map-root]');
    if (mapRoot) mapRoot.dataset.mode = mode;
    stageWrap.setAttribute('data-map-mode', mode);
    stage.setAttribute('data-map-mode', mode);
    stage.dataset.mode = mode;

    for (const floor of FLOORS) {
      const layer = layers[floor];
      if (!layer) continue;
      layer.inert = mode !== 'stacked' && mode !== floor;
      layer.setAttribute('aria-hidden', String(mode !== floor));
      layer.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
      if (mode === floor) {
        const target = remembered[floor] || groups[floor][0];
        target?.setAttribute('tabindex', '0');
      }
    }

    setZoom(1);
    onModeChange?.(mode, Boolean(moveFocus));
  }

  /** Return to stacked mode if currently inspecting a single floor. */
  function handleEscape() {
    if (currentMode === 'stacked') return false;
    setMode('stacked', true);
    return true;
  }

  /** Apply colour-state attributes and ARIA labels to desks, clearing icon markers. */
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
      const svg = floorSvgs[floor];
      const markersGroup = svg?.querySelector('.map-markers');

      for (const spotEl of groups[floor]) {
        const spotRecord = spotRecordByEl.get(spotEl);
        if (!spotRecord) continue;

        const analysis = analyzeSeat(spotRecord, currentOverlays.profile, currentOverlays.bookings);
        const isFav = Boolean(analysis?.isExactFavourite);
        const isBooked = Boolean(analysis?.bookingsForSeat?.length > 0);
        const isExcluded = Boolean(analysis?.isExcluded);

        let availAttr = 'none';
        let availDim = false;
        let availInfo = null;
        if (hasSnapshot) {
          availInfo = snapshotStatusForSeat(spotRecord.id, currentOverlays.snapshot);
          availAttr = availInfo.status;
          availDim = (currentOverlays.availabilityFilter === 'matches' && availAttr !== 'eligible')
            || availAttr === 'unknown';
        }

        spotEl.setAttribute('data-fav', String(isFav));
        spotEl.setAttribute('data-booked', String(isBooked));
        spotEl.setAttribute('data-excluded', String(isExcluded));
        spotEl.setAttribute('data-avail', availAttr);
        spotEl.setAttribute('data-avail-dim', String(availDim));
        spotEl.setAttribute('aria-label', buildSpotAriaLabel(spotRecord, analysis, availInfo));
      }

      if (markersGroup) {
        markersGroup.replaceChildren();
      }
    }
  }

  /** Handle click interactions for stacked floor selection, desk pinning, atrium, and click-outside. */
  function handleStageWrapClick(event) {
    const floor = event.target.closest('.floor-layer');
    if (currentMode === 'stacked') {
      if (floor) setMode(floor === layers.eg ? 'eg' : 'og', true);
      return;
    }

    const spot = activeSpot(event.target);
    if (spot) {
      pinSpot(spot);
      focusSpot(spot);
      return;
    }

    pinSpot(null);
    activeSpot(document.activeElement)?.blur();
    inspect(null);
    if (floor) return;

    // The upper balcony cutout is part of the flat plan but lets clicks reach EG when stacked.
    const atrium = layers[currentMode]?.querySelector('.atrium-interior');
    if (atrium && typeof atrium.isPointInFill === 'function' && typeof DOMPoint !== 'undefined') {
      const ctm = atrium.getScreenCTM?.();
      if (ctm) {
        const localPoint = new DOMPoint(event.clientX, event.clientY).matrixTransform(ctm.inverse());
        if (atrium.isPointInFill(localPoint)) return;
      }
    }
    setMode('stacked', true);
  }

  /** Handle spatial arrow-key navigation and Enter/Space pinning inside flat floor plans. */
  function handleStageKeyDown(event) {
    const spot = activeSpot(event.target);
    if (!spot) return;

    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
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

  /** Attach DOM, resize, and keyboard listeners using an AbortController for clean teardown. */
  function attachListeners() {
    abortController = new AbortController();
    const { signal } = abortController;

    stageWrap.addEventListener('scroll', positionLabel, { signal });
    stageWrap.addEventListener('click', handleStageWrapClick, { signal });

    stage.addEventListener('pointerover', (event) => {
      if (event.pointerType !== 'mouse') return;
      const spot = activeSpot(event.target);
      if (spot) inspect(spot);
    }, { signal });

    stage.addEventListener('pointerout', (event) => {
      if (event.pointerType !== 'mouse') return;
      const spot = activeSpot(event.target);
      if (spot && !activeSpot(event.relatedTarget)) {
        const focused = activeSpot(document.activeElement);
        let isFocusVisible = false;
        try {
          isFocusVisible = Boolean(focused?.matches?.(':focus-visible'));
        } catch {
          isFocusVisible = false;
        }
        inspect(isFocusVisible ? focused : pinned);
      }
    }, { signal });

    stage.addEventListener('focusin', (event) => {
      const spot = activeSpot(event.target);
      if (spot) inspect(spot);
    }, { signal });

    stage.addEventListener('focusout', (event) => {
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

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(positionLabel);
      resizeObserver.observe(stage);
    }
  }

  /** Load assets, populate stage DOM, wire spots, and set initial stacked mode. */
  async function runInit() {
    const { egSvgText, ogSvgText, catalog } = await loadMapAssets(loader);
    if (destroyed) return api;

    catalogVersion = catalog?.version ?? 1;
    catalogFloors = catalog?.floors ? { ...catalog.floors } : {};
    catalogSpots = Array.isArray(catalog?.spots) ? catalog.spots.map((spot) => ({ ...spot })) : [];
    byId = new Map();
    byKey = new Map();
    for (const spot of catalogSpots) {
      byId.set(spot.id, spot);
      byKey.set(normalizeKey(spot.id), spot);
    }

    const floorLabels = {
      eg: resolveFloorLabel(catalogFloors, 'eg'),
      og: resolveFloorLabel(catalogFloors, 'og'),
    };
    const svgTexts = { eg: egSvgText, og: ogSvgText };

    for (const floor of FLOORS) {
      layers[floor] = ensureChild(stage, `#layer-${floor}`, () => {
        const el = document.createElement('div');
        el.id = `layer-${floor}`;
        el.className = 'floor-layer';
        return el;
      });
      layers[floor].classList.add('floor-layer');
      floorSvgs[floor] = parseFloorSvg(svgTexts[floor], floor, floorLabels[floor]);
      layers[floor].replaceChildren(floorSvgs[floor]);
    }

    for (const floor of FLOORS) {
      const labelEl = ensureChild(stage, `.floor-label.${floor}`, () => {
        const el = document.createElement('span');
        el.className = `floor-label ${floor}`;
        el.setAttribute('aria-hidden', 'true');
        return el;
      });
      if (!labelEl.textContent.trim()) labelEl.textContent = floorLabels[floor];
    }

    deskLabel = ensureChild(stage, '.desk-label', () => {
      const el = document.createElement('span');
      el.className = 'desk-label';
      return el;
    });
    deskLabel.setAttribute('aria-hidden', 'true');
    deskLabel.hidden = true;

    spotElByKey.clear();
    for (const floor of FLOORS) {
      const spots = [...layers[floor].querySelectorAll('[data-spot-id]')];
      groups[floor] = spots;
      for (const spotEl of spots) {
        const spotId = spotEl.dataset.spotId || '';
        const key = normalizeKey(spotId);
        const record = byKey.get(key) ?? {
          id: spotId,
          floor,
          floorLabel: floorLabels[floor],
          x: NaN,
          y: NaN,
          shape: '',
          bookable: spotEl.dataset.bookable === 'true',
          furniture: spotEl.dataset.furniture || 'Seat',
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
    getMode: () => currentMode,
    getZoom: () => zoom,
    getCatalog: () => ({
      version: catalogVersion,
      floors: { ...catalogFloors },
      spots: catalogSpots.map((spot) => ({ ...spot })),
      byId: new Map(byId),
    }),
    getPinnedSpot: () => (pinned ? { ...(spotRecordByEl.get(pinned) ?? {}) } : null),
    clearSelection() {
      pinSpot(null);
      activeSpot(document.activeElement)?.blur();
      inspect(null);
    },
    selectSpotById(seatId, { switchFloor = true, moveFocus = false } = {}) {
      if (!initialized || !seatId) {
        return { ok: false, reason: 'unmapped', seatId };
      }
      const key = normalizeKey(String(seatId));
      const spotRecord = byKey.get(key);
      const spotEl = spotElByKey.get(key);
      if (!spotRecord || !spotEl) {
        return { ok: false, reason: 'unmapped', seatId };
      }
      if (currentMode !== spotRecord.floor) {
        if (!switchFloor) {
          return { ok: false, reason: 'wrong-floor', seatId, spot: { ...spotRecord } };
        }
        setMode(spotRecord.floor, false);
      }
      remembered[spotRecord.floor] = spotEl;
      layers[spotRecord.floor]?.querySelector('[tabindex="0"]')?.setAttribute('tabindex', '-1');
      spotEl.setAttribute('tabindex', '0');

      pinSpot(spotEl);
      inspect(spotEl);
      spotEl.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
      positionLabel();
      if (moveFocus) {
        spotEl.focus({ preventScroll: true });
      }
      return { ok: true, spot: { ...spotRecord } };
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
