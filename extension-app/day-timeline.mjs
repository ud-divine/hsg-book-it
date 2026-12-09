// Vertical one-desk day column. Pure maths is exported for tests; renderDayTimeline only builds DOM nodes.
export const PX_PER_HOUR = 22;
export const MIN_LABEL_PX = 20;

const toMin = (t) => { const [h, m] = String(t).split(':').map(Number); return h * 60 + m; };
const toTime = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const range = (a, b) => `${a}–${b}`;

/** Merge consecutive slices with the same state; input order does not matter, gaps stay gaps. */
export function mergeSlices(slices) {
  const out = [];
  for (const s of [...(slices ?? [])].sort((a, b) => toMin(a.start) - toMin(b.start))) {
    const last = out[out.length - 1];
    if (last && last.state === s.state && last.end === s.start) last.end = s.end;
    else out.push({ start: s.start, end: s.end, state: s.state });
  }
  return out;
}

/** Pixel offset of a time inside the column, clamped to [from, to]. */
export function timeToPx(time, from = '08:00', to = '22:00') {
  const m = Math.min(Math.max(toMin(time), toMin(from)), toMin(to));
  return ((m - toMin(from)) * PX_PER_HOUR) / 60;
}

export const showLabel = (heightPx) => heightPx >= MIN_LABEL_PX;

/** WCAG relative luminance and contrast ratio from #rrggbb hex. */
export function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
export function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// Text on --status-free is always --label (not white): white is 3.9:1 on #3A86C8 and 2.3:1 on #2DC26B,
// dark #1d1d1f is 4.4:1 and 7.3:1, so dark wins for both colours and no runtime check is needed.
const BLOCKS = {
  returned: { text: 'Free' },
  'not-returned': { text: 'Not listed' },
  mine: { text: 'Your booking' },
  unknown: { text: 'Not checked' },
  pending: { text: 'Checking…' },
  past: { text: '', a11y: 'Past' },
};

function el(tag, cls, text, style) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  if (style) n.style.cssText = style;
  return n;
}

export function renderDayTimeline(host, { from = '08:00', to = '22:00', slices, bookings = [], windows = [], selectedWindow, now } = {}) {
  const px = (t) => timeToPx(t, from, to);
  const total = px(to);
  const root = el('div', 'dt', '', `height:${total}px`);

  // Hour lines and labels (every 2 hours), decorative.
  for (let m = toMin(from); m <= toMin(to); m += 60) {
    const y = ((m - toMin(from)) * PX_PER_HOUR) / 60;
    root.append(el('div', 'dt-line', '', `top:${y}px`));
    if ((m - toMin(from)) % 120 === 0) root.append(el('div', 'dt-hour', toTime(m), `top:${y}px`));
  }
  for (const n of root.children) n.setAttribute('aria-hidden', 'true');

  const list = el('ol', 'dt-blocks');
  for (const b of mergeSlices(slices)) {
    const def = BLOCKS[b.state] ?? BLOCKS.unknown;
    const top = px(b.start);
    const h = px(b.end) - top;
    if (h <= 0) continue;
    const li = el('li', 'dt-block', '', `top:${top}px;height:${h}px`);
    li.dataset.state = b.state;
    const r = range(b.start, b.end);
    li.append(el('span', 'sr-only', `${r}, ${def.a11y ?? def.text}`));
    if (def.text && showLabel(h)) {
      const t = el('span', 'dt-text');
      t.setAttribute('aria-hidden', 'true');
      t.append(def.text, ' ', el('span', 'dt-range', r));
      li.append(t);
    }
    list.append(li);
  }
  root.append(list);

  // Overlays carry no text: block labels already name the state, and the caller shows the study window.
  const overlay = (cls, a, b, style = '') => {
    const top = px(a);
    const h = px(b) - top;
    if (h <= 0) return;
    const box = el('div', cls, '', `top:${top}px;height:${h}px;${style}`);
    box.setAttribute('aria-hidden', 'true');
    root.append(box);
  };
  for (const w of windows) {
    const sel = selectedWindow && selectedWindow.start === w.start && selectedWindow.end === w.end;
    overlay(`dt-study${sel ? ' is-selected' : ''}`, w.start, w.end);
  }
  for (const b of bookings) overlay('dt-mine', b.start, b.end);

  if (now && toMin(now) >= toMin(from) && toMin(now) <= toMin(to)) {
    root.append(el('div', 'dt-now', '', `top:${px(now)}px`));
    root.lastChild.setAttribute('aria-hidden', 'true');
  }
  host.replaceChildren(root);
}
