# Checkpoint C: book a desk from the app (implementation plan)

> **For agentic workers:** execute this plan task by task, in order. If your harness has the superpowers skills, use `superpowers:subagent-driven-development` or `superpowers:executing-plans`; otherwise work through the checkboxes yourself. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Tiago can book the desk the app suggests with one confirmed click, and the Book it receipt (`WRES…` number) lands in the journal. This is Stage 1. Stage 2 (unattended booking at release time) is specified at the end and must not be built yet.

**Architecture:** The read-only path (`portal-readonly.js`, `check-availability`, `check-slice`) stays exactly as it is. A new content script `portal-book.js` holds every write action; the worker injects it on demand with `chrome.scripting` only during a booking attempt, so the write code is never in the page otherwise. A pure module `booking.mjs` owns the attempt state and its allowed transitions; `booking-runner.mjs` drives the owned Book it tab. Attempt state lives in `chrome.storage.local` and is written before every click that can change Book it.

**Tech stack:** Chrome MV3 extension, plain ES modules, Node 24 built-in test runner (`node --test`), zero dependencies.

**Spec:** this file, plus the C guardrails in [GEMINI-EXTENSION-MAP-PLAN.md](GEMINI-EXTENSION-MAP-PLAN.md) ("C execution guardrails", under the checkpoint table) and the live gotchas in the same file ("Checkpoint A live-verification issue log"). Background: [CHECKPOINT-B-PLAN.md](CHECKPOINT-B-PLAN.md), [BOOK-IT-UPDATE-PLAN.md](BOOK-IT-UPDATE-PLAN.md).

## Approval scope (Tiago, 9 December 2026)

| Approved for the executor | Owner-only (never done by the executor) |
|---|---|
| Build Stage 1 offline: code, fakes, Node tests, preview harness | Any contact with `businessplatform.unisg.ch` |
| Push branch `checkpoint-c` and open a **draft** PR into `codex/book-it-reliability` | Every live pilot: Tiago at the keyboard, approved by him at that time |
| | Checking that HSG allows automated booking (before **Submit for me** is used live) |
| | Verifying the release hour (before Stage 2 is built) |
| | Merging, tagging, releasing to friends |

`AGENTS.md` still says "Auto-book Checkpoint C remains separate and unapproved". That sentence is about live writes to HSG. For this offline build, this section governs. Do not edit `AGENTS.md`.

## Decisions (defaults the executor uses)

| # | Topic | Default |
|---|---|---|
| D1 | Scope | Stage 1 only: **Book this desk**, Tiago present. Stage 2 is specified, not built. (Jev 0.96 for "Stage 1 first, then Stage 2") |
| D2 | Feature switch | Settings → **Booking** → "Let this app book desks". Off by default. Off = no book button, and the worker refuses with code `booking-off`. |
| D3 | Submit mode | Default **Stop before Submit**: the app selects the desk and opens the Book it summary page; Tiago ticks the terms box and presses **Submit reservation** himself; the app then reads the receipt. Second option **Submit for me**: the app ticks "I accept the library terms of use" and submits. The confirm sheet says which one will happen. |
| D4 | Which desk | Only the exact seat ID shown in the confirm sheet. No fallback to another desk inside one attempt. |
| D5 | Cancel | Never. The app has no cancel code. To cancel, use Book it. |
| D6 | Friends | No tag, no release, no version published by this work. |

## Global constraints

