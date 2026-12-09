# Claude Code in HSG Book it

@AGENTS.md

## Claude-only rules

- **Shared working tree:** Codex and Antigravity work in this same folder and branch. Do not switch branches, stash, reset or clean. Do not commit or delete their untracked files (`AGENTS.md`, `docs/`, `extension-app/`, `tasks/`, new `test/` files) without Tiago's approval.
- **`AGENTS.md` is the shared contract:** do not edit it unless Tiago asks. Keep Claude-only notes in this file.
- **Lessons:** record owner corrections in `tasks/lessons.md`, which all agents read.
- **Syntax check:** `node --check` checks only its first file. Check each file on its own:

```bash
for f in docs/library-map/*.mjs extension-app/*.mjs; do node --check "$f" || echo "FAIL $f"; done
```
