/*
 * Apple Calendar-style week grid for study windows. Plain DOM, no dependencies.
 * Pure helpers (time maths, draft rules, editor placement) are exported for node:test; the DOM part is not.
 */

export const HOUR_PX = 44;
export const MIN_PX = HOUR_PX / 60; // 11px per 15 minutes
export const QUARTER_PX = MIN_PX * 15;
const NARROW_PX = 640;
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/* ---------- Pure helpers ---------- */

export function toMinutes(time) {
  const [h, m] = String(time).split(':').map(Number);
  return h * 60 + m;
}

export function fromMinutes(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

// Exact position, so a non-quarter window like 09:10 is drawn precisely.
export function timeToY(time, from = '00:00') {
  return (toMinutes(time) - toMinutes(from)) * MIN_PX;
}

// Raw (unsnapped) minutes at a y offset; drags use this so the draft follows the pointer 1:1.
export function yToMinutes(y, from = '00:00') {
  return toMinutes(from) + y / MIN_PX;
}

export function yToTime(y, from = '00:00', to = '24:00') {
  const minutes = toMinutes(from) + Math.round(y / QUARTER_PX) * 15;
  return fromMinutes(Math.min(toMinutes(to), Math.max(toMinutes(from), minutes)));
}

// Quarter hours 06:00..23:45, plus any current non-quarter value so editing never changes it silently.
export function quarterOptions(extra = []) {
  const set = new Set();
  for (let m = 6 * 60; m < 24 * 60; m += 15) set.add(m);
  for (const t of extra) if (t) set.add(toMinutes(t));
  return [...set].sort((a, b) => a - b).map(fromMinutes);
}

// Drag from anchor to pointer (raw minutes, either order). Snaps outward to quarters, min 15, clamped to the grid.
export function normaliseDraft(anchorMin, pointerMin, fromMin, toMin) {
  let start = Math.floor(Math.min(anchorMin, pointerMin) / 15) * 15;
  let end = Math.ceil(Math.max(anchorMin, pointerMin) / 15) * 15;
  start = Math.max(start, fromMin);
  end = Math.min(end, toMin);
  if (end - start < 15) {
    if (start + 15 <= toMin) end = start + 15;
    else { end = toMin; start = toMin - 15; }
  }
  return { start: fromMinutes(start), end: fromMinutes(end) };
}

// A click without movement: one hour from the clicked quarter.
export function quickDraft(anchorMin, fromMin, toMin) {
  const start = Math.max(fromMin, Math.min(Math.floor(anchorMin / 15) * 15, toMin - 60));
  return { start: fromMinutes(start), end: fromMinutes(Math.min(start + 60, toMin)) };
}

// Seats "+": two hours from the end of the day's last window (09:00 on an empty day), never before now today.
export function nextWindowDraft(windows, date, now) {
  let start = windows.length ? Math.max(...windows.map((w) => toMinutes(w.end))) : 9 * 60;
  if (date === now.date) start = Math.max(start, Math.ceil((toMinutes(now.time) + 1) / 15) * 15);
  start = Math.min(start, 23 * 60 + 30);
  return { start: fromMinutes(start), end: fromMinutes(Math.min(start + 120, 23 * 60 + 45)) };
}

/*
 * Place the editor next to the anchor without covering it. Rects are { left, top, right, bottom }.
 * Order: right, left, below, above; if nothing fits, the roomier side, clamped.
 */
export function positionEditor({ anchor, size, bounds, gap = 8 }) {
  const { width: w, height: h } = size;
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(v, hi));
  const top = clamp(anchor.top, bounds.top, bounds.bottom - h);
  const sideLeft = (left) => clamp(left, bounds.left, bounds.right - w);
  const right = anchor.right + gap;
  const left = anchor.left - gap - w;
  if (right + w <= bounds.right) return { left: right, top, side: 'right' };
  if (left >= bounds.left) return { left, top, side: 'left' };
  const x = sideLeft(anchor.left);
  if (anchor.bottom + gap + h <= bounds.bottom) return { left: x, top: anchor.bottom + gap, side: 'below' };
  if (anchor.top - gap - h >= bounds.top) return { left: x, top: anchor.top - gap - h, side: 'above' };
  const roomRight = bounds.right - anchor.right;
  const roomLeft = anchor.left - bounds.left;
  return roomRight >= roomLeft
    ? { left: sideLeft(right), top, side: 'right' }
    : { left: sideLeft(left), top, side: 'left' };
}

