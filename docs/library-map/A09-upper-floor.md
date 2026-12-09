# HSG A09 library: upper-floor desk reference

This is the second of two floors in the Book it map. The floor selector reads `A 09-01.OG`; spot IDs on this floor end in `-OG-A09`. The other floor is [EG, the ground floor](A09-ground-floor.md). See also the interactive [3D stacked floor-picker preview](map-preview.html).

Source: Official static geometry and anonymous desk catalog from the [HSG Book it Map view](https://businessplatform.unisg.ch/csp?id=wsd_search) (`sdk/init` indoor map layer), observed on 8 December 2026. Codex's earlier baseline is preserved in [codex-baseline](codex-baseline/).

- [Map architecture, interaction rules, and agent handoff](README.md)
- [Spot IDs and positions](A09-upper-floor.csv)
- [Schematic of the floor layout and desks](A09-upper-floor.svg)
- [Projected offline geometry (bottom-entrance alignment)](a09-geometry.json)
- [Flat map generator (Claude Opus)](build-maps.mjs)
- [3D stacked floor-picker generator](build-preview.mjs)

## Inventory summary (298 total spots: `210-OG-A09` to `507-OG-A09`)

- **292 bookable spots (`bookable=true`, `shape=table`):**
  - `215` Grey wooden table
  - `40` Wooden shelving table
  - `36` Long wooden table
  - `1` Highback sofa
- **6 non-bookable reference spots (`bookable=false`, `shape=nonbookable`):** `210-OG-A09`, `276-OG-A09`, `277-OG-A09`, `392-OG-A09`, `393-OG-A09`, `394-OG-A09`.
- **Visual design:** Rotated `+60.9°` clockwise into the shared `1040x800` landscape viewBox aligned 1:1 above EG. Solid-filled tables with crisp gaps (no chairs), genuinely transparent central balcony (`evenodd` cutout) overlooking EG below, clean slate book aisles, and clean directional staircases (exit left flight arriving from EG). Zero reservations or user data stored.

Re-run `node docs/library-map/build-maps.mjs && node docs/library-map/build-preview.mjs` on macOS or Windows to regenerate all CSV, SVG, and interactive preview files deterministically.
