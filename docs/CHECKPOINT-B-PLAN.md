# Checkpoint B + Tiago's UX round (Claude, 9 December 2026)

Owner: Tiago. Executor: Claude session "Book-it app design and UX improvements". Builds on [GEMINI-EXTENSION-MAP-PLAN.md](GEMINI-EXTENSION-MAP-PLAN.md). Checkpoint C (auto-book) stays unbuilt and unapproved.

## Tiago's requests (9 December 2026)

1. The app looks like AI slop. Redesign with the sloppy skill and the two Apple design skills.
2. Weekly hours + date overrides is unintuitive; the Seats study-window list is crowded and reads out of order.
3. Automate "Check availability" and "Sign in to Book it" where possible.
4. Clicking a desk should show, like Google Calendar, when that desk is taken during the day.
5. Use the map v2 from the other Claude session once it is ready.

## Decisions (Jev-confirmed where noted)

| Topic | Decision |
|---|---|
| Schedule model | One Apple Calendar-style week grid. Each block is **Every <weekday>** (stored in `weekly`) or **Only <date>** (stored in `overrides`). Editing one date of a weekly block copies that weekday's windows into an override ("date-specific day", with **Reset to weekly**). No data migration. (Jev 0.99) |
| Seats window picker | A strip of the next 6 days (Book it horizon: today + 5) and the selected day's windows in time order. Replaces 8 wrapped pills + select. |
| Availability check | Automatic for the selected saved window when Book it is ready. One attempt per scope; no automatic retry after a failure (manual Refresh stays). Never while the Book it tab is the active tab. |
| Sign-in | App opens an inactive background Book it tab when none exists, so a live HSG SSO session connects silently. If sign-in is needed, **Sign in to Book it** focuses that tab; once the search page is ready the worker returns focus to the app tab. Credentials and MFA stay manual. |
| Desk day timeline | First desk click for a date starts an hourly read-only day scan (once per date, cached 15 min, cancelled on date change); the timeline fills progressively. (Jev 0.88) Wording: **Returned** (free) / **Not returned** / **Your booking** / **Not checked**. Book it only lists free desks, so "Not returned" is never called "booked by someone". |
| Matcher (Checkpoint B) | Dry-run only. Shift tiers 0 → ±15 → ±30 min, same duration, same date; stop at the first tier with an allowed match (time slot wins). Favourites mode and single-desk mode; nearby desks only when table clusters exist, otherwise exact desk only. |
| Map | v1 map and legend stay until v2 is ported into `extension-app/` by the map v2 session (asked 9 Dec). |

## Contracts

### `extension-app/schedule.mjs` (pure)