- Pure Node ESM, zero dependencies, same behaviour on macOS and Windows. Tests: `node --test`.
- Exact seat IDs only, normalized with leading zeros (`006-EG-A09`); never match by numeric prefix. Use `normalizeSeatId` / `isExactSeatId` from `extension-app/seat-utils.mjs`.
- Quarter-hour times; dates today .. today + 5 (`HORIZON_DAYS` in `availability.mjs`); at most 3 bookings and 480 minutes per day (`withinAccountLimits` in `availability.mjs`).
- `extension-app/portal-readonly.js` does not change. Its guard tests keep every read-only assertion (Task 4 names the one manifest line that changes).
- Write code lives only in `extension-app/portal-book.js`. It is never listed in `manifest.json` `content_scripts` or `web_accessible_resources`.
- Persist the attempt phase before each click that can change Book it. Once `submitting` is stored, `book-submit` is never sent again for that attempt; an unclear outcome becomes `needs-review`.
- No `fetch` or `XMLHttpRequest` in extension code. No password, MFA, cookie or token handling.
- Every wait in `portal-book.js` uses a `sleep()` that starts each timer from a `MessageChannel` task, copied from `portal-readonly.js`. Chrome stalls chained timers in hidden tabs (issue 6 in GEMINI-EXTENSION-MAP-PLAN.md).
- Synthetic fixtures only: seat IDs from the A09 catalog, references such as `WRES0000001`, no real names or real reservation numbers. The repository is public.
- Do not touch: `AGENTS.md`, `extension/`, `ui/`, the legacy root `*.mjs` files, `docs/library-map/codex-baseline/`, generated map files (`docs/library-map/A09-*`, `docs/library-map-v2/*.svg`, `extension-app/assets/`), `extension-app/map.mjs`, `extension-app/map.css`.
- UI text: plain English, sentence case, same tone as the current app.
- Syntax check after each task (`node --check` checks only one file per call):

```bash
for f in extension-app/*.mjs extension-app/*.js; do node --check "$f" || echo "FAIL $f"; done
```

## Source material: the legacy write flow (unverified)

The old extension already has select, Next, summary check, terms box, Submit and receipt reading in `extension/portal.js` (lines 582 to 599 and 769 to 952). Port it; do not invent a new flow. It was never confirmed against live Book it, and the read path needed five live fixes in Checkpoint A. Treat every selector below as a guess until the live pilot.

| Page | URL `?id=` | What the code checks |
|---|---|---|
| Search | `wsd_search` | Result cards `.horizontal-card__container`, one **Add** button per card, selection bar `.selected-items-container` with "1 item selected", `#next-btn` |
| Details | `wsd_reservation` | Panel under "Reservation summary" holding "Start date and time", "End date and time", `Europe/Zurich`, the A09 library name, exactly one seat ID, two `dd.mm.yyyy HH:MM` values, exactly one **Submit reservation** button; terms checkbox labelled "I accept the library terms of use" next to a "Library terms of use" link |
| Confirmation | `wsd_reservation_summary` | "Reserved items (1)", "Time details" with "Starts" and "Ends", "Reservation number" with exactly one `WRES\d+`, "Confirmed" at least twice |

**Next** and **Submit reservation** load a new document, so the injected `portal-book.js` is gone after each of them. The runner injects it again on every page.

## File map

| File | Status | Responsibility |
|---|---|---|
| `extension-app/state.mjs` | modify | Journal accepts receipt-verified bookings (`source: 'book-it'`, `reference`) |
| `extension-app/booking.mjs` | create | Pure: booking options, attempt state, transitions, start checks |
| `extension-app/portal-book.js` | create | Content script, injected on demand: select, next, inspect, submit, confirmed |
| `extension-app/booking-runner.mjs` | create | Worker side: runs one attempt against the owned Book it tab |
| `extension-app/worker.mjs` | modify | New messages, recovery at start, tab watcher |
| `extension-app/manifest.json` | modify | Add `scripting` permission; version `0.2.0` |
| `extension-app/views.mjs`, `index.html`, `styles.css` | modify | Settings panel, **Book this desk**, confirm sheet, progress, receipt in the journal |
| `tools/extension-preview/chrome-stub.mjs` | modify | Fake booking replies for the preview harness |
| `extension-app/README.md`, this file | modify | User docs and status |
| `test/extension-state.test.mjs` | modify | Receipt tests |
| `test/extension-booking.test.mjs` | create | Pure state tests |
| `test/extension-portal-book.test.mjs` | create | Content script tests in `node:vm` with a fake DOM |
| `test/extension-booking-runner.test.mjs` | create | Runner and worker tests with a mocked `chrome` |
| `test/extension-availability.test.mjs` | modify | One manifest assertion (Task 4) |

