---
description: Update the PlayDreams harness in THIS project — checks for a newer version, fetches it, installs safely (preserves your customized files), and auto-resolves the sidecars it can. Restart Claude Code after.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/pd-key.mjs" *), Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/mcp-probe.mjs" *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name update-playdreams-harness`

Update the harness installed in this game project.

**Default flow.** Preview first, then update-and-resolve:

1. `node .playdreams/scripts/update-harness.mjs --dry-run` — reports what would change, writes nothing.
2. `node .playdreams/scripts/update-harness.mjs --resolve` — updates, then 3-way-merges the `.harness-new` sidecars and lands only the EXACT verdicts.

For supported arguments below, use `node .playdreams/scripts/update-harness.mjs $ARGUMENTS`.

**Signed updates.** The updater prints its source. It uses an explicit `--source`, then the source recorded in `.playdreams/harness-version.json`, then the repository stamped at install in `.playdreams/update-source.json`. Remote updates select the newest stable `vX.Y.Z` tag and announce any fallback to `main`. A run with the owner's signature override never changes the default source.

Release signing is off until the publisher pins a key in `.playdreams/update-keys.json` (empty `keys` = off): preview and apply then install from the source, check file hashes when the source carries a release manifest, and reject downgrades. Once a key is pinned they also verify the publisher signature and match the distribution, all before running fetched code. On refusal, stop, report the reason and point to `docs/updating-and-removing.md` § Signed updates. Never request or pass a signature override, even when forwarding arguments. Only the user can run it directly.

`--resolve` does the update as well — do NOT run a plain update first and then `--resolve`, that updates twice.

**Flags:** `--dry-run` (preview, writes nothing) · `--resolve` (update, then auto-resolve the sidecars) · `--adopt <path>` (adopt ONE file's sidecar, repeatable; does not update) · `--adopt-formatting-only` (adopt every sidecar whose only diff is whitespace; does not update) · `--force` (update on a dirty tree / when already on this commit) · `--source=<path-or-url>` (a local clone or an HTTPS repository on github.com. Private repositories require GitHub read access) · `--adopt-all` (**last resort, destructive** — overwrites ALL your customizations with the incoming versions; prefer `--resolve`, which keeps what must be kept).

What the update does: blocks on a dirty git tree (so the update lands as one reviewable diff) unless `--force`; fetches the harness into a shared cache; runs the safe installer (framework refreshed, your customized files preserved, stale-stock seeds auto-refreshed, dropped families removed); and for a customized REFRESHABLE seed writes the new version alongside as `<file>.harness-new`. **Project-owned files are seeded once and then NEVER refreshed or offered** — `CLAUDE.md` and `AGENTS.md` (your operating manual + agent index) and the state seeds `.mcp.json` / `.playdreams/config.json` stay yours untouched.

**Hook wiring in `.claude/settings.json` is MERGED, not offered.** The file is seeded once, but every
update merges the harness-owned hook entries into your copy: an entry is harness-owned iff its
`command` runs a file under `.playdreams/hooks/`. Per stock event + matcher it adds a missing entry
(after yours, in the group with the same matcher), updates one whose command / `if` / timeout
changed, and removes one whose hook file no longer ships. It never rewrites `env`, `permissions`,
`model`, `statusLine`, your own hooks, or your key/entry order, and it is idempotent (`already in
sync`). The update prints one line per added/updated/removed entry (`--dry-run` shows them without
writing) and records them under `settingsHooks` in `update-report.json`. A file the parser cannot
round-trip (JSONC comments, trailing commas) is NEVER written: it is reported as a MANUAL item listing
the exact entries to add by hand.

What `--resolve` does: for each sidecar it establishes a merge BASE (the version you started from — from the recorded upstream commit, else your own git history) and decides exactly: base==theirs → keep yours · base==yours → adopt · a clean `git merge-file` → merged · conflicting hunks, or no base → **left for you**. It never guesses: no base means manual. A file that already holds upstream's change is reported `already merged` (no sidecar, nothing to do). Dotenv examples (`.env.example` and friends) gain upstream's pure key additions automatically; every other dotenv file stays manual. Some files are never auto-resolved by design — `.playdreams/scripts/model-router.mjs` (it sets model routing including the reviewer floor) and `.mcp.json` (use `node .playdreams/scripts/mcp-resolve.mjs`).

Hand resolution is "merge, then delete the sidecar": the next `--resolve` or `--apply-safe` records it automatically (the merge base moves to upstream's version). For a file you resolved by hand before v1.193.3, run `node .playdreams/scripts/resolve-sidecars.mjs --mark-resolved <path>` once to repair its base (it refuses a file that still has conflict markers).

Persona edits go in `.playdreams/var/<id>/persona.md` (the project overlay), never in the stock persona file; a customized legacy persona is moved there on update and the role layer is taken.

The summary names every auto-resolved file. To re-inspect the plan later without updating again: `node .playdreams/scripts/resolve-sidecars.mjs` (prints the plan, writes nothing; `--apply-safe` lands the exact verdicts).

MCP after an update: an `[update] your MCP server(s) … moved … to .playdreams/mcp-user.json` line means a server the user added to the harness-owned `mcp-base.json` (or an engine `mcp.json`) was a pure addition, so it now lives in their own `.playdreams/mcp-user.json` (composed last by `mcp-build`) and upstream's file was taken — report it; nothing to do. The post-update step `mcp-resolve.mjs --auto` adopts `.mcp.json.harness-new` by itself when the resolve keeps nothing of the user's (`N from the update + 0 preserved`); only when it prints `kept for review` does the user run `node .playdreams/scripts/mcp-resolve.mjs` (then `--apply`). New user servers belong in `.playdreams/mcp-user.json`, never in `mcp-base.json`.

Report the tool's summary verbatim, then report the **residue** — the files `--resolve` left for judgment — and say plainly that everything else was resolved. Do not present the residue as "review all your sidecars"; most of them are already gone.

If the update printed any **`[update] skill overlap`** lines, report each one verbatim: a harness skill this update brought in overlaps one of the project's own `local-` skills. **Never edit or delete the local skill yourself.** The owner decides: keep it, retire it by deleting its `.playdreams/project-skills/<local-name>/` dir, or clear the flag with `node .playdreams/scripts/skill-author.mjs overlaps --dismiss <local-name>`.

Then **run `git diff --stat` and report any changed files under `.playdreams/scripts/`, `.playdreams/engine-maps/`, `.playdreams/skills/`, `contexts/`, `personas/`, `engines/`, or `.playdreams/mcp-base.json`** — these are harness modules. The evidence is `.playdreams/var/state/update-report.json`: `customizedManaged` lists modules you edited — kept in place, the incoming version saved beside each as `<file>.harness-new` — and `unknownManaged` lists modules with no stock-hash entry, preserved the same way because the harness cannot prove them stock. Report both lists. **Only if the `[update] v<from> -> v<to>` line shows a from-version below v1.96.0**, warn that the previous updater could not preserve module edits and overwrote them once; `git checkout -- .` reverts the whole update if the diff shows an overwrite you did not want.

**PD key** (after the install, before the restart line): follow the update variant in `_pd-key-setup.md`
(`.playdreams/agent-extensions/_pd-key-setup.md`). The update ran the pd-gdk migration
(`.playdreams/scripts/migrations/pd-gdk.mjs`); when it says pending, run the key setup, then `pd-key.mjs ensure` completes it.
The update never fails because of this step: on any failure print its fix line and go on.

Finally:

- Tell the user to **restart Claude Code**. This is not optional hygiene: until the reload, the session is still running the OLD hooks against the NEW tree, which is exactly the stale-wiring state the Stop-gate coherence check reports as an infrastructure fault.
- Only for an engine with no `.playdreams/engines/<engine>/track.json` (Godot, Unity): if the project came from a harness older than **v1.98.0**, tell them to run **`/migrate-claude-md`**. `CLAUDE.md` is never refreshed and never sidecar'd, so a pre-1.98 project silently keeps the old monolithic file and misses every doctrine change since — the update will look clean while it is not. A track project (web) never runs it — it does not ship that command; if the updater or `migrate-claude-md.mjs` reports its track region missing, run `node .playdreams/scripts/engine-track.mjs <engine>`.
- If the update reported a **wrong-engine seed** (an artifact from another engine's lane), pass that note on: it was not installed or updated, and the existing copy is inert and safe to delete.
