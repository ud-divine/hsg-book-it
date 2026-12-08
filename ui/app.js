"use strict";

const days = [
  ["mon", "Monday", "08:00", "22:00"],
  ["tue", "Tuesday", "08:00", "22:00"],
  ["wed", "Wednesday", "08:00", "22:00"],
  ["thu", "Thursday", "08:00", "22:00"],
  ["fri", "Friday", "08:00", "22:00"],
  ["sat", "Saturday", "09:00", "16:00"],
  ["sun", "Sunday", null, null]
];
const zurichDay = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit"
});
const dateLabel = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric"
});
const timestampLabel = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Zurich", dateStyle: "short", timeStyle: "short"
});
const clockPattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const dayPattern = /^\d{4}-\d{2}-\d{2}$/;
const $ = (id) => document.getElementById(id);

let draft;
let state;
let dirty = false;
let saving = false;
let pairing = false;
let actionPending = false;
let listKey = "";
let windowKey = "";
let previewPending = false;
let preview = null;
let renderedPreview = null;
let stateRequest = 0;

function element(tag, label, className) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (label !== undefined) node.textContent = label;
  return node;
}

function button(label, className, onClick) {
  const node = element("button", label, className);
  node.type = "button";
  node.addEventListener("click", onClick);
  return node;
}

function showFeedback(message, error = false, target = $("feedback")) {
  target.textContent = message || "";
  target.hidden = !message;
  target.classList.toggle("error", error);
}

function dateText(day) {
  const date = new Date(day + "T12:00:00Z");
  return validDate(day) ? dateLabel.format(date) : day;
}

function validDate(day) {
  if (!dayPattern.test(day)) return false;
  const date = new Date(day + "T12:00:00Z");
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === day;
}

function timestampText(stamp) {
  if (typeof stamp === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(stamp)) {
    return dateText(stamp.slice(0, 10)) + ", " + stamp.slice(11);
  }
  const value = new Date(stamp);
  return stamp && Number.isFinite(value.valueOf()) ? timestampLabel.format(value) : (stamp || "");
}

function today() {
  const parts = Object.fromEntries(zurichDay.formatToParts(new Date()).map(({ type, value }) => [type, value]));
  return parts.year + "-" + parts.month + "-" + parts.day;
}

async function api(path, method = "GET", payload) {
  const request = { method, cache: "no-store" };
  if (payload !== undefined) {
    request.headers = { "Content-Type": "application/json" };
    request.body = JSON.stringify(payload);
  }
  const response = await fetch(path, request);
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || data.message || "The server returned HTTP " + response.status + ".");
  }
  return data;
}

function profile() {
  return draft.profiles.find((item) => item.id === draft.activeProfileId);
}

function setDirty(value = true) {
  dirty = value;
  $("dirty").hidden = !dirty;
  $("save").disabled = saving || !dirty;
  if (state) renderWindowSearch();
}

function renderProfileOptions() {
  const options = draft.profiles.map((item) => {
    const option = element("option", item.name || "Unnamed profile");
    option.value = item.id;
    return option;
  });
  $("profile").replaceChildren(...options);
  $("profile").value = draft.activeProfileId;
}

function makeTimeInput(value, label, opening, closing, listener) {
  const input = element("input");
  input.type = "time";
  input.required = true;
  input.min = opening;
  input.max = closing;
  input.value = value;
  input.setAttribute("aria-label", label);
  input.addEventListener("input", () => {
    listener(input.value);
    setDirty();
  });
  return input;
}

function nextWindow(windows, opening, closing) {
  const previousEnd = windows.at(-1)?.[1];
  const start = previousEnd && previousEnd < closing ? previousEnd : opening;
  const [hours, minutes] = start.split(":").map(Number);
  const end = String(Math.min(hours + 2, 23)).padStart(2, "0") + ":" + String(minutes).padStart(2, "0");
  return [start, end > closing ? closing : end];
}

