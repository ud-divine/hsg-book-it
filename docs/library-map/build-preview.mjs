#!/usr/bin/env node
// Embed the generated plans in a self-contained preview. No live data or requests.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const W = 1040;
const H = 800;
const stack = { size: .84, squash: .56, shear: -24, rise: 68 };
const floors = {
  eg: { name: 'Ground floor', code: 'EG', file: 'A09-ground-floor.svg' },
  og: { name: 'Upper floor', code: 'OG', file: 'A09-upper-floor.svg' },
};
const key = [
  ['#437761', 'Bookable table'], ['#245443', 'Individual box'],
  ['#B5B3A8', 'Not bookable'], ['#DFE2D9', 'Book aisles'],
];

function floorSvg(file, floor) {
  return fs.readFileSync(path.join(dir, file), 'utf8')
    .replace(/<rect id="svg-backdrop"[^>]*\/>\s*|<g id="layer-header">[\s\S]*?<\/g>\s*/g, '')
    .replace(/<g id="layer-legend"[\s\S]*?(?=<\/svg>)/, '')
    .replace(/<title>[^<]*<\/title>/g, '') // The preview supplies unboxed, immediate spot labels.
    .replace(/(\sid="|url\(#)([\w-]+)/g, '$1' + floor + '-$2')
    .replace(/aria-labelledby="map-title map-desc"/, `aria-labelledby="${floor}-map-title ${floor}-map-desc"`)
    .replace('role="img"', 'role="group"')
    .replace('<svg ', '<svg class="floor-svg" ')
    .replace('</svg>', '<g class="focus-contour" aria-hidden="true"><path/><path/></g></svg>');
}

const floorControls = [['stack', 'Stacked'], ...Object.entries(floors).map(([id, { name, code }]) =>
  [id, name + ' (' + code + ')'])].map(([id, title]) =>
  `<button id="btn-${id}" type="button" aria-pressed="${id === 'stack'}">${title}</button>`).join('');
const floorLabels = Object.entries(floors).map(([id, { name, code }]) =>
  `<span class="floor-label ${id}" aria-hidden="true"><span class="floor-code">${code}</span>${name}</span>`).join('');

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>HSG Library A09 | Floor map</title>
<link rel="icon" href="data:,">
<style>
  :root {
    --bg: #f3f3ef;
    --surface: #fdfdfa;
    --ink: #202824;
    --muted: #506059;
    --line: #d8ded6;
    --accent: #285b49;
    --focus: #21483a;
    font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
    color: var(--ink);
    background: var(--bg);
  }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; }
  button { font: inherit; color: inherit; }
  button:focus-visible { outline: 2px solid var(--focus); outline-offset: 2px; }
  .topbar {
    display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap;
    gap: 20px 32px; padding: 22px clamp(16px, 3.4vw, 48px);
    background: var(--surface); border-bottom: 1px solid var(--line);
  }
  .eyebrow { margin: 0 0 5px; font-size: 12px; color: var(--muted); font-weight: 650; }
  h1 { margin: 0; font-size: clamp(24px, 2.6vw, 34px); line-height: 1.1; letter-spacing: -.045em; }
  .subtitle { margin: 4px 0 0; font-size: 13px; color: var(--muted); }
  .controls, .floor-controls, .zoom-group { display: flex; flex-wrap: wrap; align-items: center; }
  .controls { gap: 8px 20px; }
  button {
    min-height: 44px; cursor: pointer; border: 0; background: transparent;
    padding: 8px 12px;
  }
  button:hover { background: #ebeee8; }
  button:disabled { opacity: .5; cursor: default; background: transparent; }
  .floor-controls { border-bottom: 1px solid var(--line); }
  .floor-controls button { border-bottom: 2px solid transparent; margin-bottom: -1px; }
  .floor-controls button[aria-pressed="true"] { color: var(--accent); border-color: currentColor; }
  .zoom-group { border: 1px solid var(--line); border-radius: 4px; }
  .zoom-group button { min-width: 44px; font-variant-numeric: tabular-nums; }
  .zoom-group button + button { border-left: 1px solid var(--line); }
  .workspace { display: grid; grid-template-columns: minmax(0, 1fr) 300px; min-height: calc(100vh - 104px); }
  .stage-wrap {
    min-width: 0; min-height: 55vh; overflow: auto; container-type: inline-size;
    padding: 10px;
  }
  .stage {
    position: relative; isolation: isolate; width: calc(min(1100px, 100cqw) * var(--zoom, 1));
    aspect-ratio: ${W} / ${H}; margin: 0 auto;
  }
  .floor-layer {
    position: absolute; inset: 0;
    transition: transform 320ms cubic-bezier(.2,.75,.2,1), opacity 180ms ease;
    transform-origin: center;
  }
  .floor-layer, .floor-svg { pointer-events: none; }
  .floor-svg { width: 100%; height: 100%; display: block; overflow: visible; }
  .floor-label {
    position: absolute; left: 12%; display: none; gap: .65em; align-items: baseline;
    font-size: clamp(12px, 1.25vw, 14px); font-weight: 500; color: var(--muted);
    pointer-events: none; z-index: 5;
  }
  .floor-code { font-weight: 750; color: var(--ink); }
  .floor-label.og { top: 18%; }
  .floor-label.eg { bottom: 17%; }
  .slab-top { pointer-events: visibleFill; }
  body[data-mode="eg"] #layer-eg [data-spot-id], body[data-mode="og"] #layer-og [data-spot-id] {
    pointer-events: bounding-box; cursor: pointer;
  }
  body[data-mode="stacked"] .floor-svg { filter: drop-shadow(0 8px 6px rgba(32,43,36,.12)); }
  body[data-mode="stacked"] .slab-top { cursor: pointer; }
  body[data-mode="stacked"] .slab-relief, body[data-mode="stacked"] .well-relief,
  body[data-mode="stacked"] .object-relief { visibility: visible; }
  body[data-mode="stacked"] .floor-label { display: flex; }
  body[data-mode="stacked"] #eg-layer-entrance text { display: none; }
  body[data-mode="stacked"] #layer-eg {
    transform: translateY(${stack.rise / H * 100}%) skewX(${stack.shear}deg) scale(${stack.size}, ${stack.size * stack.squash});
    z-index: 2;
  }
  body[data-mode="stacked"] #layer-og {
    transform: translateY(${-stack.rise / H * 100}%) skewX(${stack.shear}deg) scale(${stack.size}, ${stack.size * stack.squash});
    z-index: 4;
  }
  body[data-mode="eg"] #layer-og, body[data-mode="og"] #layer-eg {
    opacity: 0; pointer-events: none;
    transform: translateY(var(--exit)) skewX(${stack.shear}deg) scale(.85,.5);
  }
  body[data-mode="eg"] #layer-og .slab-top, body[data-mode="og"] #layer-eg .slab-top { pointer-events: none; }
  #layer-eg { --exit: 16%; }
  #layer-og { --exit: -16%; }
  .desk-label {
    position: absolute; z-index: 6; pointer-events: none; white-space: nowrap;
    top: 0; left: 0; color: var(--ink); font-size: 14px; font-weight: 750;
    font-variant-numeric: tabular-nums;
    text-shadow: 0 0 2px white, 0 0 3px white, 1px 0 white, -1px 0 white, 0 1px white, 0 -1px white;
  }
  .focus-contour { fill: none; pointer-events: none; stroke-linejoin: round; }
  .focus-contour path { vector-effect: non-scaling-stroke; }
  .focus-contour path:first-child { stroke: var(--surface); stroke-width: 6px; }
  .focus-contour path:last-child { stroke: var(--focus); stroke-width: 2.25px; }
  [data-spot-id]:focus { outline: none; }
  .sidebar {
    background: var(--surface); border-left: 1px solid var(--line);
    padding: 29px clamp(18px, 2.2vw, 32px);
  }
  .sidebar section + section, .sidebar footer { padding-top: 19px; border-top: 1px solid var(--line); }
  .sidebar section, .sidebar footer { padding-bottom: 21px; }
  .sidebar h2 { margin: 0 0 12px; font-size: 14px; font-weight: 700; }
  .sidebar p { margin: 0; }
  .note, .seat-context { color: var(--muted); font-size: 13px; }
  .seat-readout { min-height: 108px; }
  .sidebar .seat-id {
    margin: 3px 0 3px; font-size: 24px; line-height: 1.15; font-weight: 700; letter-spacing: -.035em;
    font-variant-numeric: tabular-nums; overflow-wrap: anywhere;
  }
  .legend { list-style: none; margin: 0; padding: 0; display: grid; gap: 11px; font-size: 13px; }
  .legend li { display: flex; align-items: center; gap: 10px; }
  .swatch { width: 14px; height: 10px; border-radius: 2px; flex: none; }
  @media (max-width: 800px) {
    .workspace { grid-template-columns: 1fr; min-height: auto; }
    .stage-wrap { min-height: auto; }
    .sidebar { border-left: 0; border-top: 1px solid var(--line); padding-top: 20px; }
  }
  @media (max-width: 460px) {
    .topbar { gap: 12px; padding-block: 16px; }
    .floor-controls button { padding-inline: 8px; font-size: 13px; }
    .floor-label.og { top: 15%; }
    .floor-label.eg { bottom: 11%; }
  }
  @media (prefers-reduced-motion: reduce) { .floor-layer { transition: none; } }
