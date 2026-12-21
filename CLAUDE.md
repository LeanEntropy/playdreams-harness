# Game Project — CLAUDE.md

<!-- GAME REGION (project-owned; harness updates never touch this file). Put game identity and
project directives that override harness defaults here. Facts (autoloads, pipelines, gotchas) go in
MEMORY.md. -->

## This game
<!-- Name / genre id / declared targets (subset of web/android/ios). -->

## Project directives (override the imported doctrine)
<!-- e.g. "declarative scenes only", "no third-party analytics SDKs". These win over any default
in .playdreams/harness-doctrine.md. -->

## Model routing (before EVERY dispatch)

<!-- GENERATED:model-routing (rendered from model-router.mjs TIERS by projection-build — edit TIERS there) -->
| Task type | Model |
|-----------|-------|
| `brief`, `gdd`, `architecture`, `art-direction`, `reconcile`, `plan`, `implement`, `review` | **opus** |
| `research`, `doc-update`, `screenshot-review` | **sonnet** (escalate hard bugs/major refactors → opus via `modelFor(t,{escalate:true})`) |
| `validation`, `json-check`, `file-audit` | **haiku** |

**Reviewer floor (binding):** the `review` entry is a minimum. A reviewer is NEVER weaker than the author (`modelFor('review',{authoredBy})`; no `authoredBy` → **opus**). Order: `haiku` < `sonnet` < `opus` = `fable` (peers). See `.playdreams/harness-doctrine.md` § Model routing.

`node .playdreams/scripts/codex-review.mjs` is the RECOMMENDED review path with a reviewer floor, cost ceiling and run proof. Direct Codex CLI use (`codex exec`, interactive `codex`, `codex review`) is allowed for any purpose.
Codex is a review path, not a router tier; `node .playdreams/scripts/codex-review.mjs models show` lists the accepted model per role.
<!-- /GENERATED:model-routing -->

## Operating manual (harness doctrine)

@.playdreams/harness-doctrine.md

Non-Claude tools: read `.playdreams/harness-doctrine.md` for the full operating manual — Claude Code
loads it automatically via the `@`-import above; other tools must open it directly.

> Directives in the game region above override any default in the imported doctrine.
