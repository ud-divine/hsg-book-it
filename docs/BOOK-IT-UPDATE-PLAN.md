# Book it update: next-session handoff

**Status (8 December 2026):** Phases 1–3 are a review candidate on `codex/book-it-reliability` at `6738fff`. The last independent run passed 59 simulated tests; live HSG and Windows were not verified. The next step is documented below. This handoff does not start implementation or authorize live booking.

## Next step: Make the Chrome extension the app

**Goal:** Use the same extension package on macOS and Windows. Click the Book it toolbar icon to open or focus a full-size app tab. The everyday flow needs no Node server, launcher, localhost address, pairing code, or separate popup. HSG sign-in and MFA stay manual in the same Chrome profile.

**First slice:**
- Keep full pages for **Dashboard**, **Schedule**, **Bookings**, and **Settings**. Start with saved study windows, seat preferences, read-only availability, and a route to review in the official Book it tab. Give one clear next action for each state: sign in, open the correct Book it page, or check availability.
- Use short, local CSS animations for navigation and state changes. Respect the system’s reduced-motion setting. Show important status as text, even without animation. The EG and OG map references under `library-map/` are partial; do not show them as live availability or build map transitions in this slice.
- Preserve existing profiles and the confirmed-booking journal. Test any migration with copies first. Never import pairing keys, HSG credentials, or integration secrets into the new extension. Keep the current local app as a fallback until the owner accepts the new version.

**Acceptance gate:** Use the same package in separate clean Chrome profiles on macOS and Windows. From the toolbar icon, open the app and check a fixture for an exact saved date and time without a local server. Verify keyboard navigation, reduced motion, clear sign-in guidance, and data persistence after a Chrome restart. The preview must never select, prepare, or submit a reservation. Record any owner-approved read-only HSG check separately.

**Still to decide:** Are Chrome notifications and a calendar download sufficient for the first version? If automatic iPhone alerts or Apple Calendar sync must stay, design those as optional integrations rather than making a companion process mandatory. No store publication, unattended scheduling, or automatic booking is part of this first slice.

*Historical plan below: original planning baseline was `d406ac1`. The owner remains the final approver.*

## 1. First deliverable: recover from sign-in without re-pairing

Keep the local Node assistant and Chrome extension. Pairing authenticates the extension to the local service; it does not prove the user is signed in to HSG. Do not reset credentials, extend the timeout, suppress disconnect warnings, automate MFA, or add a cloud service to hide this distinction.

**Evidence to reproduce.** During the earlier check, nothing listened on local port 47229 on the inspected Mac. The repo documents a Windows launcher. Neither fact establishes what happened on the device that disconnected. Separately, mock tests showed that the worker skips polling during sign-in, the queue loses contact after 150 seconds, and an idle success can leave a stale error visible. Dashboard sign-in opens a different tab from the one tracked by the extension. These are reproducible software behaviors, not proof of the original incident.

**Execution order after approval:**

1. Confirm target OS, Chrome profile, launch method and whether the symptom is in the dashboard, popup or Book it. Do not request cookies, tokens, passwords or screenshots containing account details. Recheck baseline and working tree. Use temporary state and fake Chrome tabs, clock and portal responses. Never start a diagnostic against a saved profile with automatic booking enabled.
2. Turn the previous ad hoc checks into failing regression tests. Exercise the actual worker and queue rather than just testing a new status-label helper. Use Node's built-in test runner; no new dependency unless justified.
3. Fix the connection path: keep sending a check-in during login **without claiming or running booking jobs**; prevent scheduled work from expiring merely because login is pending. Reuse the extension-owned tab for both sign-in entry points. When login finishes, verify the search form is usable before reporting ready and resuming eligible work. A URL or a successful local poll alone is not proof of HSG login.
4. Display the state where it is observable. The extension can report that the local app is unreachable; a dashboard served by that app cannot be relied on when it is down. Distinguish no recent contact from a rejected pairing, and login required from login not yet checked. Offer one login reminder per interruption, not one per poll. Clear resolved transport errors but preserve any unresolved booking or submission warning.
5. Verify restart, sleep/wake and slow MFA. Keep the existing protection against duplicate submissions. Do not fix unrelated launchers or add background services until the target deployment is known.

**Owned surfaces:** worker: `extension/worker.js`, popup and local pairing script as needed; local service: `live-queue.mjs`, `app.mjs`; dashboard: `ui/app.js`, `ui/index.html`; regression fixtures: new `test/`; operator guidance: `README.md` and `LIRE-MOI.md`. Inspect manifest permissions before changing any; no broader access expected.