- Keep `DAYS`, `upcomingWindows(profile, now)`.
- `addDays(date, n)`, `weekdayOf(date)` → `'mon'..'sun'`, `weekStart(date)` → Monday ISO date, `weekDates(date)` → 7 ISO dates Mon..Sun.
- `windowsOn(profile, date)` → `[{ start, end, repeat: 'weekly' | 'date' }]` sorted by start. A date with an override returns only override windows, all `'date'`.
- `isDateSpecific(profile, date)` → boolean.
- `upcomingDays(profile, now, count = 6)` → `[{ date, dateSpecific, windows: [{ start, end, repeat, past }] }]` for `now.date` .. `now.date + count - 1`; `past` = window already started (today, `start <= now.time`).
- `saveWindow(profile, { date, start, end, repeat, original })` → `{ weekly, overrides }`. `original` = `{ start, end }` being edited (absent when adding). Rules: quarter-hour times; `start < end`; no overlap; at most 3 per day; `repeat: 'weekly'` edits `weekly[weekdayOf(date)]` and, when `date` is date-specific, also that date's override; `repeat: 'date'` first copies the weekday's windows into an override for `date` if none exists. Moving a block between scopes removes `original` from the old scope.
- `deleteWindow(profile, { date, start, end, scope })` → `{ weekly, overrides }`. `scope: 'date'` removes it on that date only (creating an override from weekly if needed; an empty override means "no study on this date"); `scope: 'weekly'` removes it from `weekly` (and from that date's override if present).
- `resetDate(profile, date)` → `{ weekly, overrides }` without that override.
- Errors throw `InputError` from `state.mjs` with a user-facing sentence.

### `extension-app/matcher.mjs` (pure, new)

- `SHIFT_TIERS = [[0], [-15, 15], [-30, 30]]`.
- `shiftedSlot(slot, shift)` → `{ date, start, end, shift }` or `null` when it leaves 00:00–24:00.
- `matchTiers(slot, { exactOnly, now })` → tiers of shifted slots, dropping slots that start at or before `now` on `now.date`.
- `candidatesFor(profile, { mode, desk, nearby, neighbours })` → ordered candidate list. Favourites: exact favourite IDs in saved order, then (only if `profile.fallback`) `'*alternate'`. Desk: `[desk]`, then (only if `nearby` and `neighbours(desk)` returns groups) same-table IDs, then adjacent-table IDs.
- `bestMatch({ slot, profile, mode, desk, nearby, neighbours, results })` where `results` maps shift → `{ coverage: 'complete', seats: [{ seat, seatType }], checkedAt }` or `{ error, code }`. Returns `{ status: 'match' | 'no-match' | 'unverified' | 'needs-desk', match?, needsTier? }`. `needsTier` = the next tier index to check when no match is decided yet. Ranking: smallest `|shift|`, favourite before alternate, saved favourite order, earlier start; desk mode: exact desk, same table, adjacent table, then full ID. Hard exclusions (`excludedTypes`) always apply.
- `dayScanSlices(date, now, { from = '08:00', to = '22:00' })` → hourly `{ date, start, end }` slices; on `now.date` drop slices whose start is at or before `now.time`.
- `seatDayTimeline(seatId, scan, { bookings, windows })` → `[{ start, end, state: 'returned' | 'not-returned' | 'mine' | 'unknown' | 'pending' | 'past' }]` per slice, plus the seat's own bookings and the study windows for overlay. Exact full-ID match only (normalize case, keep leading zeros).

### `extension-app/worker.mjs` messages

- Existing messages unchanged, including the exact-saved-window guard on `check-availability`.
- `check-availability` accepts `auto: true`; an auto check is refused with `code: 'portal-in-use'` while the owned Book it tab is the active tab of its window.
- Replies on failure: `{ ok: false, error, code? }`. Codes: `portal-in-use`, `not-ready`, `login`, `overlap`, `quota`, `closed`, `time-rejected`, `selection`, `rate-limit`, `error`.
- `ensure-portal` → opens the fixed portal URL in an inactive tab if no owned tab is alive; never focuses. Reply `{ ok, created }`.
- `open-portal` accepts `purpose: 'sign-in'`; remembers the sender tab; when the owned tab later reports `search-ready: ready`, the worker focuses the app tab once and clears the flag.
- `check-slice` `{ date, start, end, auto }` → read-only search for a quarter-hour window today .. today+5, start after now, 15–480 minutes, not tied to saved windows. At most 40 slice searches per rolling 10 minutes (`rate-limit`). Cached 15 min in `chrome.storage.session`. Reply `{ ok, slice: { date, start, end, checkedAt, coverage: 'complete', seats } }`.
- All portal searches run through one serialized queue.
- Broadcast `chrome.runtime.sendMessage({ type: 'portal-changed' })` when the owned tab finishes loading, changes URL or closes.

### `extension-app/portal-readonly.js`

Only adds a machine `code` next to the existing `status`/`message` for overlap, quota, closed, rejected time, and an existing selection. No new handlers, no new clicks.

## Waves

1. Logic (parallel, exclusive files): schedule, matcher, worker + portal codes. Each with Node tests.
2. UI: tokens + shell (`styles.css`, `index.html`), week calendar component, day timeline component, `views.mjs` integration. Preview harness in `tools/extension-preview/` (stubbed `chrome`, synthetic data) for screenshots at desktop and narrow widths.
3. Map v2 port (map v2 session) when Tiago approves v2.
4. Independent verifier, README update, report.

## Status (9 December 2026, evening)

- **Done, offline:** waves 1 and 2, plus fixes for the independent review (9 findings). `node --test` 167/167. Every page checked in the preview harness (`node tools/extension-preview/server.mjs 4319`, then `http://localhost:4319/?portal=ready`, `?portal=login` or `?empty=1`) at 1440, 820 and 600 px wide.
- **Live-verified (9 December 2026, about 19:15 to 19:50, Chrome for Testing 1248 with a separate profile, read-only searches only):**
  - Book it opens in a background tab by itself; **Sign in to Book it** brings it to the front; after sign-in the app tab comes back by itself.
  - The automatic check ran 10 to 15 s after the app came back. Thu 10 Dec 13:00 to 17:00 first returned 0 desks (Book it's own page said the same), later 1.
  - Full desk day scan: 14 of 14 hours in about 110 s with Book it hidden.
  - Map v2 (wave 3, ported by the map session after Tiago approved it) renders live results: 504 desks, the free desk is green in 3D and in the plan.
  - Fixed during the run: hidden-tab timer stall in `portal-readonly.js` (issue 6 in `GEMINI-EXTENSION-MAP-PLAN.md`), and the sign-in prompt was hidden on days without a study window (`views.mjs`). `node --test` 172/172.
  - Test-harness note: Playwright's `connectOverCDP` turns on focus emulation, so every tab reports `visible` and the app never sees "back in front". Use raw CDP to drive the app when visibility matters.
- **Nearby desks wired (9 December 2026, evening):** `views.mjs` builds `buildNeighbours(getCatalog().spots)` on first use and passes `nearby` / `neighbours` to `bestMatch`. Opt-in per study window with **Allow nearby desks**, shown only when a desk is chosen (favourites mode is unchanged). Preview-checked: chosen desk taken at the exact time → same-table desk at the exact time wins over the chosen desk 15 minutes earlier.
- **Seats quick edit (same evening):** the chosen window pill (or the pencil) opens the Schedule editor form (`createWindowForm` in `week-calendar.mjs`) in place; **+** adds a window (`nextWindowDraft`). Study windows: dark green = this date only, sage `#CFEBC0` = every week; green is also the app accent.
- **Known limits:**
  - Day timeline text on the v1 blue (`#3A86C8`) is 4.35:1, under 4.5:1. The v2 colours pass.
  - If Book it is already signed in when you press **Sign in to Book it**, the app does not jump back by itself.
  - Week calendar: no autoscroll while dragging near the edge, no touch drag-create.
- **Checkpoint C (auto-book):** not approved, not built.