## Review focus

The failure modes most likely to hurt Tiago that the happy path does not exercise. Each has a named test in its task.

1. The worker stops between the Submit click and the receipt. On restart the attempt becomes `needs-review` and no second submit happens. (Task 4: `recovery never resubmits`.)
2. Two app tabs press **Book** at the same moment. The second gets `busy`. (Task 4: `second attempt is refused while one is active`.)
3. A booking was made directly in Book it and is not in the journal. Book it shows an overlap or quota notice during the fresh search; the attempt fails and nothing is clicked. (Task 4: `portal overlap stops before select`.)
4. The summary page shows another seat or time than requested. Stop before Submit. (Task 3: `inspect rejects a different time`.)
5. Sign-in expires between steps (login page after Next). The attempt fails with "Sign in to Book it"; nothing is submitted. (Task 4: `login page after next fails safely`.)

---

### Task 0: Baseline

- [ ] **Step 1: Clone and branch** (use the commit your prompt names; otherwise `origin/codex/book-it-reliability`)

```bash
git clone https://github.com/ud-divine/hsg-book-it.git
cd hsg-book-it
git checkout -b checkpoint-c origin/codex/book-it-reliability
```

- [ ] **Step 2: Record the test baseline**

Run: `node --test`
Expected: `ℹ pass 173` and `ℹ fail 0` when this plan was written (the TAP reporter prints `# pass` and `# fail`). Write the pass count down for the final report. If anything fails before you change code, stop and report it.

---

### Task 1: The journal stores Book it receipts

**Files:**
- Modify: `extension-app/state.mjs` (`cleanBooking`, `readState`, `updateState`)
- Test: `test/extension-state.test.mjs`

**Interfaces:**
- Produces: journal entry `{ id, profileId, source: 'manual' | 'legacy-hsg' | 'book-it', seat, date, start, end, reference? }`. `reference` exists only when `source === 'book-it'`, matches `/^WRES\d{1,12}$/`, and is unique in the journal.
- Produces: `updateState(state, { type: 'record-receipt', profileId, booking: { seat, date, start, end, reference } })` → new state with the entry first. Worker-internal only: do not add `record-receipt` to the worker's `actions` set, so the app page cannot send it.

- [ ] **Step 1: Write the failing tests**
  - `record-receipt stores source book-it and the reference`: entry has `source === 'book-it'`, `reference === 'WRES0000001'`, `seat === '006-EG-A09'`.
  - `readState keeps book-it entries after a round trip`.
  - `readState rejects book-it without a valid reference` and `readState rejects a reference on a manual entry` (both throw `InputError`).
  - `record-receipt rejects a duplicate reference`.
  - `record-receipt still rejects an overlap with a manual booking` (existing `checkBookings` rule).
  - `record-receipt rejects an unknown profileId`.
- [ ] **Step 2: Run** `node --test test/extension-state.test.mjs`. Expected: the new tests fail.
- [ ] **Step 3: Implement.** Keep `VERSION = 1` (the change only adds a source). Version 0.1.0 of the extension cannot read a journal that holds `book-it` entries; Task 6 writes this into the README.
- [ ] **Step 4: Run** `node --test test/extension-state.test.mjs`. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Store Book it receipts in the journal"`

---

### Task 2: Pure booking state (`booking.mjs`)

**Files:**
- Create: `extension-app/booking.mjs`
- Test: `test/extension-booking.test.mjs`

**Interfaces:**
- Consumes: `InputError` (`state.mjs`); `zurichNow`, `withinAccountLimits`, `HORIZON_DAYS` (`availability.mjs`); `isExactSeatId`, `normalizeSeatId` (`seat-utils.mjs`).
- Produces:

