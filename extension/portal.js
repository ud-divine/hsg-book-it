(() => {
  'use strict';

  const searchPage = 'wsd_search';
  const detailsPage = 'wsd_reservation';
  const confirmationPage = 'wsd_reservation_summary';
  const preparationMarker = 'hsg-book-it-preparation';
  const submissionMarker = 'hsg-book-it-submission';
  const library = /\bA\s*09\b.*(?:bibliothek|audimax|library)/i;
  const studySpace = /^reserve a study space$/i;
  const seatPattern = /\b\d{1,5}-[A-Z0-9]{1,8}-A09\b/gi;
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const fieldTypes = 'input:not([type=hidden]):not([type=checkbox]):not([type=radio]), select, [role=combobox]';
  const buttonTypes = 'button, input[type=button], input[type=submit], a, [role=button]';
  const labelTypes = 'label, legend, [aria-label], h1, h2, h3, h4, strong, small, dt, dd, p, span, div, [role=status]';
  const hourOptions = 'option, [role=option], [role=menuitem], li, [data-value], button, a';
  const emptyResults = /\b(?:there are no available results for your search|no (?:search )?results|no matching (?:spaces|results))\b/i;
  let currentSelection;
  let searchInProgress = false;
  let navigationInProgress = false;

  const route = () => {
    const url = new URL(location.href);
    return url.origin === 'https://businessplatform.unisg.ch' && url.pathname === '/csp'
      ? url.searchParams.get('id') : null;
  };
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const preferenceKey = value => preferences().seatKey(value);
  const labelText = value => clean(value).replace(/^\*\s*|\s*[:?]\s*$/g, '');
  const displayed = node => clean(node?.innerText ?? node?.textContent);
  const seatFrom = value => [...new Set((String(value).match(seatPattern) ?? []).map(seat => seat.toUpperCase()))];
  const matches = (node, expected) => expected.test(labelText(displayed(node)))
    || expected.test(labelText(node.getAttribute('aria-label')));

  function visible(node) {
    return Boolean(node?.getClientRects().length) && getComputedStyle(node).visibility === 'visible'
      && !node.closest('[aria-hidden="true"]');
  }

  const shown = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
  const exactControls = (root, expected) => shown(root, buttonTypes).filter(node =>
    expected.test(clean(node.value || node.getAttribute('aria-label') || displayed(node))) || expected.test(displayed(node)));
  const enabled = control => control && !control.matches(':disabled, [aria-disabled=true]')
    && !control.closest('[aria-disabled=true], fieldset:disabled');
  const unique = nodes => [...new Set(nodes)];
  const single = nodes => nodes.length === 1 ? nodes[0] : undefined;

  class PortalError extends Error {
    constructor(message, status = 'error') {
      super(message);
      this.status = status;
    }
  }

  function readRequest(request, needsSeat = false) {
    const { date, start, end } = request;
    const day = typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date) ? new Date(date + 'T00:00:00Z') : null;
    if (!day || Number.isNaN(+day) || day.toISOString().slice(0, 10) !== date
      || typeof start !== 'string' || typeof end !== 'string' || !timePattern.test(start)
      || !timePattern.test(end) || start >= end) {
      throw new PortalError('Chrome received an invalid time slot.');
    }
    const seat = clean(request.seat).toUpperCase();
    if (needsSeat && seatFrom(seat)[0] !== seat) throw new PortalError('Invalid A09 seat ID.');
    const seatType = furnitureLabel(request.seatType);
    if (request.seatType && !seatType) throw new PortalError('Invalid Book it furniture type.');
    return { date, start, end, seat, seatType };
  }

  async function until(read, deadline = 8000) {
    const stop = Date.now() + deadline;
    while (Date.now() < stop) {
      const result = read();
      if (result) return result;
      await new Promise(resolve => setTimeout(resolve, 125));
    }
    return read();
  }

  function stable(read, deadline) {
    let since;
    return until(() => {
      const result = read();
      if (!result) {
        since = undefined;
        return;
      }
      since ??= Date.now();
      if (Date.now() - since >= 500) return result;
    }, deadline);
  }

  const pathTo = (node, limit) => {
    const parents = [];
    for (let item = node; item && item !== limit && item !== document.body; item = item.parentElement) {
      parents.push(item);
    }
    return parents;
  };

  function labelNodes(root, expected) {
    const nodes = shown(root, labelTypes).filter(node => matches(node, expected));
    return nodes.filter(node => node.matches('label, [aria-label]') || !nodes.some(child => child !== node && node.contains(child)));
  }

  function controlsInside(root) {
    const controls = shown(root, fieldTypes);
    return controls.filter(node => !controls.some(child => child !== node && node.contains(child)));
  }

  function relatedControl(label, panel) {
    if (label.matches(fieldTypes)) return label;
    if (visible(label.control)) return label.control;
    if (label.htmlFor) {
      const named = document.getElementById(label.htmlFor);
      if (visible(named) && named.matches(fieldTypes) && panel.contains(named)) return named;
    }
    if (label.id) {
      const associated = controlsInside(panel).filter(control =>
        control.getAttribute('aria-labelledby')?.split(/\s+/).includes(label.id));
      if (associated.length === 1) return associated[0];
    }
    for (const wrapper of pathTo(label, panel).slice(0, 5)) {
      const control = single(controlsInside(wrapper));
      if (control) return control;
    }
  }

  const field = (panel, expected) => single(unique(labelNodes(panel, expected)
    .map(label => relatedControl(label, panel)).filter(Boolean)));

  function splitHour(control) {
    if (control?.id !== 'startTime' && control?.id !== 'endTime') return;
    const hour = control.querySelector('input[aria-label="Hour"]');
    const minute = control.querySelector('input[aria-label="Minute"]');
    if (visible(hour) && visible(minute)) return { hour, minute };
  }

  function knownSearch() {
    const find = selector => document.querySelector(selector);
    const search = find('#triggerSearch');
    const date = find('#sp_formfield_start_time');
    const start = find('#startTime');
    const end = find('#endTime');
    const type = find('#s2id_typeSelector .select2-chosen');
    const building = find('#s2id_s2-building-picker-input .select2-chosen');
    if ([search, date, type, building].every(visible) && splitHour(start) && splitHour(end)) {
      return { known: true, search, date, start, end, type, building };
    }
  }

  function locateSearch() {
    const known = knownSearch();
    if (known) return known;
    for (const search of exactControls(document, /^search$/i)) {
      for (const panel of pathTo(search, document.body)) {
        if (!labelNodes(panel, /^when$/i).length || !labelNodes(panel, /^where$/i).length) continue;
        const date = field(panel, /^(?:on|date)$/i);
        const start = field(panel, /^(?:from|start time)$/i);
        const end = field(panel, /^(?:to|end time)$/i);
        const type = field(panel, /^type$/i);
        const building = field(panel, /^building$/i);
        if (date && start && end && type && building && unique([date, start, end, type, building]).length === 5) {
          return { panel, search, date, start, end, type, building };
        }
      }
    }
  }

  function valueOf(control) {
    if (control.tagName === 'SELECT') return clean(control.selectedOptions[0]?.label || control.value);
    const parts = splitHour(control);
    if (parts) {
      const hour = clean(parts.hour.value);
      const minute = clean(parts.minute.value);
      return hour && minute ? hour + ':' + minute.padStart(2, '0') : '';
    }
    return clean(control.value || control.getAttribute('aria-valuetext') || displayed(control));
  }

  function siblingsOf(control) {
    return pathTo(control.parentElement, document.body).slice(0, 3).find(wrapper =>
      controlsInside(wrapper).length === 1 && exactControls(wrapper, /./).length)
      || control.parentElement;
  }

  function pickerFor(control, name) {
    if (control.getAttribute('role') === 'combobox') return control;
    const candidates = shown(siblingsOf(control), buttonTypes).filter(node => node !== control && enabled(node));
    const labelled = candidates.filter(node => name.test([
      node.getAttribute('aria-label'), node.title, node.getAttribute('aria-haspopup'), node.className,
    ].join(' ')));
    return single(labelled) || single(candidates) || (enabled(control) ? control : undefined);
  }

  function nativeSet(control, value) {
    const prototype = control.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value').set.call(control, value);
    control.dispatchEvent(new Event('input', { bubbles: true }));
    control.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function isoDate(value) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const parts = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(value);
    return parts ? [parts[3], parts[2].padStart(2, '0'), parts[1].padStart(2, '0')].join('-') : '';
  }

  function hourValue(value) {
    const match = /^(\d{1,2}):([0-5]\d)(?:\s*([ap])\.?m\.?)?$/i.exec(value);
    if (!match) return '';
    let hour = Number(match[1]);
    if (match[3]) {
      if (hour < 1 || hour > 12) return '';
      hour = hour % 12 + (match[3].toLowerCase() === 'p' ? 12 : 0);
    }
    if (hour > 23) return '';
    return String(hour).padStart(2, '0') + ':' + match[2];
  }

  const europeanDate = value => value.split('-').reverse().join('.');
  const dateLabels = ['en-GB', 'en-US', 'de-CH'].flatMap(locale => [
    { dateStyle: 'long' }, { dateStyle: 'full' }, { dateStyle: 'medium' },
  ].map(options => new Intl.DateTimeFormat(locale, { ...options, timeZone: 'UTC' })));
  const bookItDateLabel = new Intl.DateTimeFormat('en-GB', {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });

  function matchesCalendarDay(text, date) {
    const label = clean(text).replace(/^Required\s*-\s*Start date\s+/i, '').replace(/^0(?=\d\s)/, '').toLowerCase();
    if (isoDate(label) === date) return true;
    const day = new Date(date + 'T12:00:00Z');
    const parts = Object.fromEntries(bookItDateLabel.formatToParts(day).map(({ type, value }) => [type, value]));
    const portalLabel = `${parts.day} ${parts.month} ${parts.year} ${parts.weekday}`.toLowerCase();
    return label === portalLabel || dateLabels.some(format => clean(format.format(day)).toLowerCase() === label);
  }

  function dateIsSelected(control, date) {
    if (!control || isoDate(valueOf(control)) !== date) return false;
    // Typing in the calendar textbox can change its value without selecting a date.
    return control.id !== 'sp_formfield_start_time' || matchesCalendarDay(control.getAttribute('aria-label'), date);
  }

  async function pick(control, pattern, selector, accept) {
    const picker = pickerFor(control, pattern);
    if (!picker) return false;
    const readOptions = () => shown(document, selector).filter(node => node !== picker && node !== control
      && enabled(node) && accept(node));
    const before = new Set(readOptions());
    picker.click();
    const option = await until(() => {
      const options = readOptions().filter(node => !before.has(node));
      return single(options.filter(node => !options.some(child => child !== node && node.contains(child))));
    }, 1200);
    if (!option) return false;
    option.click();
    return true;
  }

  async function setDate(control, date) {
    if (control.id === 'sp_formfield_start_time') {
      const isSelected = () => dateIsSelected(document.getElementById(control.id), date);
      if (isSelected()) return true;
      const toggle = single(shown(document, '[aria-label]').filter(node =>
        /^show calendar for (?:required\s*-\s*)?start date$/i.test(clean(node.getAttribute('aria-label')))
        && enabled(node)));
      if (!toggle) return false;
      const calendarDays = () => shown(document, '.datepicker-days td.day[role="gridcell"]');
      if (!calendarDays().length) toggle.click();
      const matchingDays = () => calendarDays().filter(node => {
        const stamp = node.getAttribute('data-date');
        return matchesCalendarDay(node.getAttribute('aria-label'), date)
          || matchesCalendarDay(node.querySelector('[aria-label]')?.getAttribute('aria-label'), date)
          || stamp === date || stamp === String(Date.parse(date));
      });
      if (!await until(() => calendarDays().length, 2500)) return false;
      const selectable = node => enabled(node) && !node.classList.contains('disabled');
      const monthHeading = () => single(shown(document, '.datepicker-days .datepicker-switch'));
      if (!matchingDays().some(selectable)) {
        const heading = displayed(monthHeading());
        const monthFormat = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
        const [year, month] = date.split('-').map(Number);
        const neighboringMonth = offset => monthFormat.format(new Date(Date.UTC(year, month - 1 + offset, 1)));
        const direction = heading === neighboringMonth(-1) ? 'next' : heading === neighboringMonth(1) ? 'prev' : null;
        if (direction) {
          const arrow = single(shown(document, '.datepicker-days .' + direction).filter(node =>
            enabled(node) && !node.classList.contains('disabled')));
          arrow?.click();
          if (arrow) await until(() => displayed(monthHeading()) === neighboringMonth(0), 1800);
        }
      }
      const matchesDate = matchingDays();
      const cell = single(matchesDate.filter(selectable));
      if (!cell) {
        if (matchesDate.length && !matchesDate.some(selectable)) {
          throw new PortalError(`Book it does not offer ${europeanDate(date)} in the calendar.`, 'unavailable');
        }
        return false;
      }
      cell.click();
      return Boolean(await stable(isSelected, 4000));
    }
    const isSelected = () => dateIsSelected(control, date);
    if (isSelected()) return true;
    if (control.tagName === 'INPUT' && enabled(control) && !control.readOnly) {
      const view = valueOf(control);
      const string = control.type === 'date' || /^\d{4}-/.test(view) ? date
        : view.includes('/') ? europeanDate(date).replaceAll('.', '/') : europeanDate(date);
      control.focus();
      nativeSet(control, string);
      control.blur();
      await new Promise(resolve => setTimeout(resolve, 150));
      if (isSelected()) return true;
    }
    const fullDates = new Set(dateLabels.map(format => clean(format.format(new Date(date + 'T12:00:00Z'))).toLowerCase()));
    const selected = await pick(control, /calendar|date|picker/i, 'button, [role=gridcell], [data-date], a', node =>
      [node.title, node.getAttribute('aria-label'), node.getAttribute('data-date')].filter(Boolean).some(text =>
        isoDate(clean(text)) === date || fullDates.has(clean(text).toLowerCase())));
    return selected && Boolean(await until(isSelected, 1000));
  }

  async function setHour(control, time) {
    const isSelected = () => hourValue(valueOf(control)) === time;
    if (isSelected()) return true;
    const parts = splitHour(control);
    if (parts) {
      const currentControl = () => document.getElementById(control.id);
      const findToggle = () => currentControl()?.querySelector('button[aria-label="Open dropdown to select time"]');
      const toggle = findToggle();
      if (toggle) {
        if (!visible(toggle) || !enabled(toggle)) return false;
        const timeOptions = () => {
          const picker = findToggle();
          const list = document.getElementById(picker?.getAttribute('aria-controls'));
          const owner = list || currentControl();
          return owner ? shown(owner, '[role="option"]').filter(node => enabled(node) && !node.closest('.disabled')) : [];
        };
        const offersTime = node => hourValue(displayed(node)) === time
          || hourValue(clean(node.getAttribute('aria-label'))) === time;
        const exactOption = () => single(timeOptions().filter(offersTime));
        if (toggle.getAttribute('aria-expanded') !== 'true' && !timeOptions().length) toggle.click();
        const option = await until(exactOption, 1800);
        if (!option) {
          const options = timeOptions();
          if (options.length && !options.some(offersTime)) {
            throw new PortalError(`Book it does not offer ${time} for this date.`, 'unavailable');
          }
          return false;
        }
        option.click();
        return Boolean(await stable(() => {
          const current = currentControl();
          return Boolean(splitHour(current)) && hourValue(valueOf(current)) === time;
        }, 2500));
      }
      if (!enabled(parts.hour) || !enabled(parts.minute) || parts.hour.readOnly || parts.minute.readOnly) return false;
      const [hour, minute] = time.split(':');
      for (const [input, value] of [[parts.hour, hour], [parts.minute, minute]]) {
        input.focus();
        nativeSet(input, input.type === 'number' ? String(Number(value)) : value);
        input.blur();
      }
    } else if (control.tagName === 'SELECT' && enabled(control)) {
      const option = single([...control.options].filter(node => !node.disabled && hourValue(node.text) === time));
      if (option) nativeSet(control, option.value);
    } else {
      const chosen = await pick(control, /time|hour|listbox|dropdown/i, hourOptions, node =>
        hourValue(displayed(node) || node.getAttribute('aria-label')) === time);
      if (!chosen && control.tagName === 'INPUT' && enabled(control) && !control.readOnly) {
        control.focus();
        nativeSet(control, time);
        control.blur();
      }
    }
    return Boolean(await until(isSelected, 1000));
  }

  async function setType(control) {
    const isSelected = () => studySpace.test(valueOf(control));
    if (isSelected()) return true;
    if (control.classList?.contains('select2-chosen')) {
      const opener = control.closest('#s2id_typeSelector')?.querySelector('.select2-choice');
      if (!visible(opener) || !enabled(opener)) return false;
      opener.click();
      const option = await until(() => single(shown(document, '.select2-result-label').filter(node => matches(node, studySpace))), 1300);
      if (!option) return false;
      option.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      if (!isSelected()) option.click();
      return Boolean(await until(isSelected, 1300));
    }
    if (control.tagName === 'SELECT' && enabled(control)) {
      const option = single([...control.options].filter(node => !node.disabled && studySpace.test(clean(node.text))));
      if (option) nativeSet(control, option.value);
    } else {
      await pick(control, /type|listbox|dropdown/i, hourOptions, node => matches(node, studySpace));
    }
    return Boolean(await until(isSelected, 1300));
  }

  function isLibrary(control) {
    return library.test(valueOf(control)) || library.test(displayed(siblingsOf(control)));
  }

  function searchValues(form, slot) {
    return studySpace.test(valueOf(form.type)) && isLibrary(form.building)
      && dateIsSelected(form.date, slot.date)
      && hourValue(valueOf(form.start)) === slot.start && hourValue(valueOf(form.end)) === slot.end;
  }

  function resultsLoading(root = document) {
    return root.getAttribute?.('aria-busy') === 'true' || shown(root, 'h1,h2,h3,[role="status"],[role="alert"]')
      .some(node => /^just a moment while we load the results[.!]?$/i.test(displayed(node)));
  }

  function minutes(value) {
    const [hour, minute] = value.split(':').map(Number);
    return hour * 60 + minute;
  }

  function quotaRestriction(slot) {
    const [year, month, day] = slot.date.split('-');
    const matchesDate = value => {
      const match = /\b(\d{1,2})\.(\d{1,2})\.(\d{4}|\d{2})\b/.exec(value);
      return match && Number(match[1]) === Number(day) && Number(match[2]) === Number(month)
        && (match[3] === year || match[3] === year.slice(-2));
    };
    for (const table of shown(document, 'table')) {
      const rows = shown(table, 'tr').map(row => [...row.cells].map(displayed));
      const dates = rows.find(([label]) => /^date\b/i.test(label));
      if (!dates) continue;
      const dateIndex = dates.findIndex(matchesDate);
      if (dateIndex <= 0) continue;
      const lookup = pattern => rows.find(([label]) => pattern.test(label))?.[dateIndex];
      const status = lookup(/^library status\b/i);
      if (/^closed$/i.test(status)) return 'Book it shows the library as closed on this date.';
      if (!/^open$/i.test(status)) continue;
      const duration = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*min)?$/i.exec(lookup(/^my remaining reservation time\b/i));
      const remaining = duration && (duration[1] || duration[2])
        ? Number(duration[1] || 0) * 60 + Number(duration[2] || 0) : null;
      const slots = lookup(/^my remaining time slots\b/i);
      if ((remaining !== null && remaining < minutes(slot.end) - minutes(slot.start)) || slots === '0') {
        return 'The remaining daily quota in Book it is too low for this slot.';
      }
    }
    return '';
  }

  function resultArea() {
    for (const heading of labelNodes(document, /^search results$/i)) {
      const ancestors = pathTo(heading.parentElement, document.body);
      const panel = ancestors.find(node => node.querySelector(':scope > .result-records'))
        || ancestors.find(node => exactControls(node, /^(?:add|remove)$/i).length > 0)
        || ancestors.find(node => exactControls(node, /^(?:card|map)$/i).length > 0)
        || ancestors.find(node =>
          /showing\s+0\s+results?\b/i.test(displayed(node)) || emptyResults.test(displayed(node)));
      if (panel) return panel;
    }
  }

  function furnitureLabel(value) {
    if (typeof value !== 'string') return '';
    const text = clean(value);
    if (!text || text.length > 120 || !/\p{L}/u.test(text) || seatFrom(text).length || library.test(text)
      || /^(?:add|remove|type|reserve a study space)$/i.test(text) || /^(?:seats?|select|showing)\b/i.test(text)) return '';
    return text;
  }

  function uniqueFurniture(values) {
    const labels = new Map();
    for (const value of values) {
      const label = furnitureLabel(value);
      if (label) labels.set(preferenceKey(label), label);
    }
    return labels.size === 1 ? labels.values().next().value : '';
  }

  function cardFurniture(card) {
    const lines = String(card.innerText ?? '').split(/\r?\n/).map(clean).filter(Boolean);
    const names = [];
    for (const button of shown(card, 'button[aria-label]')) {
      const label = clean(button.getAttribute('aria-label'));
      const description = /\bcan be used for\s*:?\s+(.+)$/i.exec(label);
      if (!/^add select\s+\d/i.test(label) || !description) continue;
      const declared = furnitureLabel(description[1].replace(/[.]$/, ''));
      if (declared) names.push(declared);
    }
    const icons = '.fa-tag, .fa-tags, .icon-tag, .icon-tags, [data-icon="tag"], [data-icon="tags"]';
    for (const icon of card.querySelectorAll(icons)) {
      const row = pathTo(icon.parentElement, card).slice(0, 3).find(node => visible(node) && furnitureLabel(displayed(node)));
      if (row) names.push(displayed(row));
    }
    // In Card view the visible furniture label follows the capacity.
    const capacity = lines.findIndex((line, index) => /^seats?\s*:?\s+\d+$/i.test(line)
      || (/^seats?\s*:?$/i.test(line) && /^\d+$/.test(lines[index + 1])));
    if (capacity >= 0) {
      const first = capacity + (/^\d+$/.test(lines[capacity + 1]) ? 2 : 1);
      const labels = lines.slice(first).filter(line => !/^(?:add|remove)$/i.test(line));
      if (labels.length === 1) names.push(labels[0]);
    }
    return uniqueFurniture(names);
  }

  function cardFor(button, area) {
    const known = button.closest('.horizontal-card__container');
    if (known && area.contains(known)) {
      const seats = seatFrom(displayed(known));
      if (seats.length === 1) return { button, seat: seats[0], seatType: cardFurniture(known) };
    }
    for (const item of pathTo(button.parentElement, area)) {
      const seats = seatFrom(displayed(item));
      if (seats.length === 1 && exactControls(item, /^(?:add|remove)$/i).length === 1) {
        return { button, seat: seats[0], seatType: cardFurniture(item) };
      }
    }
  }

  function readResults() {
    const area = resultArea();
    if (!area) return null;
    const text = displayed(area);
    const declaredCount = /\bshowing\s+(\d+)\s+results?\b/i.exec(text);
    const buttons = exactControls(area, /^add$/i).filter(enabled);
    const cards = buttons.map(button => cardFor(button, area)).filter(Boolean);
    const empty = Boolean(declaredCount && Number(declaredCount[1]) === 0)
      || emptyResults.test(text);
    if (empty && buttons.length) return null;
    const header = area.querySelector('.no-results-pane #noSearchResultsHeader');
    const reason = area.querySelector('.no-results-pane #noSearchResultsMsg');
    const overlap = empty && visible(reason) && /^please note[.:]?\s+you have a reservation that overlaps with this date and time[.!]?$/i.test(displayed(reason));
    return { area, cards, empty, counts: declaredCount?.[1], header: visible(header) ? header : null,
      reason: visible(reason) ? displayed(reason) : '', overlap, addCount: buttons.length };
  }

  function beforeSearch() {
    const initial = readResults();
    const oldButtons = new Set((initial?.cards ?? []).map(card => card.button));
    const cardKey = cards => JSON.stringify(cards.map(({ seat, seatType }) => [seat, seatType]));
    const initialSeats = cardKey(initial?.cards ?? []);
    let resultCountRepainted = false;
    let resultReset = false;
    let readySince;
    let lastKey;
    const observer = new MutationObserver(records => {
      const area = initial?.area;
      if (!area) return;
      for (const record of records) {
        if (!area.contains(record.target) || record.type === 'attributes') continue;
        const affected = [record.target, ...record.addedNodes, ...record.removedNodes];
        if (affected.some(node => /^\s*Showing\s+\d+\s+results?\s*$/i.test(node.textContent ?? '')
          || emptyResults.test(node.textContent ?? ''))) resultCountRepainted = true;
        if ([...record.removedNodes].some(node => initial.cards.some(card =>
          node === card.button || node.contains(card.button)))) resultReset = true;
      }
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    return {
      disconnect: () => observer.disconnect(),
      readFresh() {
        const result = readResults();
        if (!result || resultsLoading(result.area)) {
          resultReset = true;
          readySince = undefined;
          return;
        }
        const seats = cardKey(result.cards);
        const changed = !initial || initial.area !== result.area || result.counts !== initial.counts
          || seats !== initialSeats || result.cards.some(card => !oldButtons.has(card.button))
          || (result.empty && (!initial.empty || result.header !== initial.header
            || result.overlap !== initial.overlap || resultCountRepainted)) || resultReset;
        if (!changed || (!result.empty && !result.cards.length)) {
          readySince = undefined;
          return;
        }
        const key = `${result.counts}/${result.empty}/${result.reason}/${result.addCount}/${seats}`;
        if (lastKey !== key || readySince === undefined) readySince = Date.now();
        lastKey = key;
        if (Date.now() - readySince >= 650) return result;
      },
    };
  }

  function selectionFooter() {
    const knownNext = document.querySelector('#next-btn');
    const wrapper = knownNext?.closest('.selected-items-container');
    if (wrapper && visible(knownNext) && enabled(knownNext)) {
      const text = displayed(wrapper);
      const selected = /\b(\d+)\s+items?\s+selected\b/i.exec(text);
      if (selected && Number(selected[1]) > 0) {
        return { next: knownNext, count: Number(selected[1]), seats: seatFrom(text) };
      }
    }
    for (const next of exactControls(document, /^next$/i).filter(enabled)) {
      for (const ancestor of pathTo(next, document.body).slice(1, 7)) {
        const text = displayed(ancestor);
        const selected = /\b(\d+)\s+items?\s+selected\b/i.exec(text);
        if (selected && Number(selected[1]) > 0) return { next, count: Number(selected[1]), seats: seatFrom(text) };
      }
    }
  }

  function preferences() {
    const helper = globalThis.HsgSeatPreferences;
    if (typeof helper?.seatRank !== 'function' || typeof helper?.seatTypeAllowed !== 'function'
      || typeof helper?.seatKey !== 'function') {
      throw new PortalError('Reload the Book it extension before searching again.');
    }
    return helper;
  }

  function chooseCard(results, seats, excludedTypes, fallback) {
    const { seatRank, seatTypeAllowed } = preferences();
    const allowed = results.cards.filter(card => seatTypeAllowed(excludedTypes, card.seatType));
    let preferred;
    let bestRank = Infinity;
    for (const card of allowed) {
      const rank = seatRank(seats, card.seat, card.seatType);
      if (rank >= 0 && rank < bestRank) {
        preferred = card;
        bestRank = rank;
      }
    }
    return preferred ?? (fallback ? allowed[0] : undefined);
  }

  function checkSearchPage() {
    if (route() === searchPage) return;
    if (location.hostname !== 'businessplatform.unisg.ch'
      || labelNodes(document, /^(?:login|sign in|connectez-vous)$/i).length) {
      throw new PortalError('Open Book it and sign in to HSG.', 'login');
    }
    throw new PortalError('Open the search page in the assistant’s Book it tab.');
  }

  function searchReady() {
    const form = route() === searchPage && locateSearch();
    if (!form && (shown(document, 'input[type=password]').length
        || labelNodes(document, /^(?:login|sign in|connectez-vous)$/i).length)) {
      return { status: 'login' };
    }
    checkSearchPage();
    return { status: form && !searchInProgress && !navigationInProgress
      && !selectionFooter() && !resultsLoading() ? 'ready' : 'loading' };
  }

  async function searchResults(slot) {
    if (selectionFooter()) throw new PortalError('Finish or remove the existing selection in Book it.');
    const first = await until(locateSearch, 3_000);
    if (!first) {
      throw new PortalError('The Book it search form is missing. Open the search form and choose English from the Language menu.');
    }
    if (!await setType(first.type)) throw new PortalError('Select “Reserve a Study Space” under Type.');
    let form = await until(locateSearch, 4500);
    if (!form || !isLibrary(form.building)) {
      throw new PortalError('Select “A 09 Bibliothek/Audimax” under Building and search again.');
    }
    if (!await setDate(form.date, slot.date)) {
      throw new PortalError('Choose the date in the “On” calendar and search again.');
    }
    form = await until(locateSearch, 4500);
    if (!form || !await setHour(form.start, slot.start)) {
      throw new PortalError('The “From” field rejected the start time. Check the times offered by Book it.');
    }
    form = await until(locateSearch, 4500);
    if (!form || !await setHour(form.end, slot.end)) {
      throw new PortalError('The “To” field rejected the end time. Check the times offered by Book it.');
    }
    form = await stable(() => {
      const current = locateSearch();
      return current && searchValues(current, slot) && enabled(current.search) && !resultsLoading() ? current : null;
    }, 4500);
    if (!form) {
      throw new PortalError('The date, times, or building in Book it differ from the requested slot.');
    }
    const restricted = quotaRestriction(slot);
    if (restricted) return { blocked: restricted };
    const cardView = document.querySelector('#viewOption_0');
    if (form.known && visible(cardView) && cardView.getAttribute('aria-label') === 'Card') {
      if (!enabled(cardView)) throw new PortalError('Choose the “Card” view in Book it.');
      cardView.click();
      if (!await until(() => document.querySelector('#viewOption_0')?.getAttribute('aria-label') === 'Card Selected', 2000)) {
        throw new PortalError('Choose the “Card” view in Book it.');
      }
    }
    form = locateSearch();
    if (!form || !searchValues(form, slot) || !enabled(form.search) || resultsLoading()) {
      throw new PortalError('The date, times, or building in Book it differ from the requested slot.');
    }
    const query = beforeSearch();
    let results;
    try {
      form.search.click();
      results = await until(query.readFresh, 12_000);
    } finally {
      query.disconnect();
    }
    checkSearchPage();
    form = locateSearch();
    if (!form || !searchValues(form, slot) || selectionFooter()) {
      throw new PortalError('The search or selection changed. Start a fresh search.');
    }
    if (!results) {
      throw new PortalError('Could not verify fresh results. Choose the “Card” view and search again.');
    }
    return results;
  }

  async function prepare(request) {
    if (searchInProgress || navigationInProgress) throw new PortalError('A search is already in progress.');
    searchInProgress = true;
    try {
      checkSearchPage();
      const slot = readRequest(request);
      const preferred = Array.isArray(request.seats) ? request.seats : [];
      const excludedTypes = Array.isArray(request.excludedTypes) ? request.excludedTypes : [];
      const results = await searchResults(slot);
      if (results.blocked) return { status: 'unavailable', message: results.blocked };
      if (results.empty) return { status: 'unavailable', message: results.overlap
        ? 'Book it reports an overlapping reservation for this time slot.'
        : 'Book it returned no seats for this time slot.' };
      const choice = chooseCard(results, preferred, excludedTypes, request.fallback === true);
      if (!choice) return { status: 'unavailable', message: 'No available seat matches the preferences.' };
      const form = locateSearch();
      if (!form || !searchValues(form, slot) || selectionFooter() || !visible(choice.button) || !enabled(choice.button)) {
        throw new PortalError('The search or selection changed. Start a fresh search.');
      }
      const refreshed = cardFor(choice.button, results.area);
      if (refreshed?.seat !== choice.seat || preferenceKey(refreshed?.seatType) !== preferenceKey(choice.seatType)) {
        throw new PortalError('The furniture type or seat changed in the results. Start a fresh search.');
      }
      choice.button.click();
      const footer = await until(selectionFooter, 3500);
      if (!footer || footer.count !== 1 || footer.seats.length !== 1 || footer.seats[0] !== choice.seat) {
        throw new PortalError('Check the seat in the selection bar before continuing in Book it.');
      }
      currentSelection = { ...slot, seat: choice.seat, seatType: choice.seatType };
      return { status: 'selected', ...currentSelection };
    } finally {
      searchInProgress = false;
    }
  }

  async function availability(request) {
    if (searchInProgress || navigationInProgress) throw new PortalError('A search is already in progress.');
    searchInProgress = true;
    try {
      checkSearchPage();
      const { date, start, end } = readRequest(request);
      const results = await searchResults({ date, start, end });
      if (results.blocked || results.overlap) {
        throw new PortalError(results.blocked || 'Book it reports an overlapping reservation for this time slot.');
      }
      // Do not label a partial or unparseable result list as verified inventory.
      if (results.empty ? ((results.counts !== undefined && results.counts !== '0')
        || (results.reason && !emptyResults.test(results.reason)))
        : (Number(results.counts) !== results.cards.length || results.addCount !== results.cards.length
          || new Set(results.cards.map(card => card.seat)).size !== results.cards.length)) {
        throw new PortalError('Could not verify the complete Book it result list.');
      }
      const { seatRank, seatTypeAllowed } = preferences();
      const seats = results.cards.filter(card => seatTypeAllowed(request.excludedTypes, card.seatType)
        && (request.fallback === true || seatRank(request.seats, card.seat, card.seatType) >= 0))
        .map(({ seat, seatType }) => ({ seat, ...(seatType ? { seatType } : {}) }));
      return { status: 'availability', date, start, end, seats };
    } finally {
      searchInProgress = false;
    }
  }

  function sameSlot(first, second) {
    return first && second && ['date', 'start', 'end', 'seat'].every(key => first[key] === second[key])
      && preferenceKey(first.seatType) === preferenceKey(second.seatType);
  }

  function next(request) {
    checkSearchPage();
    const slot = readRequest(request, true);
    const footer = selectionFooter();
    const form = locateSearch();
    if (navigationInProgress || !sameSlot(currentSelection, slot) || !form || !searchValues(form, slot)
      || !footer || footer.count !== 1 || footer.seats.length !== 1 || footer.seats[0] !== slot.seat) {
      throw new PortalError('The current selection differs from the prepared slot.');
    }
    navigationInProgress = true;
    setTimeout(() => {
      const refreshed = selectionFooter();
      const currentForm = locateSearch();
      if (route() === searchPage && currentForm && searchValues(currentForm, slot)
        && refreshed?.next === footer.next && refreshed.count === 1 && refreshed.seats.join() === slot.seat) {
        footer.next.click();
      }
      navigationInProgress = false;
    }, 100);
    return { status: 'opening' };
  }

  function summaryArea() {
    for (const heading of labelNodes(document, /^reservation summary$/i)) {
      const panel = pathTo(heading.parentElement, document.body).find(node => {
        const text = displayed(node);
        return /start date and time/i.test(text) && /end date and time/i.test(text)
          && /\bEurope\/Zurich\b/.test(text) && exactControls(node, /^submit reservation$/i).length === 1;
      });
      if (panel) return panel;
    }
  }

  function displayedDates(panel) {
    return [...displayed(panel).matchAll(/\b(\d{1,2}\.\d{1,2}\.\d{4})\s+((?:[01]\d|2[0-3]):[0-5]\d)\b/g)];
  }

  function confirmsTime(dates, slot) {
    if (dates.length !== 2) return false;
    const [start, end] = dates;
    return isoDate(start[1]) === slot.date && isoDate(end[1]) === slot.date
      && start[2] === slot.start && end[2] === slot.end;
  }

  function verifiesOwnership(ownership, setting = false) {
    if (ownership === undefined) return true;
    if (typeof ownership !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(ownership)) return false;
    try {
      if (setting) sessionStorage.setItem(preparationMarker, ownership);
      return sessionStorage.getItem(preparationMarker) === ownership;
    } catch {
      return false;
    }
  }

  function matchingSummary(slot) {
    const panel = summaryArea();
    if (!panel) return null;
    const text = displayed(panel);
    const seats = seatFrom(text);
    if (!library.test(text) || seats.length !== 1 || seats[0] !== slot.seat
      || !confirmsTime(displayedDates(panel), slot)) {
      throw new PortalError('The Book it summary differs from the requested seat, date, or time.');
    }
    if (slot.seatType && preferenceKey(summaryFurniture(panel)) !== preferenceKey(slot.seatType)) {
      throw new PortalError('Book it did not show the same furniture type in the reservation summary.');
    }
    return panel;
  }

  function summaryFurniture(panel) {
    const candidates = labelNodes(panel, /^type$/i).map(label => {
      if (visible(label.nextElementSibling)) {
        const sibling = furnitureLabel(displayed(label.nextElementSibling));
        if (sibling) return sibling;
      }
      for (const row of pathTo(label.parentElement, panel)) {
        const type = /^type\s*:?\s+(.+)$/i.exec(displayed(row));
        if (type && furnitureLabel(type[1])) return type[1];
      }
    });
    return uniqueFurniture(candidates);
  }

  function inspect(request) {
    const slot = readRequest(request, true);
    if (route() !== detailsPage || !matchingSummary(slot)) return { status: 'loading' };
    if ((request.existingOnly && !request.ownership) || !verifiesOwnership(request.ownership, !request.existingOnly)) {
      throw new PortalError('Chrome could not match this tab to the booking.');
    }
    return { status: 'prepared', ...slot };
  }

  function reservationTerms() {
    const acceptance = /^i accept the library terms of use[.!]?$/i;
    const link = single(exactControls(document, /^library terms of use$/i));
    if (!link) return null;
    return single([...document.querySelectorAll('input[type=checkbox], input[type=radio]')].filter(input => {
      const labelledBy = (input.getAttribute('aria-labelledby') ?? '').split(/\s+/)
        .map(id => document.getElementById(id)).filter(Boolean);
      const labels = [...(input.labels ?? []), ...labelledBy, input.closest('label')].filter(Boolean);
      if (labels.some(label => visible(label) && matches(label, acceptance))
        || (visible(input) && acceptance.test(labelText(input.getAttribute('aria-label'))))) return true;
      return visible(input) && pathTo(input.parentElement, document.body).slice(0, 3).some(wrapper =>
        wrapper.querySelectorAll('input[type=checkbox], input[type=radio]').length === 1
        && labelNodes(wrapper, acceptance).length === 1);
    }));
  }

  async function submit(request) {
    const slot = readRequest(request, true);
    const { ownership } = request;
    if (route() !== detailsPage || !ownership || !verifiesOwnership(ownership)) {
      throw new PortalError('The booking is no longer open in the assistant’s Chrome tab.');
    }
    if (sessionStorage.getItem(submissionMarker) === ownership) return { status: 'submitting' };
    const panel = matchingSummary(slot);
    const terms = reservationTerms();
    const button = panel && single(exactControls(panel, /^submit reservation$/i));
    if (!button || !terms || !enabled(terms)) {
      throw new PortalError('Chrome could not identify the Library Terms of Use and the Submit reservation button.');
    }
    if (!terms.checked) terms.click();
    const ready = await until(() => {
      if (route() !== detailsPage || !verifiesOwnership(ownership)) return null;
      const current = matchingSummary(slot);
      const accepted = reservationTerms();
      const submitButton = current && single(exactControls(current, /^submit reservation$/i));
      return accepted?.checked && enabled(submitButton) && submitButton;
    }, 2000);
    if (!ready) throw new PortalError('Book it did not enable submission for this slot.');
    if (sessionStorage.getItem(submissionMarker) === ownership) return { status: 'submitting' };
    sessionStorage.setItem(submissionMarker, ownership);
    setTimeout(() => {
      if (route() !== detailsPage || !verifiesOwnership(ownership)) return;
      try {
        const current = matchingSummary(slot);
        if (current && exactControls(current, /^submit reservation$/i).includes(ready)
          && enabled(ready) && reservationTerms()?.checked) ready.click();
      } catch {
        // A changing page leaves the persisted attempt awaiting verification.
      }
    }, 100);
    return { status: 'submitting' };
  }

  function sectionWith(root, label, criteria) {
    for (const heading of labelNodes(root, label)) {
      const section = pathTo(heading, root).find(criteria);
      if (section) return section;
    }
  }

  function confirmed(request) {
    const slot = readRequest(request, true);
    if (route() !== confirmationPage) return { status: 'loading' };
    if (!verifiesOwnership(request.ownership)) {
      throw new PortalError('The confirmation belongs to a different Book it tab.');
    }
    if (!labelNodes(document, /^reservation summary$/i).length) return { status: 'loading' };
    const itemHeading = /^reserved items\s*\(\s*1\s*\)$/i;
    const itemSection = sectionWith(document, itemHeading, section => {
      const text = displayed(section);
      return library.test(text) && seatFrom(text).length > 0 && labelNodes(section, /^confirmed$/i).length > 0;
    });
    const timeSection = sectionWith(document, /^time details$/i, section =>
      labelNodes(section, /^starts$/i).length && labelNodes(section, /^ends$/i).length
        && /\bEurope\/Zurich\b/.test(displayed(section)) && displayedDates(section).length === 2);
    const references = section => unique(displayed(section).match(/\bWRES\d+\b/g) ?? []);
    const referenceSection = sectionWith(document, /^reservation number$/i, section => references(section).length === 1);
    const finalStatus = labelNodes(document, /^confirmed$/i);
    if (!itemSection || !timeSection || !referenceSection || finalStatus.length < 2) return { status: 'loading' };
    const hasConfirmedOutsideItem = finalStatus.some(node => !itemSection.contains(node));
    if (!hasConfirmedOutsideItem || seatFrom(displayed(itemSection)).join() !== slot.seat
      || !confirmsTime(displayedDates(timeSection), slot)) {
      throw new PortalError('The Book it confirmation differs from the prepared seat or time slot.');
    }
    return { status: 'confirmed', ok: true, state: 'confirmed', ...slot, reference: references(referenceSection)[0] };
  }

  const handlers = {
    'search-ready': searchReady, 'availability-preview': availability, prepare, next, inspect, submit, confirmed,
  };
  chrome.runtime.onMessage.addListener((request, sender, respond) => {
    if (sender.id !== chrome.runtime.id || !Object.hasOwn(handlers, request?.kind)) return false;
    Promise.resolve().then(() => handlers[request.kind](request)).then(respond).catch(error => {
      respond(error instanceof PortalError
        ? { status: error.status, message: error.message }
        : { status: 'error', message: 'The assistant could not read this version of the Book it form.' });
    });
    return true;
  });
})();
