# HSG Book it Repository Context for Agents

## Current Assignment (8 December 2026)

- **Completed (9 December 2026):**
  - **Slice 1 (`extension-app/` standalone shell, Codex):** Unpacked MV3 shell (`manifest.json`, `worker.mjs`, `state.mjs`, `schedule.mjs`), on-device storage, toolbar open/focus tab, **Seats** / **Schedule** / **Bookings** / **Settings** workflows, and safe one-time import from a copy of legacy state; legacy `extension/` and `ui/` preserved untouched as rollback.
  - **Offline A09 Map & UI Layout Integration (Antigravity team):** Built `docs/library-map/sync-extension-assets.mjs` -> `extension-app/assets/` (`504` spots: `206` EG, `298` OG), pure `extension-app/seat-utils.mjs`, interactive 3D/flat `extension-app/map.mjs` with pure colour-only desk coding (`#9AA39F`/`#7C8682` bookable grey, `#181C1A` non-bookable black, `#2E7D4F` favourite dark green, `#F5A623` recorded booking gold), **Seats** context bar + List sync, **Bookings** (`Locate seat`), and **Settings** (ordered favourites list).
  - **Checkpoint A / Gate 2 Read-only Book it Availability (Antigravity team):** Built `extension-app/availability.mjs`, read-only `extension-app/portal-readonly.js` (`search-ready` and `availability-snapshot` only; zero booking/navigation handlers), minimal HSG `host_permissions` in `manifest.json`, `portal-status` / `check-availability` + session invalidation in `worker.mjs`, floor-wide **All returned seats** | **Matches my preferences** filter, and `#3A86C8` returned-seat blue highlights + `test/extension-availability.test.mjs`. Verified against live HSG Book it (`bootstrap-datetimepicker` `.picker-switch` / `aria-hidden="true"` calendar toggle and standard ServiceNow empty-results subtitle handling, `106/106` Node tests).
- **Next (Owner: Codex or Claude):** Checkpoints B and C are handed off to Codex or Claude (9 December 2026), starting with discussing Tiago's additional improvements before implementing Checkpoint B (Apple Calendar-style week drag scheduler, per-request desk choice, and dry-run matcher). All three Checkpoint B rules are approved by Tiago (`8–9 Dec 2026`: time slot wins, same-duration shifts with **Exact time only**, and nearby desks opt-in scoped to automated seat booking / dry-run previews). Auto-book **Checkpoint C** remains separate and unapproved.
- **Live Book it Gotchas (Checkpoint A Issue Log):** Watch out for (1) `.picker-switch` and plain `<td class="day">` without `role="gridcell"` or `aria-label`, (2) `aria-hidden="true"` on the `.datepickericon` calendar button itself, (3) ServiceNow's benign empty subtitle (`"Sorry about that! You can search to reserve something else, or try another time or location."`), (4) strict 15-minute time increments on `#startTime`/`#endTime`, and (5) `chrome.storage.session` clearing when reloading the unpacked extension (re-link by clicking **Open Book it** once). See `docs/GEMINI-EXTENSION-MAP-PLAN.md#checkpoint-a-live-verification-issue-log-9-december-2026` for full details.

## Repository State & Canonical Docs

- **Branch & baseline:** `codex/book-it-reliability` at tracked commit `6738fff`. `AGENTS.md` and `docs/` are untracked planning and map reference files; preserve them and never alter `docs/library-map/codex-baseline/`.
- **Read first:**
  1. [docs/BOOK-IT-UPDATE-PLAN.md](docs/BOOK-IT-UPDATE-PLAN.md) — reliability work baseline, Phases 1 to 3 status, and safety rules.
  2. [docs/GEMINI-EXTENSION-MAP-PLAN.md](docs/GEMINI-EXTENSION-MAP-PLAN.md) — standalone Chrome extension architecture, Slice 1 approval, and gated rollout plan.
  3. [docs/library-map/README.md](docs/library-map/README.md) — A09 EG/OG map pipeline, approved visual/stacked preview contract, and rebuild commands.

## Working Rules & Quick Verification

- **Never hand-edit generated files:** `docs/library-map/A09-*.svg`, `docs/library-map/A09-*.csv`, and `docs/library-map/map-preview.html` are generated artifacts. Edit `docs/library-map/build-maps.mjs` or `docs/library-map/build-preview.mjs` and regenerate.
- **Cross-platform Node.js only:** Keep scripts pure Node.js ESM with zero external dependencies so macOS and Windows behave identically.
- **No live bookings or secrets:** Never commit or log HSG credentials, pairing keys, PII, or personal booking receipts. Never trigger live HSG reservations or cancellations without explicit owner approval.
- **Exact seat IDs only:** Preserve full normalized IDs with leading zeros (for example `006-EG-A09`); never match desks by numeric prefix alone.

```bash
node --test
node --check docs/library-map/build-maps.mjs docs/library-map/build-preview.mjs docs/library-map/sync-extension-assets.mjs extension-app/*.mjs extension-app/portal-readonly.js
node docs/library-map/build-maps.mjs && node docs/library-map/build-preview.mjs && node docs/library-map/sync-extension-assets.mjs
```