function renderDay(rowName, definition, windows, apply, drop) {
  const [, , opening, closing] = definition;
  const row = element("div", undefined, "day-row");
  const summary = element("div", rowName, "day-label");
  if (!drop) summary.append(element("small", opening ? opening + "–" + closing : "Closed"));
  row.append(summary);

  const content = element("div", undefined, "day-options");
  windows.forEach((window, index) => {
    const slot = element("div", undefined, "time-window");
    const remove = button("×", "button quiet danger remove-window", () => {
      windows.splice(index, 1);
      apply(windows);
      setDirty();
      renderSchedule();
    });
    remove.setAttribute("aria-label", "Remove slot " + (index + 1) + " for " + rowName);
    slot.append(
      makeTimeInput(window[0], "Start time for " + rowName + ", slot " + (index + 1), opening, closing, (value) => { window[0] = value; }),
      element("span", "–"),
      makeTimeInput(window[1], "End time for " + rowName + ", slot " + (index + 1), opening, closing, (value) => { window[1] = value; }),
      remove
    );
    content.append(slot);
  });

  const actions = element("div", undefined, "day-actions");
  if (opening && windows.length === 0) actions.append(element("span", drop ? "No bookings on this date" : "No slots", "muted"));
  if (opening) {
    const add = button("+ Slot", "button quiet", () => {
      windows.push(nextWindow(windows, drop ? "09:00" : opening, closing));
      apply(windows);
      setDirty();
      renderSchedule();
    });
    add.setAttribute("aria-label", "Add a slot for " + rowName);
    add.disabled = windows.length >= 3;
    actions.append(add);
  }
  if (drop) actions.append(button("Use weekly schedule", "button quiet", drop));
  content.append(actions);
  row.append(content);
  return row;
}

function overrideHours(date) {
  return [date, dateText(date), "00:00", "23:59"];
}

function renderSchedule() {
  const selected = profile();
  $("weekly").replaceChildren(...days.map((day) => renderDay(
    day[1], day, selected.weekly[day[0]] || [], (windows) => { selected.weekly[day[0]] = windows; }
  )));
  $("overrides").replaceChildren(...Object.keys(selected.overrides).sort().map((date) => renderDay(
    dateText(date), overrideHours(date), selected.overrides[date], (windows) => { selected.overrides[date] = windows; }, () => {
      delete selected.overrides[date];
      setDirty();
      renderSchedule();
    }
  )));
}

function renderMode() {
  const live = draft.mode === "hsg";
  $("hsg-mode-hint").hidden = !live;
  $("auto-booking-controls").hidden = !live;
  $("auto-submit").disabled = saving || !live;
  $("auto-label").textContent = live ? "Search on a schedule even when automatic booking is off" : "Run the demo automatically";
}

function renderForm() {
  const selected = profile();
  renderProfileOptions();
  $("profile").disabled = saving;
  $("add-profile").disabled = saving;
  $("remove-profile").disabled = saving || draft.profiles.length === 1;
  $("profile-name").value = selected.name;
  $("min-minutes").value = selected.minMinutes;
  $("seats").value = selected.seats.join("\n");
  $("excluded-types").value = (selected.excludedTypes || []).join("\n");
  $("fallback").checked = selected.fallback;
  $("mode").value = draft.mode;
  $("release-time").value = draft.releaseTime;
  $("release-verified").checked = draft.releaseVerified === true;
  $("library-automation").checked = draft.libraryAutomationAllowed === true;
  $("auto").checked = draft.auto;
  $("auto-submit").checked = selected.autoSubmit === true;
  renderMode();
  renderSchedule();
}

function renderBooking(booking) {
  const row = element("li");
  const info = element("div", undefined, "record-info");
  const isDemo = booking.source === "demo";
  info.append(element("strong", booking.seat), element("span", isDemo ? "Demo" : "Confirmed", isDemo ? "pill neutral" : "pill"));
  row.append(info, element("span", dateText(booking.date) + " · " + booking.start + "–" + booking.end, "muted"));
  if (!isDemo) {
    const link = element("a", "Download for Apple Calendar");
    link.href = "/api/calendar/" + encodeURIComponent(booking.id);
    row.append(link);
  }
  return row;
}

function renderCandidate(candidate) {
  const row = element("li");
  const info = element("div", undefined, "record-info");
  info.append(element("strong", candidate.seat), button("Simulate booking", "button quiet", () => {
    runAction("/api/book", { id: candidate.id });
  }));
  row.append(info, element("span", dateText(candidate.date) + " · " + candidate.start + "–" + candidate.end, "muted"));
  return row;
}