```js
export const BOOKING_KEY = 'bookItBooking';            // chrome.storage.local key
export class CodedError extends InputError { constructor(message, code) }
export function initialBooking()
  // → { version: 1, enabled: false, mode: 'review', attempt: null, history: [], starts: [] }
export function readBooking(saved)                     // undefined → initialBooking(); invalid → InputError
export function setOptions(booking, { enabled, mode }) // mode: 'review' | 'submit'
export function startAttempt(booking, { slot, seat, requested, profileId, bookings, nowMs, id, ownership })
  // slot = { date, start, end }; requested = { start, end }; bookings = state.bookings (all profiles)
  // → { booking, attempt }   or throws CodedError
export function advance(booking, attemptId, phase, patch = {}, nowMs)  // → booking, or throws InputError
export function recoverOnStart(booking, nowMs)         // → booking
export function dismiss(booking, attemptId)            // → booking
```

- Attempt: `{ id, profileId, seat, date, start, end, requested: { start, end }, mode, phase, ownership, startedAt, updatedAt, reference?, message? }`; times are ISO strings; `ownership` matches `/^[A-Za-z0-9_-]{16,128}$/`.
- Phases and the only allowed moves:

| From | To |
|---|---|
| `preparing` | `prepared`, `failed` |
| `prepared` | `submitting` (mode `submit` only), `confirmed`, `needs-review` (receipt seen but the journal refuses it), `failed` |
| `submitting` | `confirmed`, `needs-review` |
| `needs-review` | `confirmed` (only with a `reference` in the patch) |
| `confirmed`, `failed` | none |

- `startAttempt` refuses with these codes, checked in this order: `booking-off` (not enabled), `needs-review` (the current attempt is `needs-review`), `busy` (the current attempt is `preparing`, `prepared` or `submitting`), `input` (seat not an exact ID, times not quarter-hour, `start >= end`), `past` (starts at or before Zurich now), `horizon` (after today + `HORIZON_DAYS`), `limits` (`withinAccountLimits` fails), `rate-limit` (5 starts already in the last 60 minutes). A `confirmed` or `failed` attempt moves to `history` automatically when a new one starts. `history` keeps the last 50.
- `recoverOnStart`: `preparing` → `failed` with message "Stopped before submitting. Nothing was booked."; `submitting` → `needs-review` with message "Check My Reservations in Book it. The app did not retry."; other phases unchanged.
- `dismiss`: moves the attempt to `history`; allowed for `confirmed`, `failed`, `needs-review` and `prepared`; throws for `preparing` and `submitting`.
- `setOptions({ enabled: false })` throws `InputError('Finish or dismiss the current booking first.')` while the attempt is `preparing`, `prepared` or `submitting`.

- [ ] **Step 1: Write the failing tests**, one per rule above: every allowed move passes; every other move throws; each refusal code; the code order (`booking-off` wins over `busy`); `recoverOnStart` for each phase; `dismiss` refusals; history capped at 50; rate limit counts only the last 60 minutes; `readBooking` rejects an unknown phase or a bad `ownership`.
- [ ] **Step 2: Run** `node --test test/extension-booking.test.mjs`. Expected: fail (module missing).
- [ ] **Step 3: Implement** the functions above. Pure: no `chrome`, no `Date.now()` (time comes in as `nowMs`).
- [ ] **Step 4: Run** the test file. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Add the booking attempt state machine"`

---

### Task 3: Write content script (`portal-book.js`)

**Files:**
- Create: `extension-app/portal-book.js` (classic script in an IIFE, like `portal-readonly.js`)
- Test: `test/extension-portal-book.test.mjs`

**Interfaces:**
- Produces these message kinds. Every reply is either a success object below or `{ status: 'error' | 'login', code, message }` with `code` in `login`, `mismatch`, `not-found`, `changed`, `error`.

| Kind | Request | Success reply |
|---|---|---|
| `book-select` | `{ date, start, end, seat }` | `{ status: 'selected', seat, seatType }` |
| `book-next` | `{ seat }` | `{ status: 'opening' }` |
| `book-inspect` | `{ seat, seatType?, date, start, end, ownership }` | `{ status: 'loading' }` or `{ status: 'prepared' }` |
| `book-submit` | `{ seat, seatType?, date, start, end, ownership }` | `{ status: 'submitting' }` |
| `book-confirmed` | `{ seat, date, start, end, ownership }` | `{ status: 'loading' }` or `{ status: 'confirmed', reference }` |

