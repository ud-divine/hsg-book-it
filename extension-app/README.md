# HSG Book it Assistant

Unpacked Chrome extension (Slice 1, A09 map, Checkpoint A read-only availability, Checkpoint B dry-run planning). It keeps study windows, seat preferences and a local booking journal in one Chrome profile, and reads which desks the official Book it site lists as free. It never selects a seat, prepares a reservation, submits, cancels, or handles passwords or MFA. Reservations stay manual in Book it.

## Install and open

1. Use a Chrome profile without the old `extension/` (a separate profile keeps old and new apart). Open `chrome://extensions` there. The extension uses that profile's HSG sign-in, so you sign in to HSG once in it.
2. Enable **Developer mode**. Select **Load unpacked**, then choose this `extension-app/` folder.
3. Pin **HSG Book it Assistant**. Click it to open the workspace tab; click again to return to it.

No Node server, launcher or pairing code is needed. Permissions: `storage` and `https://businessplatform.unisg.ch/*` (content script `portal-readonly.js` on `/csp*`).

## Install from a release (to share with friends)

This is an unofficial student tool, not made or supported by HSG.

1. Download `book-it-extension-v<version>.zip` from the [latest release](https://github.com/ud-divine/hsg-book-it/releases/latest).
2. Unzip it to a folder you keep, for example `Documents/book-it-extension`. Chrome runs the extension from that folder: deleting or moving it removes the extension or starts it empty.
3. Open `chrome://extensions`, turn on **Developer mode** (top right), select **Load unpacked** and choose the unzipped `book-it-extension` folder.
4. Pin **HSG Book it Assistant** and click it. Select **Open Book it** and sign in with your own HSG account.

**Update:** download the new zip, unzip it over the same folder (replace the files), then click the reload arrow on the extension card in `chrome://extensions`. Your favourites, study windows and journal stay, because they live in your Chrome profile and not in the folder.

## How it works

- **Seats** is the floor plan. The bar above it shows the next six days (the Book it horizon) and the selected day's study windows in time order.
- **Change a time on Seats:** click the chosen window again (or the pencil) to change its time, repeat or delete it, with the same editor as Schedule. **+** adds a window on the selected day (up to three). Enter saves, Escape closes.
- **Connecting to Book it:** opening the workspace opens Book it in a background tab if none is open. If your HSG sign-in is still valid it connects by itself. If not, **Sign in to Book it** brings that tab forward; sign in there, and the workspace comes back to the front once the search page is ready.
- **Automatic availability check:** when Book it is ready, the Seats page is open and a study window is selected, the extension reads the free desks for that exact window once. Changing the day, window or seat preferences starts one new check. It does not retry a failed check by itself (use the refresh button; signing in again also clears failures), never checks while the Book it tab is in front (it checks once you come back), and never polls in the background. A check older than 10 minutes is repeated once when you come back to the tab.
- **Suggested desk (dry run):** for the selected window it proposes the best desk: smallest time shift first (exact, then 15, then 30 minutes earlier or later, same length), then favourites in your order, then allowed alternates. **Exact time only** turns shifts off. **Use for this window** on a selected desk proposes that desk instead of your favourites; **Allow nearby desks** then also accepts desks at the same table, then at the next tables (a closer time still wins). Nothing is booked; use **Open Book it** to book it yourself.
- **Desk day:** selecting a desk shows its day from 08:00 to 22:00. The first desk you select on a day starts an hourly read-only scan of that day (about 14 searches, one at a time, cached 15 minutes, at most 40 searches per 10 minutes, so about two days per 10 minutes). Closing the desk stops the scan; a scan stopped for sign-in continues once Book it is ready. Book it lists free desks only, so **Not listed** can mean booked by someone else, blocked or closed.
- **Schedule** is one week calendar. Drag on a day to add a study window (15-minute steps); click an empty slot to open the editor with one hour proposed. Past days are read-only. Each window is either **Only on <date>** or **Every <weekday>**. Changing one date of a weekly window makes that date custom, with **Reset** to go back to the weekly hours.
- **Favourite spots** on the map: click desks to add or remove favourites. **Settings** keeps their order.
- **Colours:** green marks study windows and the app's controls (dark green = this date only, light sage = every week). On the map and the desk day, colour shows desk status only.
- **Bookings** is your local journal, not an HSG account history.

## Move data from the local assistant

1. Keep the legacy assistant and its original `data/assistant.json` unchanged.
2. Make a copy of that file. In **Settings → Import from the old assistant**, choose the copy.
3. Check the counts, then select **Import data**.

Import works once into a fresh workspace. Invalid records, duplicates and conflicts stop the whole import. Demo bookings, HSG receipts, pairing and automation state, and credentials are not imported. Chrome does not sync this data; removing the extension clears it.

## Files

| File | Role |
|---|---|
| `index.html`, `styles.css` | Markup and design tokens (green accent and study-window greens; desk status colours) |
| `map.css`, `map.mjs`, `assets/a09-map-*` | A09 map v2: 3D model and flat plans. Built by `node docs/library-map-v2/sync-extension-assets.mjs`; never hand-edit `assets/`. |
| `views.mjs` | Page controller: routing, Seats, Schedule, Bookings, Settings |
| `week-calendar.mjs`, `calendar.css` | Schedule week grid; window editor form (`createWindowForm`, also used on Seats) |
| `day-timeline.mjs`, `timeline.css` | Desk day column |
| `schedule.mjs` | Study-window model: weekly + date-only windows |
| `matcher.mjs` | Dry-run matcher and day-scan helpers |
| `availability.mjs`, `seat-utils.mjs` | Snapshot validation, seat rules, nearby-desk geometry |
| `worker.mjs` | Chrome APIs, portal tab, serialized read-only searches, cache, rate limit |
| `portal-readonly.js` | Content script: form readiness and read-only search results |
| `state.mjs` | Local data validation and import |

## Check and preview

```bash
node --test
for f in extension-app/*.mjs extension-app/portal-readonly.js; do node --check "$f" || echo "FAIL $f"; done
node tools/extension-preview/server.mjs
```

The preview server opens the workspace at `http://localhost:4319/?portal=ready` with a stubbed `chrome` API and synthetic data. It never contacts HSG. Use `?portal=login` to see the sign-in state, `?empty=1` for a new profile.

## Rollback

Keep the legacy `extension/`, `ui/` and launchers. Disable this extension and use the legacy setup if needed. This extension never writes back to it.