function renderEvent(event) {
  const row = element("li");
  row.append(element("time", timestampText(event.time), "event-time"), element("span", event.message));
  return row;
}

const describeIntervals = ranges => ranges.length ? ranges.map(pair => pair.join("–")).join(", ") : "none";

function renderLiveStatus(status, live) {
  const code = live ? (status.bridgeCode || "") : "";
  if ($("bridge-code").value !== code) {
    $("bridge-code").value = code;
    showFeedback("", false, $("bridge-feedback"));
  }
  $("copy-bridge").disabled = !code;
  $("pair-chrome").disabled = !code || pairing || (status.connected && !status.extensionUpdateRequired);
  $("pairing-card").hidden = !live;
  $("record-card").hidden = !live;

  const prepared = live ? status.prepared : null;
  $("prepared").hidden = !prepared;
  if (prepared) {
    const inProgress = prepared.phase === "automatic" || prepared.phase === "submitting";
    const instructions = {
      automatic: ["Match found", status.portal === "ready"
        ? "The extension will submit this booking in your Book it tab."
        : "Open Book it to check the sign-in and booking status."],
      submitting: ["Booking in progress", "Leave the Book it tab open while the extension waits for confirmation."],
      check: ["Check the result in Book it", "Check My Requests before dismissing this slot or starting another search."],
      manual: ["Booking ready to review", "Accept the terms and submit in Book it. Leave the tab open for the assistant to read the confirmation."],
    };
    const [title, detail] = instructions[prepared.phase] || instructions.manual;
    $("prepared-title").textContent = title;
    $("prepared-instructions").textContent = detail;
    $("prepared-seat").textContent = prepared.seat;
    $("prepared-time").textContent = dateText(prepared.date) + " · " + prepared.start + "–" + prepared.end;
    $("prepared-remaining").hidden = !prepared.reviewOnly || !Array.isArray(prepared.remainingGaps);
    $("prepared-remaining").textContent = $("prepared-remaining").hidden ? ""
      : "Review only. If you confirm this slot, time still uncovered: " + describeIntervals(prepared.remainingGaps) + ".";
    $("prefill-booking").hidden = inProgress;
    $("prefill-booking").disabled = actionPending;
    $("clear-prepared").disabled = actionPending || status.busy || prepared.phase === "submitting";
  }
}

function renderWindowSearch() {
  const { status } = state;
  const schedule = status.searchWindows;
  $("window-search").hidden = !schedule;
  if (!schedule) return;
  const dates = Object.keys(schedule);
  const date = $("search-date");
  date.min = dates[0];

  const selected = $("search-window");
  const active = state.settings.profiles.find(item => item.id === state.settings.activeProfileId);
  const outside = validDate(date.value) && !(status.searchHorizon ?? dates).includes(date.value);
  const weekday = validDate(date.value) ? days[(new Date(date.value + "T12:00:00Z").getUTCDay() + 6) % 7][0] : "";
  const windows = schedule[date.value] ?? active?.overrides?.[date.value] ?? active?.weekly?.[weekday] ?? [];
  const key = JSON.stringify([date.value, windows]);
  if (key !== windowKey) {
    windowKey = key;
    const previous = selected.dataset.date === date.value ? selected.value : "";
    const prompt = element("option", windows.length ? "Choose a window" : date.value ? "No saved windows" : "Choose a date first");
    prompt.value = "";
    selected.replaceChildren(prompt, ...windows.map(([start, end]) => {
      const option = element("option", start + "–" + end);
      option.value = start + "/" + end;
      return option;
    }));
    selected.value = windows.some(pair => pair.join("/") === previous) ? previous : "";
    selected.dataset.date = date.value;
  }
  selected.disabled = !windows.length;
  const index = windows.findIndex(pair => pair.join("/") === selected.value);
  const coverage = status.searchCoverage?.[date.value]?.[index];
  $("window-coverage").hidden = !coverage?.confirmed.length;
  $("window-coverage").textContent = $("window-coverage").hidden ? ""
    : "Confirmed in local journal: " + describeIntervals(coverage.confirmed) + ". Uncovered: " + describeIntervals(coverage.remaining) + ".";
  $("find-window").disabled = $("scan").disabled || dirty || outside || previewPending || index < 0 || coverage?.remaining.length === 0;
  $("window-auto-hint").hidden = !(active?.autoSubmit && state.settings.releaseVerified && state.settings.libraryAutomationAllowed);
  $("preview-window").disabled = $("find-window").disabled || Boolean(coverage?.confirmed.length);
  const keyForPreview = previewKey();
  if (preview && (keyForPreview !== preview.key || outside || coverage?.confirmed.length)) preview = null;
  const snapshot = !dirty && !outside && !coverage?.confirmed.length ? preview?.result ?? null : null;
  const previewStatus = outside ? "Outside the checked booking horizon. Availability unknown."
    : dirty ? "Save preferences before checking availability."
    : previewPending ? "Checking availability. No seat will be selected."
    : snapshot ? snapshot.source + " · " + snapshot.date + " · " + snapshot.start + "–" + snapshot.end
      + " · last checked " + timestampText(snapshot.checkedAt) + " (Zurich). "
      + (snapshot.seats.length ? "Snapshot only; seats can change." : "No eligible seats at that check.")
    : preview?.error || "Not checked. Checking availability does not prepare or book a seat.";
  if ($("preview-status").textContent !== previewStatus) $("preview-status").textContent = previewStatus;
  if (snapshot !== renderedPreview) {
    renderedPreview = snapshot;
    $("preview-seats").replaceChildren(...(snapshot?.seats || []).map(item =>
      element("li", item.seat + (item.seatType ? " · " + item.seatType : ""))));
  }
}