- Rules:
  - The listener answers only when `sender.id === chrome.runtime.id` and `kind` is one of the five above; for anything else it returns `false` without replying (so it never answers `search-ready` or `availability-snapshot`).
  - Loading twice in one page is harmless: `if (globalThis.__bookItWrite) return; globalThis.__bookItWrite = true;`
  - `book-select`: route is `wsd_search`; no selection bar is open; exactly one result card holds this exact seat with an enabled **Add**; click it; within 3.5 s the selection bar shows "1 item selected" and only this seat. Otherwise `not-found` or `changed`. It does not re-check the search form; the summary check in `book-inspect` is the hard gate.
  - `book-next`: clicks **Next** only if the bar still shows exactly `seat`.
  - `book-inspect`, `book-submit`, `book-confirmed`: port `inspect`, `submit`, `confirmed` and their helpers from `extension/portal.js`, including the `sessionStorage` markers `hsg-book-it-preparation` and `hsg-book-it-submission`. A second `book-submit` with the same `ownership` returns `submitting` without clicking.
  - A login form or a non-HSG host replies `{ status: 'login', code: 'login' }`.

- [ ] **Step 1: Write the failing tests.** Run the script in `node:vm` against a fake DOM. Reuse the fake DOM from `test/extension-availability.test.mjs` (built around line 56 and line 401). If you move it into a shared `test/fake-bookit-dom.mjs`, the existing test must still pass unchanged in behaviour.
  - `select clicks Add on the exact seat only` (cards `006-EG-A09` and `060-EG-A09`; only 006 is clicked).
  - `select refuses when a selection already exists`.
  - `select refuses a seat that is not in the results` → `not-found`.
  - `inspect rejects a different time` (summary 13:15, request 13:00) → `mismatch`.
  - `inspect rejects a summary with two seats`.
  - `submit ticks the terms box and clicks Submit once` (two calls, same ownership, one click).
  - `submit refuses without the terms checkbox`.
  - `confirmed returns the WRES reference` and `confirmed rejects another seat`.
  - `ignores read-only kinds` (`search-ready` → listener returns `false`).
  - `waits survive a hidden tab` (the fake `setTimeout` delays chained timers; `sleep` still resolves).
  - Guard: the source contains no `fetch(`, no `XMLHttpRequest`, and no message kind containing `cancel`.
- [ ] **Step 2: Run** `node --test test/extension-portal-book.test.mjs`. Expected: fail.
- [ ] **Step 3: Implement** by porting the legacy functions. Keep error messages short and user-facing.
- [ ] **Step 4: Run** the test file. Expected: all pass.
- [ ] **Step 5: Commit** `git commit -m "Add the on-demand Book it write script"`

---

### Task 4: Runner, worker wiring, manifest

**Files:**
- Create: `extension-app/booking-runner.mjs`
- Modify: `extension-app/worker.mjs`, `extension-app/manifest.json`
- Test: `test/extension-booking-runner.test.mjs`; modify `test/extension-availability.test.mjs` (one line)

**Interfaces:**
- Consumes: Task 1 `record-receipt`; Task 2 functions; Task 3 message kinds; from `worker.mjs`: `portalQueue`, `queue`, `getPortalStatus`, `portalMessage`, `tryFocus` (pass them in; export nothing new from `worker.mjs` except what tests need).
- Produces:

```js
export function createBookingRunner({ chrome, now, queue, portalQueue, getPortalStatus, portalMessage,
                                      tryFocus, readAppState, recordReceipt, broadcast })
  // → { book(request), onPortalUpdated(tabId, info, tab), recover() }
  // request = { date, start, end, seat, requested: { start, end } }
  // recordReceipt(profileId, { seat, date, start, end, reference }) → Promise<void> (runs updateState
  //   'record-receipt' inside the worker queue, bumps mutationGen, clears the availability cache)
```

- New worker messages (add to `actions`; same sender guard as today):