export function dateLabels(date) {
  const [y, m, d] = date.split('-').map(Number);
  const weekday = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  const month = MONTHS[m - 1];
  return { weekday, long: `${weekday} ${d} ${month}`, short: `${weekday.slice(0, 3)} ${d} ${month.slice(0, 3)}` };
}

/* ---------- DOM ---------- */

const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, className, attrs = {}) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else node.setAttribute(k, v);
  }
  return node;
}

function repeatGlyph() {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('class', 'wc-glyph');
  svg.setAttribute('aria-hidden', 'true');
  for (const d of ['M3 7a5 5 0 0 1 8.5-3.2L13 5.3', 'M13 2.5v3h-3', 'M13 9a5 5 0 0 1-8.5 3.2L3 10.7', 'M3 13.5v-3h3']) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  }
  return svg;
}


let forms = 0;

/**
 * The study-window form shared by the week calendar and the Seats page.
 * onClose(reason, times) runs after a save ('saved', { date, start, end }), a delete ('deleted') or Cancel ('cancel').
 * Enter on a time field saves, so a quick change is: open, pick a time, Enter.
 */
export function createWindowForm({ date, win = null, draftTimes, onSave, onDelete, onClose }) {
  const labels = dateLabels(date);
  const isNew = !win;
  const original = win ? { start: win.start, end: win.end } : null;
  const repeat0 = win ? win.repeat : 'date';

  const dom = el('div', 'wc-editor', { role: 'dialog', 'aria-label': `${isNew ? 'New study window' : 'Edit study window'}, ${labels.long}` });
  dom.append(el('h2', 'section-title', { text: isNew ? 'New study window' : 'Study window' }), el('p', 'caption', { text: labels.long }));

  const makeSelect = (name, value) => {
    const label = el('label', '', { text: name });
    const sel = el('select');
    for (const t of quarterOptions([win?.start, win?.end])) sel.append(el('option', '', { value: t, text: t }));
    sel.value = value;
    label.append(sel);
    return { label, sel };
  };
  const from = makeSelect('From', win ? win.start : draftTimes?.start ?? '09:00');
  const to = makeSelect('To', win ? win.end : draftTimes?.end ?? '11:00');
  from.sel.addEventListener('change', () => {
    if (toMinutes(to.sel.value) <= toMinutes(from.sel.value)) {
      const next = [...to.sel.options].find((o) => toMinutes(o.value) > toMinutes(from.sel.value));
      if (next) to.sel.value = next.value;
    }
  });
  const times = el('div', 'wc-times');
  times.append(from.label, to.label);

  const group = el('div', 'wc-repeat', { role: 'radiogroup', 'aria-label': 'Repeat' });
  const radios = {};
  for (const [value, text] of [['date', `Only on ${labels.short}`], ['weekly', `Every ${labels.weekday}`]]) {
    const label = el('label', 'check wc-radio');
    const input = el('input', '', { type: 'radio', name: `wc-repeat-${++forms}`, value });
    input.checked = value === repeat0;
    radios[value] = input;
    label.append(input, document.createTextNode(text));
    group.append(label);
  }

  const error = el('p', 'message', { role: 'alert' });
  const actions = el('div', 'wc-actions');
  dom.append(times, group, error, actions);

  const showError = (message) => { error.textContent = message; if (message) error.dataset.error = 'true'; else delete error.dataset.error; };
  const busy = (on) => { for (const b of dom.querySelectorAll('button, select, input')) b.disabled = on; };
  const finishDelete = (scope) => async () => {
    busy(true);
    try {
      await onDelete({ date, start: original.start, end: original.end, scope });
      onClose('deleted');
    } catch (err) { showError(err?.message || 'Could not delete.'); busy(false); }
  };
  const submit = async () => {
    const start = from.sel.value;
    const end = to.sel.value;
    if (toMinutes(end) <= toMinutes(start)) { showError('End time must be after start time.'); return; }
    showError('');
    busy(true);
    const repeat = radios.weekly.checked ? 'weekly' : 'date';
    try {
      await onSave({ date, start, end, repeat, ...(original ? { original } : {}) });
      onClose('saved', { date, start, end });
    } catch (err) { showError(err?.message || 'Could not save.'); busy(false); }
  };
  const button = (cls, text, handler) => { const b = el('button', cls, { type: 'button', text }); b.addEventListener('click', handler); return b; };
  const mainActions = () => {
    const row = [];
    if (original) {
      row.push(button('button-plain button-danger', 'Delete', original.repeat === 'date' || repeat0 === 'date' ? finishDelete('date') : () => {
        actions.replaceChildren(
          button('button-plain button-danger', 'Delete this day only', finishDelete('date')),
          button('button-plain button-danger', `Delete every ${labels.weekday}`, finishDelete('weekly')),
          button('button-plain', 'Back', () => { actions.replaceChildren(...mainActions()); actions.querySelector('button').focus(); }),
        );
        actions.querySelector('button').focus();
      }));
    }
    row.push(el('span', 'wc-spacer'), button('button-plain', 'Cancel', () => onClose('cancel')), button('button-primary', 'Save', submit));
    return row;
  };
  actions.replaceChildren(...mainActions());
  dom.addEventListener('submit', (e) => e.preventDefault());
  dom.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.tagName === 'SELECT') { e.preventDefault(); submit(); }
  });
  return { dom, focus: () => from.sel.focus({ preventScroll: true }) };
}