function renderDashboard() {
  if (!state) return;
  const status = state.status || {};
  const live = state.settings.mode === "hsg";
  const mode = $("mode-pill");
  mode.textContent = live ? "HSG Book it" : "Demo";
  mode.classList.toggle("attention", !live);
  const connection = $("connection-pill");
  connection.textContent = live ? (status.extensionUpdateRequired ? "Reload extension"
    : status.connected ? "Extension connected" : "No recent extension contact")
    : (status.busy ? "Searching…" : "Demo");
  connection.classList.toggle("neutral", live ? !status.connected : !status.busy);
  const portal = $("portal-status");
  portal.hidden = !live;
  const portalLabel = {
    login: "Book it: sign-in required",
    ready: "Book it: search ready",
  }[status.portal] || "Book it: sign-in not yet checked";
  if (portal.textContent !== portalLabel) portal.textContent = portalLabel;
  const message = status.message || (live
    ? "Pair the Chrome extension and sign in to your HSG account."
    : "Set your study hours to try a demo search.");
  if ($("status-message").textContent !== message) $("status-message").textContent = message;
  $("next-scan").hidden = !status.nextScan;
  $("next-scan").textContent = status.nextScan ? "Next search · " + timestampText(status.nextScan) : "";
  $("schedule-detail").textContent = live ? [
    status.pauseReason, status.lastAttempt && "Last search attempt: " + timestampText(status.lastAttempt) + " (Zurich).",
    status.missedRelease && "Missed release check: " + status.missedRelease + "."
  ].filter(Boolean).join(" ") : "";
  $("schedule-detail").hidden = !$("schedule-detail").textContent;
  const autoSubmit = state.settings.releaseVerified && state.settings.libraryAutomationAllowed && state.settings.profiles.find(item => item.id === state.settings.activeProfileId)?.autoSubmit;
  $("scan").textContent = live && autoSubmit ? "Find and book now" : "Search now";
  $("scan").disabled = actionPending || previewPending || status.busy || (live && (
    !status.connected || status.extensionUpdateRequired || status.portal !== "ready" || Boolean(status.prepared)));
  renderWindowSearch();
  $("record-submit").disabled = actionPending;
  renderLiveStatus(status, live);

  const bookings = state.bookings || [];
  const events = state.events || [];
  const candidates = live ? [] : (status.candidates || []);
  const currentListKey = JSON.stringify([bookings, events, candidates]);
  if (currentListKey !== listKey) {
    listKey = currentListKey;
    $("bookings").replaceChildren(...bookings.map(renderBooking));
    $("booking-count").textContent = String(bookings.length);
    $("bookings-empty").hidden = bookings.length > 0;
    $("events").replaceChildren(...events.map(renderEvent));
    $("events-empty").hidden = events.length > 0;
    $("candidates").replaceChildren(...candidates.map(renderCandidate));
    $("candidates").hidden = candidates.length === 0;
  }
  for (const control of $("candidates").querySelectorAll("button")) {
    control.disabled = actionPending || status.busy;
  }
}

