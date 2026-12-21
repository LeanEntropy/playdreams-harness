---
description: Migrate this project's CLAUDE.md to the split layout — a thin game-owned file that @imports the harness-owned .playdreams/harness-doctrine.md. Guided, diffed, idempotent.
allowed-tools: Bash(node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run *)
---
!`node "${CLAUDE_PROJECT_DIR}/.playdreams/scripts/telemetry.mjs" tool-run --via command --name migrate-claude-md`

Split this project's `CLAUDE.md` into a thin game file + the imported harness doctrine. Follow this exact procedure; do not skip the rails.

1. **Status.** Run `node .playdreams/scripts/migrate-claude-md.mjs --check`. If it reports `already-split`, STOP — nothing to do. If `no-claude-md`, STOP and tell the user.

2. **Confirm the doctrine file shipped.** Ensure `.playdreams/harness-doctrine.md` exists (it arrives on a harness update). If absent, tell the user to run `/update-playdreams-harness` first.

3. **Extract (judgment, gated by rails below).** Rewrite `CLAUDE.md` into: a game region (identity + project directives that override defaults), the existing `<!-- GENERATED:model-routing -->` block kept verbatim, the line `@.playdreams/harness-doctrine.md` (bare `@` + path — NOT `@import`; and it must be a plain line, not inside a code fence, or Claude Code won't load it), a non-Claude prose pointer, and a precedence line. Move descriptive facts (autoloads, pipelines, gotchas) into `MEMORY.md` — APPEND under headings, never overwrite or duplicate. Keep any passage you are unsure about IN the game region (fail safe toward preserving). Do NOT edit `.playdreams/harness-doctrine.md` — it is harness-owned stock.

4. **Show the diff and get explicit confirmation** before writing anything.

5. **Verify (hard gate) — with a clean-tree rail.** BEFORE writing anything in step 3, run `git status --porcelain CLAUDE.md MEMORY.md`; if either path is already dirty, ABORT and tell the user to commit or stash first — migration must never discard pre-existing uncommitted edits. After writing, run `node .playdreams/scripts/migrate-claude-md.mjs --verify` and `node .playdreams/scripts/projection-build.mjs --check`. If either fails, restore the pre-migration state completely, then report the problems — do not leave a half-migrated file. Note that `git checkout -- <path>` only restores TRACKED files: run `git checkout -- CLAUDE.md MEMORY.md` for the tracked ones, but if migration NEWLY CREATED `MEMORY.md` (it was untracked before), `git checkout --` will not remove it — delete that newly-created untracked file explicitly (`rm MEMORY.md`, or `git clean -f MEMORY.md`). Leave a clean pre-migration tree.

6. On success, tell the user to restart Claude Code so the `@import` loads, and to check `/context` shows `.playdreams/harness-doctrine.md`.