</style>
</head>
<body data-mode="stacked">
  <header class="topbar">
    <div>
      <p class="eyebrow">HSG Library · A09</p>
      <h1>Floor map</h1>
      <p class="subtitle">Not live availability</p>
    </div>
    <div class="controls">
      <div class="floor-controls" role="group" aria-label="Map view">
        ${floorControls}
      </div>
      <div id="zoom-group" class="zoom-group" role="group" aria-label="Map zoom" hidden>
        <button id="zoom-out" type="button" aria-label="Zoom out">−</button>
        <button id="zoom-reset" type="button" aria-label="Reset zoom">100%</button>
        <button id="zoom-in" type="button" aria-label="Zoom in">+</button>
      </div>
    </div>
  </header>

  <div class="workspace">
    <main class="stage-wrap" id="stage-wrap" aria-label="Floor map">
      <div class="stage" id="stage">
        ${floorLabels}
        ${Object.entries(floors).map(([id, { file }]) =>
          `<div id="layer-${id}" class="floor-layer">${floorSvg(file, id)}</div>`).join('')}
        <span class="desk-label" aria-hidden="true" hidden></span>
      </div>
    </main>

    <aside class="sidebar" aria-label="Desk details and legend">
      <section>
        <h2>Desk details</h2>
        <div class="seat-readout">
          <p class="note" id="seat-hint">Choose a floor to inspect desks.</p>
          <div id="seat-meta" hidden>
            <p class="seat-context" id="seat-floor"></p>
            <p class="seat-id" id="seat-id"></p>
            <p class="note" id="seat-type"></p>
          </div>
        </div>
      </section>
      <section>
        <h2>Map key</h2>
        <ul class="legend">${key.map(([color, name]) =>
          `<li><span class="swatch" aria-hidden="true" style="background:${color}"></span>${name}</li>`).join('')}</ul>
      </section>
      <footer class="note">
        <p>Approximate floor plan. This preview does not show live availability or reserve desks.</p>
      </footer>
    </aside>
  </div>