function applyState(upcoming) {
  const previousSettings = JSON.stringify(state?.settings);
  state = upcoming;
  if (!draft || (!dirty && !saving && previousSettings !== JSON.stringify(state.settings))) {
    draft = structuredClone(state.settings);
    renderForm();
  }
  renderDashboard();
}

async function refresh() {
  if (saving || actionPending) return;
  const request = ++stateRequest;
  try {
    const updated = await api("/api/state");
    if (request !== stateRequest) return;
    if (!draft) showFeedback("");
    applyState(updated);
  } catch (error) {
    if (request === stateRequest && !draft) {
      showFeedback("The local server is unavailable. " + error.message, true);
    }
  }
}

async function runAction(path, payload = {}, target = $("feedback")) {
  if (actionPending) return false;
  actionPending = true;
  stateRequest++;
  renderDashboard();
  showFeedback("", false, target);
  try {
    const result = await api(path, "POST", payload);
    if (result.settings) applyState(result);
    if (target !== $("feedback")) showFeedback(result.status?.message, false, target);
    return true;
  } catch (error) {
    showFeedback(error.message, true, target);
    return false;
  } finally {
    actionPending = false;
    renderDashboard();
  }
}

function preferenceLines(id) {
  const lines = $(id).value.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
  return [...new Set(lines)];
}

function saveInputs() {
  const current = profile();
  current.name = $("profile-name").value.trim();
  current.minMinutes = Number($("min-minutes").value);
  current.seats = preferenceLines("seats");
  current.excludedTypes = preferenceLines("excluded-types");
  current.fallback = $("fallback").checked;
  if (draft.mode === "hsg") current.autoSubmit = $("auto-submit").checked;
  const mode = $("mode").value;
  draft.auto = draft.mode === mode && $("auto").checked;
  draft.mode = mode;
  draft.releaseTime = $("release-time").value;
  draft.releaseVerified = $("release-verified").checked;
  draft.libraryAutomationAllowed = $("library-automation").checked;
}

function validateWindows(windows, day, label) {
  const [, , opening, closing] = day;
  const sorted = windows.slice().sort((first, second) => first[0].localeCompare(second[0]));
  sorted.forEach(([start, end], index) => {
    if (!opening || !clockPattern.test(start) || !clockPattern.test(end) || start < opening || end > closing || start >= end) {
      throw new Error("Check the hours for " + day[1] + " in the “" + label + "” profile.");
    }
    if (index > 0 && sorted[index - 1][1] > start) {
      throw new Error("Two slots overlap on " + day[1] + " in the “" + label + "” profile.");
    }
  });
}

function validateSettings() {
  if (!clockPattern.test(draft.releaseTime)) throw new Error("Enter a valid release time.");
  for (const item of draft.profiles) {
    if (!item.name) throw new Error("Enter a name for every profile.");
    if (!Number.isInteger(item.minMinutes) || item.minMinutes < 15 || item.minMinutes > 480) {
      throw new Error("Enter a duration from 15 to 480 minutes in the “" + item.name + "” profile.");
    }
    for (const day of days) {
      validateWindows(item.weekly[day[0]] || [], day, item.name);
    }
    for (const [date, windows] of Object.entries(item.overrides)) {
      if (!validDate(date)) throw new Error("Enter a valid override date.");
      validateWindows(windows, overrideHours(date), item.name);
    }
  }
}

$("preferences").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!draft || saving) return;
  showFeedback("");
  saving = true;
  stateRequest++;
  setDirty();
  const controls = [...$("preferences").elements].filter((control) => !control.disabled);
  saveInputs();
  controls.forEach((control) => { control.disabled = true; });
  try {
    validateSettings();
    const updated = await api("/api/settings", "PUT", draft);
    setDirty(false);
    state = updated;
    draft = structuredClone(updated.settings);
    showFeedback("Preferences saved.");
  } catch (error) {
    showFeedback(error.message, true);
  } finally {
    saving = false;
    controls.forEach((control) => { control.disabled = false; });
    setDirty(dirty);
    renderForm();
    renderDashboard();
  }
});

