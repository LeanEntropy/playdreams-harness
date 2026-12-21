# Attribution — vendored Phaser skills

- **Source:** https://github.com/phaserjs/phaser `skills/` directory.
- **Commit:** `539e718ef0c19ddb0777645f2a470eccc8715691` (2026-06-29).
- **License:** MIT (Phaser Studio Inc.).
- **Vendored:** 2026-07-03.

This directory is a **pinned snapshot**, copied verbatim — not a live route, not a submodule, not
auto-synced. Do not hand-edit its contents; if the upstream skills improve or Phaser ships a new
major version, re-vendor deliberately (re-copy at a new commit, update the commit/date above, note
the refresh in `VERSION.md`).

Refresh procedure:
1. Pick the new upstream commit.
2. Replace this directory's contents with a fresh copy of `skills/` at that commit.
3. Update the commit hash + vendored date here and in `../../VERSION.md`.
4. Re-check file sizes/binaries (this directory must stay text-only, no large assets).
5. Re-run `node .playdreams/scripts/projection-build.mjs --check` (this directory itself isn't
   projected — only `engines/web/skills/*` is — but confirm nothing else regressed).