**Acceptance gate:** With fake MFA open for 3 minutes or more, pairing stays valid, no job is claimed or expires due to MFA, and at most one reminder appears. Both sign-in actions focus the same owned tab. Once the form is usable, work resumes without re-pairing. With the service stopped, the popup identifies the local problem; after restart its stale error clears. Restart after an uncertain submit never triggers a second submit. Independent verifier runs `node --test`, syntax checks on changed JS, and both stop/restart and two-tab scenarios. Report simulated results separately from any owner-assisted, read-only Chrome check.

## 2. Match the user's requested time and seats

Preserve weekly schedules and date overrides (an override replaces that date's weekly plan). Add a date-specific “find for this window” action that cannot silently search another date. Keep seat exclusions, minimum duration and explicit permission for alternate seats.

**Owner decision before implementation:** For 09:00–13:00, is four hours on an alternate seat better than three on a favorite? Proposed default: full window on preferred seat, full window on allowed alternate, then longest acceptable single-seat booking (seat rank breaks ties). Consider a split only if enabled and the single-seat result is insufficient. Confirm whether any acceptable single-seat result wins, or whether Tiago wants a longer split instead. Do not hard-code an unapproved tradeoff.

**Implementation:** Update `live-planner.mjs` and `live-queue.mjs` first. Subtract confirmed intervals rather than discarding an entire requested window after a partial booking. Rank valid quarter-hour candidates; bound portal queries and stop once the best feasible match is known. Keep split proposals contiguous unless the user explicitly accepts gaps. Validate account-wide known bookings, all parts, exclusions, three-slot and eight-hour limits before submitting. The local journal is incomplete if a booking was made directly in HSG. The portal remains authoritative. Start split bookings in review mode: a multi-seat booking is not atomic. If the first part succeeds and the second fails, show the confirmed part and the remaining gap. Do not cancel or rebook silently.

**Acceptance gate:** Weekly request plus one-off replacement; empty override skips date; direct search cannot switch date; a three-hour result is found inside a four-hour request; a confirmed 09:00–11:00 leaves 11:00–13:00 eligible; alternate-seat permission and exclusions still apply; split failure and account limits do not cause overlapping or duplicate bookings. Use deterministic seat/time fixtures before any portal trial.

## 3. Release-time scheduling and advance availability

Keep plans beyond the booking horizon, but distinguish planned from available. HSG's [published rules](https://www.unisg.ch/en/university/library/visiting-and-studying/study-spaces/book-it/) specify six days ahead, at most eight hours and three time slots daily. They do not establish the exact release hour or permission for automation. Verify both before promising unattended booking. The current midnight setting is an assumption. Observe release read-only with permission, or ask the library.

First add a read-only availability list with date, interval, eligible seats, time last checked and source. No preparation or submission while browsing. Label dates outside known visibility “not released” only when established; otherwise use “not checked” or “unknown.” Then test scheduling in Europe/Zurich against a verified release time, including DST, sleep, late login and missed checks. On wake, retry eligible work without replaying old submissions. Surface the last attempt, next check and reason for any pause. Do not promise exact-second execution while relying on a local computer and browser.

**Acceptance gate:** A request saved weeks ahead becomes eligible on its correct release date; no request is submitted before release, while signed out, or without explicit auto-book authorization. A missed release is visible and recovers once. Previewing slots never submits or prepares a booking. Audit simulated submission/receipt and any owner-approved real test separately.

## 4. Map and design, after availability is reliable

Build the map only after obtaining an accurate layout and a verified mapping between desks and Book it seat IDs. Select and rank the same seats as the list; keep the list usable with the keyboard. Missing geometry or stale inventory must not look like available seats. Do not build a second booking engine. Gate: map and list round-trip the same selections, exclusions, and availability timestamps.

## Orchestration and stop conditions

- Main agent owns scope, branch, shared contracts and final review. Follow repository size guards and protected-file rules. Check for new owner instructions. Ask Tiago to approve Phase 1 before coding; do not start all four phases together.
- For Phase 1 use two focused workers after agreeing the status contract: one owns extension files and worker tests; the other owns queue/server/dashboard files and queue tests. One independent verifier runs both sets and the cross-component scenarios. For later phases, delegate by subsystem only after the previous gate is accepted.
- Suggested model: GPT-6.2-sol for each focused worker and verifier, suitable for bounded JS and deterministic tests. Escalate only if evidence conflicts or uncertain-submission safety cannot be established. No additional planning agent needed unless the approach must change.
- Handoff at every gate: focused diff, exact commands and results, user-visible behavior, remaining uncertainty and one requested decision. Stop on uncertain submission, unverified authorization or need for real account access. No passwords, MFA codes, pairing keys or personal booking records in logs or judge inputs.
- Out of scope until separately approved: live reservations, cancellations, OS startup installation, always-on hosting, and redesign before the reliability gates pass.