for (const id of ["profile-name", "min-minutes", "seats", "excluded-types", "fallback", "mode", "release-time", "release-verified", "library-automation", "auto", "auto-submit"]) {
  $(id).addEventListener("input", () => {
    if (!draft) return;
    if (id === "release-time") $("release-verified").checked = false;
    saveInputs();
    if (id === "profile-name") renderProfileOptions();
    if (id === "mode") {
      $("auto").checked = draft.auto;
      renderMode();
    }
    setDirty();
  });
}

$("profile").addEventListener("change", () => {
  saveInputs();
  draft.activeProfileId = $("profile").value;
  renderForm();
  setDirty();
});

$("add-profile").addEventListener("click", () => {
  saveInputs();
  if (draft.profiles.length >= 20) {
    showFeedback("You can save up to 20 profiles.", true);
    return;
  }
  const id = crypto.randomUUID();
  draft.profiles.push({ id, name: "New profile", seats: [], excludedTypes: [], fallback: true, autoSubmit: false, weekly: {}, overrides: {}, minMinutes: 60 });
  draft.activeProfileId = id;
  renderForm();
  setDirty();
  $("profile-name").focus();
  $("profile-name").select();
});

$("remove-profile").addEventListener("click", () => {
  if (draft.profiles.length < 2) return;
  draft.profiles = draft.profiles.filter((item) => item.id !== draft.activeProfileId);
  draft.activeProfileId = draft.profiles[0].id;
  renderForm();
  setDirty();
});

$("add-override").addEventListener("click", () => {
  if (!draft) return;
  const input = $("override-date");
  const date = input.value;
  if (!validDate(date)) {
    showFeedback("Choose a date for the override.", true);
    input.focus();
    return;
  }
  const selected = profile();
  if (Object.hasOwn(selected.overrides, date)) {
    showFeedback("An override already exists for this date.");
    return;
  }
  selected.overrides[date] = [];
  input.value = "";
  showFeedback("");
  setDirty();
  renderSchedule();
});

$("scan").addEventListener("click", () => {
  if (dirty) {
    showFeedback("Save your preferences to use them for this search.", true);
    return;
  }
  runAction("/api/scan");
});

for (const id of ["search-date", "search-window"]) {
  $(id).addEventListener("change", () => {
    showFeedback("", false, $("window-search-feedback"));
    if (state) renderWindowSearch();
  });
}

function previewKey() {
  return JSON.stringify([state.settings, $("search-date").value, $("search-window").value]);
}

$("preview-window").addEventListener("click", () => {
  if ($("preview-window").disabled || previewPending) return;
  const key = previewKey();
  const date = $("search-date").value;
  const [start, end] = $("search-window").value.split("/");
  if (!state.status.searchWindows?.[date]?.some(pair => pair[0] === start && pair[1] === end)) return;
  const requestId = crypto.randomUUID();
  preview = null;
  previewPending = true;
  renderDashboard();
  function finish(result, error) {
    clearTimeout(timer);
    document.removeEventListener("hsg-book-it-preview-result", onResult);
    previewPending = false;
    preview = key === previewKey() ? { key, result, error } : null;
    renderDashboard();
  }
  function onResult({ detail }) {
    if (detail?.requestId !== requestId) return;
    const r = detail.result;
    if (detail.ok === true && r?.date === date && r.start === start && r.end === end && r.source === "Book it"
      && typeof r.checkedAt === "string" && Number.isFinite(Date.parse(r.checkedAt))
      && Array.isArray(r.seats) && r.seats.every(item => typeof item?.seat === "string")) finish(r);
    else finish(null, "Availability unknown. " + (detail.message || "Could not verify the requested window."));
  }
  const timer = setTimeout(() => finish(null, "Availability unknown. No verified response from the extension."), 65_000);
  document.addEventListener("hsg-book-it-preview-result", onResult);
  document.dispatchEvent(new CustomEvent("hsg-book-it-preview", { detail: { requestId, date, start, end } }));
});