| Message | Reply |
|---|---|
| `booking-read` | `{ ok: true, booking }` |
| `booking-options` `{ enabled, mode }` | `{ ok: true, booking }` |
| `book-desk` `{ date, start, end, seat, requested }` | `{ ok: true, attempt }` when the attempt reaches `prepared` (review mode) or a final phase; `{ ok: false, error, code }` when it cannot start |
| `booking-dismiss` `{ attemptId }` | `{ ok: true, booking }` |

- After every phase write: `chrome.runtime.sendMessage({ type: 'booking-changed' })` (same best-effort style as `portal-changed`).
- `manifest.json`: `"permissions": ["storage", "scripting"]`, `"version": "0.2.0"`. `content_scripts` stays exactly as it is.

**Run sequence for `book(request)`** (the order matters; it is the safety design):

1. In `queue`: read app state and booking; `startAttempt` with a new `ownership = crypto.randomUUID()`; store phase `preparing`.
2. In `portalQueue` (the same serialized queue as every search):
   1. `getPortalStatus()` must be `ready`; otherwise `failed` with its code (`login` or `not-ready`).
   2. Fresh `availability-snapshot` for `{ date, start, end }` through `portalMessage` (no cache). Run `validatePortalSnapshot`. The seat must be in the result (exact ID). Book it notice codes (`overlap`, `quota`, `closed`, `time-rejected`, `selection`) → `failed`. Seat missing → `failed`, code `gone`, "Someone took this desk. Check again."
   3. `chrome.scripting.executeScript({ target: { tabId, frameIds: [0] }, files: ['portal-book.js'] })`, then `book-select`, then `book-next`.
   4. Poll `chrome.tabs.get(tabId)` every 500 ms for up to 20 s until the URL has `id=wsd_reservation` and status `complete`. A non-HSG host means sign-in expired → `failed`, code `login`. Inject again; send `book-inspect` every 500 ms for up to 10 s until `prepared`.
   5. Store `prepared`.
   6. Mode `review`: `tryFocus` the Book it tab and return the attempt. The watcher (step 4) finishes it.
   7. Mode `submit`: store `submitting` **first**, then send `book-submit` exactly once. Wait up to 60 s for `id=wsd_reservation_summary`, inject, send `book-confirmed` every 500 ms until `confirmed`, then step 3. Any other outcome after `submitting` (error, timeout, closed tab, lost reply) → `needs-review`.
3. Receipt: `recordReceipt(...)`, then store `confirmed` with the `reference`. If the journal refuses it (overlap or limits), store `needs-review` and put the reference in `message`.
4. Watcher (`onPortalUpdated`, called from the existing `tabs.onUpdated` listener for the owned tab): while the attempt is `prepared` or `submitting` and the tab reaches `id=wsd_reservation_summary` with status `complete`, inject and read `book-confirmed`, then step 3.
5. `recover()` runs once when the worker starts: `recoverOnStart`; if the attempt is then `needs-review` and the owned tab shows the confirmation page, try step 3 once. Never send `book-submit` from `recover()`.

- [ ] **Step 1: Write the failing tests** with a mocked `chrome` (copy the pattern from `test/extension-worker.test.mjs`; add `scripting.executeScript` that records calls, and tabs whose URL you change between polls):
  - `review mode stops at prepared and focuses Book it`.
  - `review mode records the receipt when the confirmation page loads`.
  - `submit mode stores submitting before book-submit` (assert the storage write happens before the message).
  - `submit mode records the receipt and ends confirmed`.
  - `lost submit reply becomes needs-review and never resubmits`.
  - `recovery never resubmits` (start with a stored `submitting` attempt → `needs-review`; zero `book-submit` messages).
  - `second attempt is refused while one is active` → `busy`.
  - `needs-review blocks new attempts until dismissed`.
  - `portal overlap stops before select` (snapshot reply with code `overlap` → `failed`; zero `executeScript` calls).
  - `seat gone from the fresh search fails without select`.
  - `login page after next fails safely` (tab URL moves to an SSO host → `failed`; zero `book-submit`).
  - `booking off refuses book-desk` → `booking-off`.
  - `record-receipt cannot be sent from the app page` → `Unknown action.`