<script>
  const find = (id) => document.getElementById(id);
  const stageWrap = find('stage-wrap');
  const stage = find('stage');
  const zoomGroup = find('zoom-group');
  const zoomReset = find('zoom-reset');
  const buttons = { stacked: find('btn-stack'), eg: find('btn-eg'), og: find('btn-og') };
  const layers = { eg: find('layer-eg'), og: find('layer-og') };
  const seatHint = find('seat-hint');
  const seatMeta = find('seat-meta');
  const label = stage.querySelector('.desk-label');
  const floorNames = ${JSON.stringify(Object.fromEntries(Object.entries(floors).map(([id, { name, code }]) =>
    [id, name + ' (' + code + ')'])))};
  const remembered = {};
  const groups = Object.fromEntries(Object.entries(layers).map(([floor, layer]) => {
    const spots = [...layer.querySelectorAll('[data-spot-id]')];
    for (const spot of spots) {
      const { spotId, furniture, bookable } = spot.dataset;
      spot.setAttribute('role', 'button');
      spot.setAttribute('aria-label', spotId + ', ' + furniture + ', ' + (bookable === 'true' ? 'bookable' : 'not bookable'));
      spot.setAttribute('tabindex', -1);
    }
    return [floor, spots];
  }));
  const directions = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  let active;
  let pinned;
  let zoom = 1;

  function setZoom(value) {
    zoom = Math.min(2.4, Math.max(1, value));
    stage.style.setProperty('--zoom', zoom);
    zoomReset.textContent = Math.round(zoom * 100) + '%';
    find('zoom-out').disabled = zoom === 1;
    find('zoom-in').disabled = zoom === 2.4;
  }

  function positionLabel() {
    if (!active) return;
    const desk = active.getBoundingClientRect();
    const map = stage.getBoundingClientRect();
    const view = stageWrap.getBoundingClientRect();
    const left = Math.max(map.left, view.left);
    const right = Math.min(map.right, view.left + stageWrap.clientWidth);
    const top = Math.max(map.top, view.top);
    const bottom = Math.min(map.bottom, view.top + stageWrap.clientHeight);
    label.hidden = desk.right <= left || desk.left >= right || desk.bottom <= top || desk.top >= bottom;
    if (label.hidden) return;
    const width = label.offsetWidth;
    const height = label.offsetHeight;
    const edgeX = (desk.left + desk.right - width) / 2;
    const x = Math.max(left + 6, Math.min(right - width - 6, edgeX));
    const above = desk.top - height - 6;
    const y = Math.max(top + 6, Math.min(bottom - height - 6, above < top + 6 ? desk.bottom + 6 : above));
    label.style.transform = 'translate(' + (x - map.left) + 'px,' + (y - map.top) + 'px)';
  }

  function inspect(spot) {
    if (active === spot) return;
    if (active) {
      active.classList.remove('spot-active');
      active.closest('svg').querySelectorAll('.focus-contour path').forEach(path => path.removeAttribute('d'));
    }
    active = spot;
    seatMeta.hidden = !active;
    seatHint.hidden = !!active;
    label.hidden = !active;
    if (!active) {
      for (const id of ['seat-id', 'seat-floor', 'seat-type']) find(id).textContent = '';
      label.textContent = '';
      return;
    }
    const { spotId, furniture, bookable } = active.dataset;
    const outline = (active.querySelector('.spot-face') ?? active.querySelector('path')).getAttribute('d');
    active.closest('svg').querySelectorAll('.focus-contour path').forEach(path => path.setAttribute('d', outline));
    active.classList.add('spot-active');
    label.textContent = spotId;
    find('seat-floor').textContent = floorNames[document.body.dataset.mode];
    find('seat-id').textContent = spotId;
    find('seat-type').textContent = bookable === 'true' ? furniture + ' · Bookable type' : 'Not bookable';
    positionLabel();
  }

  new ResizeObserver(positionLabel).observe(stage);
  stageWrap.addEventListener('scroll', positionLabel);

  function setMode(mode, moveFocus = false) {
    pinned = null;
    inspect(null);
    document.body.dataset.mode = mode;
    zoomGroup.hidden = mode === 'stacked';
    for (const [key, button] of Object.entries(buttons)) button.setAttribute('aria-pressed', key === mode);
    for (const [floor, layer] of Object.entries(layers)) {
      layer.inert = mode !== 'stacked' && mode !== floor;
      layer.setAttribute('aria-hidden', String(mode !== floor));
      const current = layer.querySelector('[tabindex="0"]');
      if (current) current.setAttribute('tabindex', -1);
      if (mode === floor) (remembered[floor] || groups[floor][0]).setAttribute('tabindex', 0);
    }
    seatHint.textContent = mode === 'stacked'
      ? 'Choose a floor to inspect desks.'
      : 'Hover over or tap a desk. With a keyboard, use Tab and the arrow keys.';
    setZoom(1);
    if (moveFocus) buttons[mode].focus({ preventScroll: true });
  }

  function focusSpot(spot) {
    remembered[document.body.dataset.mode] = spot;
    const layer = spot.closest('.floor-layer');
    layer.querySelector('[tabindex="0"]')?.setAttribute('tabindex', -1);
    spot.setAttribute('tabindex', 0);
    spot.focus();
    inspect(spot);
  }

  for (const [mode, button] of Object.entries(buttons)) button.addEventListener('click', () => setMode(mode));
  find('zoom-in').addEventListener('click', () => setZoom(Math.round((zoom + .2) * 10) / 10));
  find('zoom-out').addEventListener('click', () => setZoom(Math.round((zoom - .2) * 10) / 10));
  zoomReset.addEventListener('click', () => setZoom(1));

  function activeSpot(node) {
    return document.body.dataset.mode === 'stacked' ? null : node?.closest?.('[data-spot-id]');
  }

  stageWrap.addEventListener('click', (event) => {
    const mode = document.body.dataset.mode;
    const floor = event.target.closest('.floor-layer');
    if (mode === 'stacked') {
      if (floor) setMode(floor === layers.eg ? 'eg' : 'og', true);
      return;
    }
    const spot = activeSpot(event.target);
    if (spot) {
      pinned = spot;
      focusSpot(spot);
      return;
    }
    pinned = null;
    activeSpot(document.activeElement)?.blur();
    inspect(null);
    if (floor) return;
    // The upper balcony cutout is part of the flat plan but lets clicks reach EG when stacked.
    const atrium = layers[mode].querySelector('.atrium-interior');
    if (atrium) {
      const localPoint = new DOMPoint(event.clientX, event.clientY).matrixTransform(atrium.getScreenCTM().inverse());
      if (atrium.isPointInFill(localPoint)) return;
    }
    setMode('stacked', true);
  });

  stage.addEventListener('pointerover', (event) => {
    if (event.pointerType !== 'mouse') return;
    const spot = activeSpot(event.target);
    if (spot) inspect(spot);
  });
  stage.addEventListener('pointerout', (event) => {
    if (event.pointerType !== 'mouse') return;
    const spot = activeSpot(event.target);
    if (spot && !activeSpot(event.relatedTarget)) {
      const focused = activeSpot(document.activeElement);
      inspect(focused?.matches(':focus-visible') ? focused : pinned);
    }
  });
  stage.addEventListener('focusin', (event) => {
    const spot = activeSpot(event.target);
    if (spot) inspect(spot);
  });
  stage.addEventListener('focusout', (event) => {
    if (!activeSpot(event.relatedTarget)) inspect(pinned);
  });
  stage.addEventListener('keydown', (event) => {
    const spot = activeSpot(event.target);
    const direction = directions[event.key];
    if (!spot) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      pinned = spot;
      inspect(spot);
      return;
    }
    if (!direction) return;
    const [dx, dy] = direction;
    const { x, y, width, height } = spot.getBBox();
    let nearest;
    let distance = Infinity;
    for (const next of groups[document.body.dataset.mode]) {
      const box = next.getBBox();
      const vx = box.x + box.width / 2 - x - width / 2;
      const vy = box.y + box.height / 2 - y - height / 2;
      const ahead = vx * dx + vy * dy;
      const score = ahead + 2.5 * Math.abs(vx * dy - vy * dx);
      if (ahead > .5 && score < distance) [nearest, distance] = [next, score];
    }
    if (nearest) {
      event.preventDefault();
      focusSpot(nearest);
    }
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && document.body.dataset.mode !== 'stacked') setMode('stacked', true);
  });
  setMode('stacked');
</script>
</body>
</html>
`;

fs.writeFileSync(path.join(dir, 'map-preview.html'), html, 'utf8');
console.log('Wrote docs/library-map/map-preview.html', Math.round(Buffer.byteLength(html, 'utf8') / 1024), 'KB');