$("find-window").addEventListener("click", () => {
  if ($("find-window").disabled) return;
  const date = $("search-date").value;
  const [start, end] = $("search-window").value.split("/");
  if (!state.status.searchWindows?.[date]?.some(pair => pair[0] === start && pair[1] === end)) return;
  runAction("/api/scan", { date, start, end }, $("window-search-feedback"));
});

$("pair-chrome").addEventListener("click", () => {
  if (pairing || !$("bridge-code").value) return;
  pairing = true;
  const button = $("pair-chrome");
  const feedback = $("pair-chrome-status");
  button.disabled = true;
  showFeedback("Pairing with Chrome…", false, feedback);
  const requestId = crypto.randomUUID();
  function finish(ok, message) {
    clearTimeout(timer);
    document.removeEventListener("hsg-book-it-pair-result", onResult);
    pairing = false;
    showFeedback(message, !ok, feedback);
    if (!ok) button.disabled = false;
    refresh();
  }
  function onResult(event) {
    if (event.detail?.requestId !== requestId) return;
    const ok = event.detail.ok === true;
    finish(ok, ok ? "Chrome paired." : event.detail.message || "Chrome could not pair.");
  }
  const timer = setTimeout(() => finish(false, "Reload the HSG Book it extension in Chrome, then refresh this tab."), 10_000);
  document.addEventListener("hsg-book-it-pair-result", onResult);
  document.dispatchEvent(new CustomEvent("hsg-book-it-pair", { detail: { requestId } }));
});

$("copy-bridge").addEventListener("click", async () => {
  const input = $("bridge-code");
  const feedback = $("bridge-feedback");
  if (!input.value) return;
  try {
    await navigator.clipboard.writeText(input.value);
    showFeedback("Pairing code copied.", false, feedback);
  } catch {
    input.focus();
    input.select();
    showFeedback("Pairing code selected. Press Ctrl+C to copy it.", false, feedback);
  }
});

$("prefill-booking").addEventListener("click", () => {
  const prepared = state?.status?.prepared;
  if (!prepared) return;
  $("record-card").open = true;
  for (const field of ["date", "start", "end", "seat"]) {
    $("record-" + field).value = prepared[field];
  }
  $("record-id").value = "";
  $("record-date").focus();
  showFeedback("Save this slot once Book it confirms it, if it is missing from your bookings.", false, $("record-feedback"));
});

$("clear-prepared").addEventListener("click", () => {
  runAction("/api/clear");
});

$("sign-in").addEventListener("click", () => {
  const button = $("sign-in");
  const feedback = $("open-book-it-status");
  button.disabled = true;
  showFeedback("Opening Book it in Chrome…", false, feedback);
  const requestId = crypto.randomUUID();
  function finish(ok, message) {
    clearTimeout(timer);
    document.removeEventListener("hsg-book-it-open-result", onResult);
    button.disabled = false;
    showFeedback(ok ? "" : message, !ok, feedback);
    if (ok) refresh();
  }
  function onResult(event) {
    if (event.detail?.requestId !== requestId) return;
    finish(event.detail.ok === true, event.detail.message || "Chrome could not open Book it.");
  }
  const timer = setTimeout(() => finish(false, "Reload the HSG Book it extension in Chrome, then refresh this tab."), 10_000);
  document.addEventListener("hsg-book-it-open-result", onResult);
  document.dispatchEvent(new CustomEvent("hsg-book-it-open", { detail: { requestId } }));
});

$("record-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload = {
    date: $("record-date").value,
    start: $("record-start").value,
    end: $("record-end").value,
    seat: $("record-seat").value.trim(),
    id: $("record-id").value.trim()
  };
  if (payload.end <= payload.start || !payload.seat) {
    showFeedback("Enter the seat ID and check the booking times.", true, $("record-feedback"));
    return;
  }
  if (!payload.id) delete payload.id;
  if (await runAction("/api/record", payload, $("record-feedback"))) {
    $("record-form").reset();
    $("record-date").value = today();
  }
});

$("record-date").value = today();
refresh();
setInterval(refresh, 4000);
