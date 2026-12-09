# HSG A09 Library Map & 3D Preview Handoff

**Last updated:** 8 December 2026 (branch `codex/book-it-reliability`, tracked baseline `6738fff`).
**Audience:** Any agent (Codex, Claude, Gemini, Antigravity) editing or integrating the A09 floor maps or preview UI.

## 1. Source-of-Truth Pipeline

```text
a09-geometry.json
   └──▶ build-maps.mjs ──▶ A09-ground-floor.svg / .csv + A09-upper-floor.svg / .csv
                               └──▶ build-preview.mjs ──▶ map-preview.html
```

- **Never hand-edit** `A09-ground-floor.svg`, `A09-ground-floor.csv`, `A09-upper-floor.svg`, `A09-upper-floor.csv`, or `map-preview.html`.
- Edit [build-maps.mjs](build-maps.mjs) for SVG/CSV generation or [build-preview.mjs](build-preview.mjs) for preview HTML/CSS/JS, then regenerate from the repository root:

```bash
node docs/library-map/build-maps.mjs && node docs/library-map/build-preview.mjs
```

- Preserve [codex-baseline/](codex-baseline/) untouched as the read-only earlier Codex reference (`68` EG / `56` OG baseline IDs).

## 2. File Inventory

| File | Role | Edit directly? |
| :--- | :--- | :--- |
| [a09-geometry.json](a09-geometry.json) | Static HSG indoor geometry & anonymous desk catalog (no PII/reservations) | Source data only |
| [build-maps.mjs](build-maps.mjs) | Generates static bottom-entrance EG/OG SVGs and CSVs (pure Node ESM) | Yes |
| [build-preview.mjs](build-preview.mjs) | Generates interactive 3D stacked / 2D flat `map-preview.html` (pure Node ESM) | Yes |
| [Refinement plan](REFINEMENT-PLAN.md) | Scope and verification for the standalone visual refinement | Yes (docs) |
| [A09-ground-floor.md](A09-ground-floor.md) | EG spot summary & inventory (`A 09-00.EG`, 206 total / 174 bookable) | Yes (docs) |
| [A09-upper-floor.md](A09-upper-floor.md) | OG spot summary & inventory (`A 09-01.OG`, 298 total / 292 bookable) | Yes (docs) |
| [A09-ground-floor.svg](A09-ground-floor.svg) / [CSV](A09-ground-floor.csv) | Generated EG floor schematic and normalized coordinate table | No (generated) |
| [A09-upper-floor.svg](A09-upper-floor.svg) / [CSV](A09-upper-floor.csv) | Generated OG floor schematic and normalized coordinate table | No (generated) |
| [map-preview.html](map-preview.html) | Standalone interactive 3D stack + flat desk inspector  | No (generated) |
| [codex-baseline/](codex-baseline/) | Original Codex baseline (`68` EG / `56` OG snapshot) | No (read-only archive) |

## 3. Floor plans

- Both schematic floors use a shared 1040 × 800 frame, with the entrance side at the bottom. EG has 206 desks (174 bookable, including 30 individual boxes). OG has 298 desks (292 bookable). The CSV files retain every exact ID, point and original classification.
- The ground-floor lobby includes two lounge groups, worktops, low fixtures and a segmented counter. The two side wings marked for removal are not rendered. The exterior entrance and lobby passage remain clear, with gaps and jambs rather than arrows. Doorway and fixture locations are approximate.
- The palette uses warm neutral floors and walls, green bookable desks and muted grey non-bookable furniture. Both floors share the same staircase renderer: use treads, a landing and edge detail, not arrows. On EG the lower-left staircase opens to the right and the lower-right opens to the left, so both face into the room.
- The upper atrium remains transparent. No seat range labels appear on either plan.

## 4. Standalone interactive preview

- The default stack shows solid floor edges, an open upper atrium and modest relief on the book aisles and desks. Decorative profiles do not change hit targets. Stairs stay on their own floor: there are no inter-floor bridges. The model is schematic, not a surveyed layout or wayfinding diagram.
- Click either slab or choose **Ground (EG)** or **Upper (OG)**. The outer slab shapes are click targets; the transparent atrium can pass a click to EG in stacked mode. In flat OG mode the atrium retains that view. Click outside the plan or press **Escape** to return to the stack.
- Hover over, focus or tap a desk to distinguish its outline and see its full ID and furniture type. IDs are hidden otherwise. With the keyboard, Tab into the active floor and move between desk targets with the arrow keys. Zoom controls keep the map scrollable; reduced-motion settings disable transitions.
- This preview is independent of `extension-app/`. It does not read local extension data, connect to HSG, report availability or reserve desks.

## 5. Cross-Platform & Extension Integration Guardrails

- Pure Node.js ESM with zero external npm dependencies (must run identically on macOS and Windows).
- Zero PII, credentials, pairing keys, or live reservations in geometry, generated assets, or tests.
- Match desks strictly by full normalized seat ID preserving leading zeros (for example `006-EG-A09`), never by numeric prefix alone.
- Keep the static-layout / non-live-occupancy notice visible whenever displaying map geometry.

## 6. Verification & Known Gaps

Run before and after map/preview changes:

```bash
node --check docs/library-map/build-maps.mjs && node --check docs/library-map/build-preview.mjs
node docs/library-map/build-maps.mjs && node docs/library-map/build-preview.mjs
node --test
```

- `test/a09-map-preview.test.mjs` regenerates both floor plans, both CSVs and the preview in a temporary directory, then checks deterministic output, the exact inventory and the visual contract.
- On macOS, Chrome verified both flat views, the stacked slab and atrium click targets, the trimmed ground-floor corners, hover and keyboard inspection, Escape, reduced motion, 220% map zoom and a 400 px viewport. No HTTP requests occurred.
- This check does not establish physical wayfinding accuracy or live coverage. Windows and assistive-technology testing are pending for extension integration.
