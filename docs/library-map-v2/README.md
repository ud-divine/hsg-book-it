# A09 library map v2 (Claude, 9 December 2026)

A from-scratch redesign of the A09 map, built beside v1 for comparison. v1 (`docs/library-map/`) and the extension are unchanged. v2 replaces v1 only after Tiago approves it.

## Build and view

```bash
node docs/library-map-v2/build.mjs
```

Open `docs/library-map-v2/preview.html` through any local static server (for example `python3 -m http.server` from the repository root). The preview makes no network requests. `node --test` includes `test/a09-map-v2.test.mjs`.

## Files

| File | Role | Edit directly? |
| :--- | :--- | :--- |
| `lib.mjs` | Shared contract: colours, floor alignment, square-U stair model, doors, columns, seat status CSS, demo data | Yes |
| `rooms.mjs` | Room walls (split at doors), lift, emergency stair and room doors per floor; `node rooms.mjs` runs a self-check | Yes |
| `build-stack.mjs` | 3D view (true axonometric projection, painter's order) as three layers → `stack-eg.svg`, `stack-og.svg`, `stack-roof.svg`, plus combined `stack.svg` | Yes |
| `build-flat.mjs` | Flat EG / OG plans → `eg.svg`, `og.svg` | Yes |
| `build-preview.mjs` | Interactive page → `preview.html` | Yes |
| `build.mjs` | Builds every output | Yes |
| `stack*.svg`, `eg.svg`, `og.svg`, `preview.html` | Generated | No |

All builders read `docs/library-map/a09-geometry.json` through `lib.mjs` and never write to `docs/library-map/`.

## Design decisions (Tiago, 9 December 2026)

- Architect's white model. Colour only for seat status, in priority order: my booking (blue `#0A6CFF`) > favourite and available (deep green `#146C33`) > available (green `#2DC26B`) > favourite (golden yellow `#F5B800`) > bookable (Apple systemGray `#8E8E93`, 3.26:1 on the white slab so desks read as objects; owner, 9 Dec 2026); not bookable is hatched light grey. All status pairs, bookable grey included, stay at least ΔE 25 apart in normal, protan, deutan and tritan vision. No badges. UI chrome stays neutral.
- Stairs are square U shapes with sharp corners: two flights, a landing across the closed end, entry and exit at the open end. The 3D view always connects them between floors. Flat plans use architect's stair symbols: EG shows a break line at head height with the part above dashed and see-through (the spots under the stairs show beneath it), OG shows the stair opening with the arriving flight.
- All doors are sliding doors: two panels parting from the centre on a track.
- Real details: round concrete columns, glass gallery railing, central statue, glass pyramid on the roof above the atrium, the OG east room block (office, lift, emergency stair).
- Preview switches: Glass roof, Demo statuses (fake data). Hover EG in 3D to lift the upper floor. Opening a floor tilts its plan up out of the 3D view; switching EG and OG slides vertically.

## Speed

Each 3D floor and the roof is its own SVG layer, and the preview animates only `transform` and `opacity` of those layers, so the GPU moves them without repainting. No SVG filters. Static shapes are merged into few paths; seats stay separate elements for interaction. Measured headless at 4x CPU slowdown (9 December 2026): elements 12,604 → 6,714, peek paint time 123 → 6 ms, 3D-to-plan click handler 56 → 2 ms with no dropped frames, `preview.html` 993 → 724 KB.

## Known approximations

- The two source drawings use different scales. The 3D stack maps OG onto EG with one uniform scale and shift (`REG`, about 1.064), fitted on the four stair centres (residuals 4 to 10 units).
- Column positions (4 atrium corners) and the exit and room door positions are schematic, read from small door markers in the source.
- Nine non-bookable source spots sit inside or next to stair footprints. The six EG ones are under the stairs (owner) and are drawn beneath them; the three OG ones (276, 277, 394) sit in the OG stairwell opening and are hidden in 3D.
- Demo statuses are deterministic fake data. Nothing here reads live availability.
