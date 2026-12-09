# HSG A09 library: ground-floor desk reference

Tiago confirmed that the library map has **two floors**. This reference covers **EG**, the ground floor (Book it selector: `A 09-00.EG`). See also [OG, the upper floor](A09-upper-floor.md) and the interactive [3D stacked floor-picker preview](map-preview.html).

Source: Official static geometry and anonymous desk catalog from the [HSG Book it Map view](https://businessplatform.unisg.ch/csp?id=wsd_search) (`sdk/init` indoor map layer), observed on 8 December 2026. Codex's earlier baseline is preserved in [codex-baseline](codex-baseline/).

- [Map architecture, interaction rules, and agent handoff](README.md)
- [Spot IDs and positions](A09-ground-floor.csv)
- [Schematic of the floor layout and desks](A09-ground-floor.svg)
- [Projected offline geometry (bottom-entrance alignment)](a09-geometry.json)
- [Flat map generator (Claude Opus)](build-maps.mjs)
- [3D stacked floor-picker generator](build-preview.mjs)

## Inventory summary (206 total spots: `001-EG-A09` to `206-EG-A09`)

- **174 bookable spots (`bookable=true`):**
  - `121` Grey wooden table (`shape=table`)
  - `18` Long wooden table (`shape=table`)
  - `5` Highback sofa (`shape=table`)
  - `30` Moss green honeycomb individual enclosed boxes (`shape=box`, center pods)
- **32 non-bookable reference spots (`bookable=false`, `shape=nonbookable`):** `001` to `006`, `040` to `057` (west side & SW stairs), `108`, `109`, `111` to `114`, `205`, `206`.
- **Visual design:** Rotated `+60.9°` clockwise into a shared `1040x800` landscape viewBox so the East **Entrance** sits at the bottom and both floors align 1:1 vertically. Solid-filled tables with crisp gaps (no chairs), distinct solid teal individual center boxes, clean slate book aisles, and clean directional staircases (enter right flight going up). Zero reservations or user data stored.

Re-run `node docs/library-map/build-maps.mjs && node docs/library-map/build-preview.mjs` on macOS or Windows to regenerate all CSV, SVG, and interactive preview files deterministically.