- [ ] **Step 2: Change exactly one assertion** in `test/extension-availability.test.mjs`: `assert.deepEqual(manifest.permissions, ['storage'])` becomes `['storage', 'scripting']`. Keep every other assertion in that file (no `alarms`, no `notifications`, exactly one content script `portal-readonly.js`, the forbidden symbols, the refused kinds). Add a test `portal-book.js is never declared in the manifest` (not in `content_scripts`, no `web_accessible_resources`).
- [ ] **Step 3: Run** `node --test test/extension-booking-runner.test.mjs test/extension-availability.test.mjs`. Expected: new tests fail.
- [ ] **Step 4: Implement** the runner, the worker wiring, `recover()` at start, and the manifest change.
- [ ] **Step 5: Run** `node --test`. Expected: all pass, including every pre-existing test.
- [ ] **Step 6: Commit** `git commit -m "Run one booking attempt from the worker"`

---

### Task 5: UI

**Files:**
- Modify: `extension-app/views.mjs`, `extension-app/index.html`, `extension-app/styles.css`, `tools/extension-preview/chrome-stub.mjs`
- Test: extend `test/preview-ui.test.mjs` if it covers the stub; otherwise the preview check in Step 3 is the proof.

**Interfaces:**
- Consumes: Task 4 messages and the `booking-changed` broadcast.

**What to build:**
- **Settings** page: a new panel "Booking" after the profiles panel.
  - Checkbox "Let this app book desks" (off).
  - Two radio options: "Stop before Submit (you press Submit reservation)" (default) and "Submit for me (the app ticks the Library Terms of Use box)".
  - One line: "Bookings are real reservations under your HSG account. This app never cancels; cancel in Book it."
- **Seats** suggestion card (`renderSuggestion`, branch `result.status === 'match'`): when booking is on, `result.partial` is not set and the match was checked in the last 15 minutes, add a primary **Book this desk** button before **Show on map**.
- **Confirm sheet** (`<dialog>`, **Cancel** has initial focus, Esc closes):
  - Title "Book 006-EG-A09?"; line with day and time (reuse `matchTimeText`); "You asked for 13:00–17:00" only when the time is shifted.
  - Review mode text: "The app selects this desk and opens the Book it summary. You tick the terms box and press Submit reservation." Button **Prepare in Book it**.
  - Submit mode text: "The app ticks “I accept the library terms of use” and submits for you." Button **Book desk**.
- **Progress** in the suggestion card, from `booking.attempt`:

| Phase | Text | Action |
|---|---|---|
| `preparing` | "Selecting the desk in Book it…" | none |
| `prepared` (review) | "Waiting for you in Book it: tick the terms box and press Submit reservation." | **Open Book it**, **Dismiss** |
| `submitting` | "Submitting…" | none |
| `confirmed` | "Booked. Reference WRES…" | **Dismiss** |
| `needs-review` | "Check My Reservations in Book it. The app did not retry." | **Open Book it**, **Dismiss** |
| `failed` | the attempt `message` | **Dismiss** |

- **Bookings** page: rows with `source === 'book-it'` show the reference and "Confirmed by Book it".
- **Preview stub:** handle `booking-read`, `booking-options`, `book-desk` (review: `prepared` after 1 s; submit: `confirmed` with `WRES0000001` after 2 s), `booking-dismiss`; a `?booking=on` URL flag starts with booking enabled.

- [ ] **Step 1: Build** the pieces above.
- [ ] **Step 2: Run** `node --test`. Expected: all pass.
- [ ] **Step 3: Check in the preview harness:** `node tools/extension-preview/server.mjs 4319`, open `http://localhost:4319/?portal=ready&booking=on`. At 1440 px and 600 px wide, check: the button; the sheet in both modes; every progress state; keyboard (Tab to the button, Enter opens the sheet, Esc closes it); reduced motion. Delete the screenshots afterwards.
- [ ] **Step 4: Commit** `git commit -m "Add Book this desk to the Seats page"`

