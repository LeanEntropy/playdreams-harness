# Attribution — vendored `world-taste` skill

- **Source:** https://github.com/StarKnightt/world-taste `skills/world-taste/` directory.
- **Commit:** `397c8eccdb0a0eb5302373880935e7083ad13c3b` (2026-11-30).
- **Version:** skill `1.2.0` (`metadata.version` in `SKILL.md`).
- **License:** MIT (`LICENSE`, the repo's top-level licence, also copied beside the three.js half);
  the kit in `assets/lib/` carries its own MIT `LICENSE`.
- **Vendored:** 2026-12-01. **Split by engine:** 2026-12-01 (files moved, never edited).

## What lives where

The snapshot is split so the engine-neutral half reaches every engine and the three.js half ships
only to web projects (`.playdreams/engines/<engine>/` is engine-scoped at install).

| Folder | Files | Reached through |
|---|---|---|
| `.playdreams/agent-extensions/world-taste/` (this folder, every engine) | `SKILL.md`, `LICENSE`, `references/art-directions.md`, `references/observations-example.md`, `references/motion.md`, `references/gallery.md`, `assets/gallery/refs/CREDITS.md` | `.playdreams/skills/world-taste/SKILL.md` (Jen, every 3D engine) |
| `.playdreams/engines/web/agent-extensions/world-taste/` (web only) | `references/systems.md`, `references/check.md`, `references/ship.md`, `scripts/` (`refs.mjs`, `world-check.mjs`, `world-check-report.mjs`, `capture.mjs`, `new-world.mjs`, `world-taste-hook.js`), `assets/lib/`, `templates/valley/`, a copy of `LICENSE` | `.playdreams/engines/web/skills/world-taste-threejs/SKILL.md` (Jen, three.js) |

Upstream `SKILL.md` names files by its own relative paths (`references/systems.md`,
`scripts/refs.mjs`, `assets/lib/`): resolve those against the web folder.

- **Excluded:** every `assets/gallery/**/*.jpg` (about 4 MB of example frames and reference photos;
  the tree stays text-only — `references/gallery.md` and the credits file still name them), the
  repo's top-level `README.md` (installer text), `examples/` (a second copy of the meadow-lake demo)
  and `tests/` (upstream's own test of `world-check-report.mjs`).

Both folders are a **pinned snapshot**, copied verbatim — not a live route, not a submodule, not
auto-synced. Do not hand-edit their contents. The harness reaches them only through the two wrapper
skills above, which state where harness rules override upstream. This folder's `SKILL.md` sits
outside every scanned skill root, so it is never projected into `.claude/skills/` and never linted
as a harness skill.

## Safety scan

Every text file was read and grepped for: prompt-injection phrasing; calls to paid or remote
services; fetching or executing remote code; network installs; credential, secret or env reads;
edits to agent settings, hooks or permissions; disabled safety checks; destructive file operations;
shell or subprocess calls.

**Findings:**
- No `child_process`, shell, `eval`, env or credential reads, and no settings or hook edits anywhere.
- `scripts/refs.mjs` is the only network code: `fetch` to the Wikimedia Commons API and image URLs,
  free licences only, image MIME types and magic bytes checked, returned text stripped and written to
  `CREDITS.md` as data. It **deletes every JPEG/PNG/WebP in `refs/<shot>/`** for each shot it
  re-fetches (by design, so near misses never linger). The wrappers say so.
- `scripts/world-check.mjs` / `capture.mjs` drive a local Playwright browser and write under
  `--out` (default `.world-check/run-*/`, `stills/`). `new-world.mjs` copies files into a target
  folder and refuses to overwrite.
- `SKILL.md` names `pnpm add -D playwright` and `pnpm exec playwright install`; the three.js wrapper
  maps them to the project's package manager and forbids `npx`. Its "run sub-agents one at a time",
  "two fix rounds" and "switch model" lines are overridden by the wrappers.

No edit was needed.

## Refresh procedure

1. Pick the new upstream commit (the harness source repo's upstream check reports it).
2. Replace both folders' contents with a fresh copy of `skills/world-taste/` at that commit plus
   the top-level `LICENSE`, split as in the table above (a new file goes to the web folder if it is
   three.js-specific, else here), still excluding `assets/gallery/**/*.jpg`, `README.md`,
   `examples/` and `tests/`. Keep this file and the web folder's pointer `ATTRIBUTION.md`.
3. Re-run the safety scan above on the changed files; record any finding here.
4. Update the commit, date and version above, and bump the pin in the source repo's upstream
   registry (entry `world-taste`).
5. Re-check both wrapper skills and the engine mapping docs (`_world-taste-godot.md`,
   `_world-taste-unity.md`) still match the upstream file names, section numbers and direction
   fields.
6. Run `node .playdreams/scripts/projection-build.mjs --check`, then regenerate
   `.playdreams/stock-hashes.json` (`node .playdreams/scripts/gen-stock-hashes.mjs`) after committing.
