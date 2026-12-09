# A09 preview refinement

## Goal
Make the offline preview read like a precise architectural model. Keep the two plans separate in stacked view. Improve desk inspection without permanent desk labels.

## Work and checks
1. Floor geometry worker (GPT-6.2-sol, bounded SVG/Node work): owns `build-maps.mjs`. Reuse small renderers for stairs, desk profiles, shelf relief and lobby element families. The stairs must look complete without inter-floor bridges, arrows or symbols. Restore recognizable main lobby furnishings from the available geometry, keep both doorways clear, and do not reinstate the two removed wings. Preserve all exact seat IDs and catalog coordinates.
2. Preview worker (GPT-6.2-sol, bounded HTML/CSS/JS work): owns `build-preview.mjs`. Remove bridge rendering, simplify hierarchy and labels, and use one table inspection treatment for hover, keyboard focus and tap. Keep the full ID visible only during inspection, with a plain label and a stable details area. Preserve keyboard, floor routing, touch, zoom and reduced motion. Use local system type and one accent with quiet surfaces.
3. Main agent integrates, regenerates, captures screenshots, updates the handoff/test contract and records the correction. The independent verifier (GPT-6.2-sol, deterministic fixtures and browser QA) runs both generator syntax checks, a clean deterministic rebuild, `node --test`, current CSV/baseline hashes, and desktop/narrow browser checks for the map and focus states.

Deliver a regenerated standalone preview, screenshots, test evidence and integration notes. No extension changes, dependencies, HSG calls or live booking.