---

### Task 6: Docs, full check, draft PR

**Files:**
- Modify: `extension-app/README.md`, `docs/CHECKPOINT-C-PLAN.md` (Status section)

- [ ] **Step 1: README.** Replace the sentence that says the app never selects or submits with an accurate one: booking is off by default; what each mode does; the app never cancels and never handles passwords or MFA. Add: "After a booking from the app, do not go back to version 0.1.0; it cannot read the new journal entries."
- [ ] **Step 2: Status.** Fill in the Status section below: what is built, test count (baseline → new), not live-verified.
- [ ] **Step 3: Full check.**
  - `node --test` → `ℹ fail 0`.
  - The syntax loop from Global constraints → no `FAIL`.
  - `git diff --stat origin/codex/book-it-reliability` → only files from the file map.
- [ ] **Step 4: Push and open a draft PR** into `codex/book-it-reliability` with the report template below as the body.

```bash
git push -u origin checkpoint-c
gh pr create --draft --base codex/book-it-reliability --head checkpoint-c --title "Checkpoint C stage 1: book a desk from the app"
```

---

## Live pilot (Tiago only; not part of the autonomous run)

Do these only after the draft PR is reviewed and Tiago approves each one at the time. Tiago signs in himself. Use a slot he really wants.

1. **P0, HSG rules:** check the library's Book it rules or ask the library whether a browser helper may book. Required before P2.
2. **P1, Stop before Submit:** one real booking. The app selects and opens the summary; Tiago checks it and presses Submit. Expected: the journal shows the same `WRES` number as My Reservations in Book it.
3. **P2, Submit for me:** one real booking while Tiago watches. Same check.
4. Test the hidden-tab case on purpose: leave Book it in the background for more than 5 minutes before P1 or P2.
5. If a selector fails: stop, write down the DOM shape without personal data, fix it offline with a new fixture, then repeat the pilot.

## Stage 2: unattended booking at release time (specification only; do not build yet)

**Start only when:** P2 passed; HSG rules allow it; the release hour is verified (a read-only observation across the release time with Tiago's approval, or an answer from the library). Also verify which date opens: the extension uses today + 5 (`HORIZON_DAYS`), the legacy code assumed today + 6 after the release hour.

- **Permissions:** add `alarms` and `notifications` (update the manifest guard test on purpose).
- **Armed request:** `{ id, date, start, end, seats: [exact IDs in order], exactOnly, armedAt }`. The seat list is frozen when Tiago arms it and shown to him. Any edit disarms it. Saved or imported plans never arm themselves. **Stop auto-book** disarms; it never cancels a reservation.
- **Trigger:** `chrome.alarms.create(id, { when })` at the verified Zurich release instant. Port `zurichRelease` from `live-planner.mjs` (it handles daylight-saving changes) into `extension-app/release.mjs` with tests.
- **Catch-up:** on `chrome.runtime.onStartup` and on each alarm, try once if the request has not started and its start is still more than 15 minutes away.
- **Each run:** the Stage 1 pipeline in submit mode. The seat comes from `bestMatch` with the frozen seat order and the shift tiers.
- **Status words:** Waiting for release, Sign in required, Attempting, Confirmed, Needs review. Show the last attempt and the next check.
- **Limits:** one attempt per request; no retry after `submitting`; notification on Confirmed and Needs review.
- **Known limit:** a sleeping computer or a closed Chrome misses the release. Show it; do not hide it.

## Report template (draft PR body)

```markdown
## Checkpoint C stage 1
- Built: <tasks done>
- Tests: baseline <n> → now <m>, fail 0
- Preview harness checked: <yes/no, widths>
- Not done or not verified: live Book it (owner-only), Windows, <anything skipped>
- Selectors ported from legacy `extension/portal.js`, not live-verified: <list>
- Questions for Tiago: <list or none>
```

## Status

- 9 December 2026: plan written (Claude). Nothing built. Live bookings not approved.
