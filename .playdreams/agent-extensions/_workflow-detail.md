<!-- on-demand: the step-by-step detail behind the doctrine's lane, Stage-4 loop and verification rules — the prototype-lane flow, the visual closed loop's per-engine commands, VFX planning, the turn-end gate's records, the remaining verification notes and dispatch telemetry. Read when running a prototype build, verifying a visible feature, or auditing model runs. -->
# Workflow detail

The doctrine keeps the rules; this file keeps the steps. Every rule stated here is also stated,
shorter, in `.playdreams/harness-doctrine.md` — on any conflict the doctrine wins.

## Prototype lane

Flow: Civi writes a 1–2 page `docs/game-brief.md` ending in the five-line play contract
(advisory check: `play-contract-check.mjs`) (conversational approval — **no Gates A/B/C**,
greybox art) → at the **first placeholder-art need**, a light `/jen` touch asks the **art source**
once (asset-bank / web CC0 / GenAI) into `.playdreams/var/jen/art-source.json` → build the kernel via
`/write-plan` → `/execute-plan` → at the **first playable**: log one line to
`.playdreams/var/tracking/milestones.jsonl` and publish a Companion playtest round (`play` +
`question` blocks, `--notify`), then **keep working — a milestone is an offer, never a gate**
(pivot/kill are round options) → iterate on play feedback → `/promote` backfills
art-direction/GDD/tech-design from the working game and flips to production.

Relaxed ceremony: review dispatches and MCP consultation are optional; the runtime gates (validate,
boot-smoke) still apply — the game must always run.

**Web-engine prototypes** live MANY-PER-WORKSPACE (`prototypes/<id>/` via `prototype-registry.mjs`,
each a self-contained game): `engines/web/agent-extensions/_web-prototype-flow.md`.

## Visual closed loop

Visible feature → runtime gate (**Godot:** `boot-smoke` via `run-smoke.mjs`; **Unity:**
`unity-playmode-smoke`; **Web:** `web-smoke` via `run-web-smoke.mjs --dir <abs>`) → capture
(`node .playdreams/scripts/run-capture.mjs <scene> <label>` / `unity-capture` /
`run-web-capture.mjs --dir <abs> --label <l>`) → report the returned **absolute** `pngPath` → Jen
verdict vs `art-direction.json` (web: `style-card.json`, offered never gated) → on reject, fix
dispatches spend the **same per-feature fix budget** (default 3); exhausted → stop and ask. Always use
the returned path — there is no `screenshots/latest.png`.

**Owner overrides** (never the agent's; `self-unlock-guard` denies the CLI verbs, a review
rejection's removal, the `setFixBudget`/`clearRejection` imports and any agent write to `.env`):
- **Fix budget.** Art Studio Settings > Owner controls (project default + the active feature's
  own), or `PLAYDREAMS_FIX_BUDGET=<n>` in the project's `.env`. In effect: the feature's own, else
  the `.env` value, else the Settings default, else 3 (`fix-budget.mjs`). A tool may only LOWER it.
- **Template scan skip.** Settings > Owner controls > Skip the template scan, or
  `PLAYDREAMS_TEMPLATE_SCAN=skip` in `.env`; recorded as `skipped-by-user`.
- **Review rejection.** Settings > Owner controls > Clear rejection (recorded in `ownerActions`);
  otherwise only a passing re-review closes it.
- Also as `!` commands: `! node .playdreams/scripts/scope-state-cli.mjs set-fix-budget --feature <id> --n <n>`,
  `! node .playdreams/scripts/scope-state-cli.mjs stamp-template-scan --status skipped-by-user`.

## VFX planning

Feel layer, NON-BLOCKING. Once the core loop works, Jen maps game moments → effects +
intensity/tier into `.playdreams/var/jen/vfx-plan.json` via the **`vfx-plan-generation`** skill; the
implementer routes each entry through `engines/<engine>/agent-extensions/_<engine>-vfx-effects.md`.
An offer, never a gate — contract in `_auto-routes.md`.

## Turn-end gate

Ending a **production** turn that marked a feature `done`, the `verify-feature-gate` Stop hook
blocks unless validate/boot-smoke/capture are recorded in `.playdreams/var/state/feature-verify.json`
(smoke/tests/capture; Jen's `art` via `jen-verdict.mjs` on UI change). It skips the prototype lane,
docs-only turns, mid-feature states and boxes without Godot.

Footage-derived builds (`referenceIntake.status == "validated"`) owe two more records: `playerDriven`
(Play gives the player the game, never a test driver) and `artWired` (no art slot still holds
greybox). Details: `_reference-lane.md`.

## Verification detail

- **GDD values.** Every route that writes a production GDD emits a base sheet (`balancing-seed.mjs`,
  checked by `gdd-values-lint.mjs` + `balancing-validate.mjs`). Once `economy-model.json` exists it
  owns the economy numbers (`_economy-design.md`).
- Code intelligence (LSP) is **optional — never a gate** (`lsp.enabled` in `.playdreams/config.json`;
  needs a running Godot editor).

## Dispatch telemetry

A PostToolUse hook auto-logs every dispatch to `.playdreams/var/tracking/model-runs.jsonl`; agents add
semantic outcomes via `run-log.mjs add`. Audit: `node .playdreams/scripts/model-report.mjs --report`.
