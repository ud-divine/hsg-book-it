# v1 extension map backup (9 Dec 2026)

Copies taken right before the map v2 port into extension-app/ (approved by Tiago, 9 Dec 2026).
Rollback: copy map.mjs and map.css back into extension-app/, then restore the map-key legend and the four --status-* aliases from index.html and styles.css here (other parts of those two files may have changed since).
The v1 assets (extension-app/assets/a09-ground-floor.svg, a09-upper-floor.svg, a09-catalog.json) were deleted later on 9 Dec 2026 (Tiago approved).
To get them back, run from the repo root: node -e "import('./docs/library-map/sync-extension-assets.mjs').then((m) => m.syncExtensionAssets())"
(The command `node docs/library-map/sync-extension-assets.mjs` now syncs map v2 instead; only the exported function still writes v1.)