export function createWeekCalendar(host, { onSave, onDelete, onReset }) {
  host.classList.add('week-calendar-host');

  let model = { days: [], from: '07:00', to: '23:00' };
  let activeDate = null;
  let narrow = false;
  let editor = null; // { date, win, dom }
  let openAfter = null; // block to open the editor on once it exists (after a drag-create)
  let focusAfter = null;
  let wantScroll = null;
  let justClosed = false;

  const live = el('p', 'message wc-live', { role: 'status', 'aria-live': 'polite' });
  const dayRow = el('div', 'segmented wc-days', { role: 'group', 'aria-label': 'Day' });
  const scroller = el('div', 'wc-scroll', { tabindex: '-1' });
  host.replaceChildren(live, dayRow, scroller);

  function announce(message, isError = false) {
    live.textContent = message;
    if (isError) live.dataset.error = 'true';
    else delete live.dataset.error;
  }

  async function run(task) {
    try { await task(); announce(''); } catch (err) { announce(err?.message || 'Something went wrong.', true); }
  }

  /* ----- model + grid ----- */

  function normalise({ days, from = '07:00', to = '23:00', scrollTo = '08:00' }) {
    // Widen the grid so a window outside the default range is still visible.
    let f = toMinutes(from);
    let t = toMinutes(to);
    for (const d of days) {
      for (const w of d.windows) {
        f = Math.min(f, Math.floor(toMinutes(w.start) / 60) * 60);
        t = Math.max(t, Math.ceil(toMinutes(w.end) / 60) * 60);
      }
    }
    return { days, from: fromMinutes(f), to: fromMinutes(t), scrollTo };
  }

  function findBlock(date, start, end) {
    return [...scroller.querySelectorAll('.wc-block[data-date]')]
      .find((b) => b.dataset.date === date && b.dataset.start === start && b.dataset.end === end) || null;
  }

  function blockEl(day, win) {
    const labels = dateLabels(day.date);
    const startMin = toMinutes(win.start);
    const endMin = toMinutes(win.end);
    const weekly = win.repeat === 'weekly';
    const b = el('button', 'wc-block', {
      type: 'button',
      'data-date': day.date,
      'data-start': win.start,
      'data-end': win.end,
      'data-repeat': win.repeat,
      'aria-haspopup': 'dialog',
      'aria-expanded': 'false',
      'aria-label': `Study window ${labels.long}, ${win.start} to ${win.end}, ${weekly ? `repeats every ${labels.weekday}` : 'this date only'}`,
    });
    b.style.top = `${timeToY(win.start, model.from)}px`;
    b.style.height = `${Math.max((endMin - startMin) * MIN_PX - 1, 8)}px`;
    b.append(el('span', 'wc-time', { text: `${win.start}–${win.end}` }));
    if (weekly) b.append(repeatGlyph());
    b.addEventListener('click', () => openEditor(day.date, win));
    return b;
  }

  function build() {
    const savedScroll = scroller.scrollTop;
    const { days, from, to } = model;
    if (!days.some((d) => d.date === activeDate)) activeDate = (days.find((d) => d.isToday) || days[0] || {}).date;

    dayRow.replaceChildren(...days.map((d) => {
      const btn = el('button', '', { type: 'button', 'data-date': d.date, 'aria-pressed': 'false', 'aria-label': dateLabels(d.date).long, text: `${d.weekday} ${d.dayNumber}` });
      btn.addEventListener('click', () => { activeDate = d.date; closeEditor(false); applyLayout(); });
      return btn;
    }));

    const head = el('div', 'wc-head');
    head.append(el('div', 'wc-gutter'));
    const body = el('div', 'wc-body');
    const hours = el('div', 'wc-hours', { 'aria-hidden': 'true' });
    for (let m = toMinutes(from); m < toMinutes(to); m += 60) {
      const cell = el('div', 'wc-hourlabel');
      cell.append(el('span', '', { text: fromMinutes(m) }));
      hours.append(cell);
    }
    body.append(hours);

    for (const d of days) {
      const labels = dateLabels(d.date);
      const dh = el('div', 'wc-dayhead', { 'data-date': d.date });
      if (d.isToday) dh.dataset.today = 'true';
      if (d.isPast) dh.dataset.past = 'true';
      const title = el('div', 'wc-daytitle');
      title.append(el('span', 'wc-wd', { text: d.weekday }), el('span', 'wc-dn', { text: String(d.dayNumber) }), el('span', 'caption', { text: d.monthLabel }));
      dh.append(title);
      if (d.isToday) dh.append(el('span', 'caption wc-today', { text: 'Today' }));
      if (d.dateSpecific) {
        const note = el('div', 'wc-specific');
        note.append(el('span', 'caption', { text: 'This date only' }));
        const reset = el('button', 'button-small', { type: 'button', text: 'Reset', 'aria-label': `Reset ${labels.weekday} ${d.dayNumber} ${d.monthLabel} to weekly hours` });
        reset.addEventListener('click', () => run(async () => { await onReset(d.date); }));
        note.append(reset);
        dh.append(note);
      }
      head.append(dh);

      const col = el('div', 'wc-col', { 'data-date': d.date });
      if (d.isPast) col.dataset.past = 'true';
      for (let m = toMinutes(from); m < toMinutes(to); m += 60) col.append(el('div', 'wc-line'));
      for (const w of d.windows) col.append(blockEl(d, w));
      col.addEventListener('pointerdown', (e) => startDrag(e, col, d));
      body.append(col);
    }

    scroller.replaceChildren(head, body);
    scroller.scrollTop = savedScroll;
    applyLayout();
    if (wantScroll !== null) applyScroll();

    if (editor) {
      if (!days.some((d) => d.date === editor.date) || (editor.win && !findBlock(editor.date, editor.win.start, editor.win.end))) closeEditor(false);
      else place();
    }
    applyPending();
  }

  function applyScroll() {
    if (!scroller.clientHeight) return; // host hidden; the resize observer retries
    scroller.scrollTop = timeToY(wantScroll, model.from) - 14; // room for the hour label under the sticky day header
    wantScroll = null;
  }

  function applyLayout() {
    const width = host.clientWidth;
    if (width) narrow = width < NARROW_PX;
    host.dataset.narrow = String(narrow);
    for (const node of scroller.querySelectorAll('.wc-col, .wc-dayhead')) node.hidden = narrow && node.dataset.date !== activeDate;
    for (const btn of dayRow.children) btn.setAttribute('aria-pressed', String(btn.dataset.date === activeDate));
    if (editor) place();
  }

  function applyPending() {
    if (openAfter) {
      const win = openAfter;
      const b = findBlock(win.date, win.start, win.end);
      if (b) {
        openAfter = null;
        openEditor(win.date, { start: win.start, end: win.end, repeat: b.dataset.repeat });
      }
    }
    if (focusAfter) {
      const b = findBlock(focusAfter.date, focusAfter.start, focusAfter.end);
      if (b) { focusAfter = null; b.focus({ preventScroll: true }); }
    }
  }

  /* ----- create by drag ----- */

  function startDrag(e, col, day) {
    if (justClosed) return; // this press only dismissed the editor
    if ((e.pointerType === 'mouse' && e.button !== 0) || e.target.closest('.wc-block')) return;
    if (day.isPast) return; // past days are read-only
    openAfter = null;
    const rect = col.getBoundingClientRect();
    const fromMin = toMinutes(model.from);
    const toMin = Math.min(toMinutes(model.to), 23 * 60 + 45); // a window cannot end at 24:00
    const at = (clientY) => yToMinutes(clientY - rect.top, model.from);
    const anchor = at(e.clientY);
    const y0 = e.clientY;
    let moved = false;
    let draft = null;
    let node = null;

    const paint = (r) => {
      draft = r;
      node ||= col.appendChild(el('div', 'wc-block', { 'data-draft': 'true', 'aria-hidden': 'true' }));
      node.style.top = `${timeToY(r.start, model.from)}px`;
      node.style.height = `${(toMinutes(r.end) - toMinutes(r.start)) * MIN_PX - 1}px`;
      node.replaceChildren(el('span', 'wc-time', { text: `${r.start}–${r.end}` }));
    };
    const move = (ev) => {
      if (!moved && Math.abs(ev.clientY - y0) < 4) return;
      moved = true;
      paint(normaliseDraft(anchor, at(ev.clientY), fromMin, toMin));
    };
    const cleanup = () => {
      col.removeEventListener('pointermove', move);
      col.removeEventListener('pointerup', end);
      col.removeEventListener('pointercancel', end);
    };
    const end = (ev) => {
      cleanup();
      if (ev.type === 'pointercancel') { node?.remove(); return; }
      if (!moved) {
        // A plain click proposes one hour; nothing is saved until Save.
        node?.remove();
        openEditor(day.date, null, quickDraft(anchor, fromMin, toMin));
        return;
      }
      const { start, end: stop } = draft;
      run(async () => {
        try {
          await onSave({ date: day.date, start, end: stop, repeat: 'date' });
        } catch (err) { node.remove(); throw err; }
        node.remove();
        openAfter = { date: day.date, start, end: stop };
        applyPending();
      });
    };
    col.setPointerCapture(e.pointerId);
    col.addEventListener('pointermove', move);
    col.addEventListener('pointerup', end);
    col.addEventListener('pointercancel', end);
  }

  /* ----- editor ----- */

  function anchorRect(ed) {
    const target = ed.win
      ? findBlock(ed.date, ed.win.start, ed.win.end)
      : scroller.querySelector(`.wc-dayhead[data-date="${ed.date}"]`);
    return target ? target.getBoundingClientRect() : null;
  }

  function place() {
    if (!editor) return;
    const a = anchorRect(editor);
    if (!a) return;
    const h = host.getBoundingClientRect();
    const win = host.ownerDocument.defaultView;
    const bounds = {
      left: Math.max(h.left, 0), top: Math.max(h.top, 0),
      right: Math.min(h.right, win.innerWidth), bottom: Math.min(h.bottom, win.innerHeight),
    };
    const box = editor.dom.getBoundingClientRect();
    const p = positionEditor({ anchor: a, size: { width: box.width, height: box.height }, bounds });
    editor.dom.style.left = `${p.left}px`;
    editor.dom.style.top = `${p.top}px`;
  }

  function openEditor(date, win, draftTimes) {
    closeEditor(false);
    openAfter = null;
    const day = model.days.find((d) => d.date === date);
    if (!day) return;
    if (narrow && activeDate !== date) { activeDate = date; applyLayout(); }
    const form = createWindowForm({
      date, win, draftTimes, onSave, onDelete,
      onClose: (reason, times) => {
        if (reason === 'saved') { focusAfter = times; closeEditor(false); applyPending(); }
        else if (reason === 'deleted') { closeEditor(false); scroller.focus({ preventScroll: true }); }
        else closeEditor(true);
      },
    });
    const { dom } = form;

    host.append(dom);
    editor = { date, win: win ? { ...win } : null, dom, opener: win ? null : host.ownerDocument.getElementById('new-window') };
    const block = win && findBlock(date, win.start, win.end);
    if (block) { block.setAttribute('aria-expanded', 'true'); block.scrollIntoView({ block: 'nearest' }); }
    place();
    form.focus();
    const doc = host.ownerDocument;
    doc.addEventListener('pointerdown', onOutside, true);
    doc.addEventListener('keydown', onKey, true);
    scroller.addEventListener('scroll', place);
    doc.defaultView.addEventListener('resize', place);
  }

  function closeEditor(returnFocus) {
    if (!editor) return;
    const { dom, win, date, opener } = editor;
    editor = null;
    dom.remove();
    for (const b of scroller.querySelectorAll('.wc-block[aria-expanded="true"]')) b.setAttribute('aria-expanded', 'false');
    const doc = host.ownerDocument;
    doc.removeEventListener('pointerdown', onOutside, true);
    doc.removeEventListener('keydown', onKey, true);
    scroller.removeEventListener('scroll', place);
    doc.defaultView.removeEventListener('resize', place);
    if (returnFocus) {
      const target = (win && findBlock(date, win.start, win.end)) || opener;
      target?.focus();
    }
  }

  function onOutside(e) {
    if (!editor || editor.dom.contains(e.target) || e.target.closest?.('.wc-block')) return;
    closeEditor(false);
    justClosed = true;
    setTimeout(() => { justClosed = false; }, 0);
  }

  function onKey(e) {
    if (e.key === 'Escape' && editor) { e.preventDefault(); closeEditor(true); }
  }

  /* ----- observers + API ----- */

  const observer = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => { applyLayout(); if (wantScroll !== null) applyScroll(); })
    : null;
  observer?.observe(host);

  return {
    render(data) {
      const first = !model.days.length;
      model = normalise(data);
      if (first) wantScroll = model.scrollTo;
      build();
    },
    openNew(date) {
      openEditor(date, null);
    },
    close() {
      closeEditor(false);
    },
  };
}
