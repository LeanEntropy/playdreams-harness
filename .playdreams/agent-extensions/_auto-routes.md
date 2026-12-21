# Non-blocking auto-routes (one-shot offers)

Four proactive offers the harness makes once each, when a readiness check fires. **Every one is an
OFFER, never a gate** — never interrupt a mid-feature build to run one.

You do not need to remember these triggers: each is detected in CODE and announced in the SessionStart
banner, naming the agent and the skill to run. Open this file when a banner nudge fires and you want
the full contract behind it.

| Nudge | Agent | Skill | Readiness check | One-shot stamp |
|---|---|---|---|---|
| `[ui]` | Jen | `ui-template-consolidate` | `ui-screen-census.mjs` ≥3 screens | `stamp-ui-templates` |
| `[vfx]` | Jen | `vfx-plan-generation` | `vfx-readiness.mjs` | `stamp-vfx-plan` |
| `[economy]` | Civi | `economy-model-generation` | `economy-readiness.mjs` | `stamp-economy-model` |
| `[growth]` | Dani | `growth-model-generation` | `growth-readiness.mjs` | `stamp-growth-model` |
| `[skills]` | gap owner (Civi/Jen/Dani, else general-purpose) | `skill-authoring` | a proposed skill gap (`skill-gap-detect.mjs`) | per gap and channel in `var/lessons/skill-offers.json` |

Each stamp sets `scope-state.<key>.proposed = true` so the nudge fires exactly once. None of the
four arms in the prototype lane: each readiness check defers to `/promote` (or an explicit request).
`[skills]` differs: it is a question to the user, named once per gap on each channel (Stop,
SessionStart). A yes is `skill-author.mjs approve <id> --by user`, a no is `decline <id> --reason
"…"`. An accepted gap's status line repeats until the skill is installed. Contract: `_lessons.md`.

---

## UI-template consolidation (Jen)

When `ui-screen-census.mjs` (`uiConsolidationReady`) reports **≥3** distinct UI screens in the
production lane and `scope-state.uiTemplates.proposed != true`, the SessionStart banner nudges and you dispatch Jen to run the **`ui-template-consolidate`**
skill: she publishes a NON-BLOCKING companion registry page (`art-ui-templates`, no `--notify`) and
stamps `stamp-ui-templates` so the one-shot fires once.

UI is authored ENGINE-AGNOSTIC (semantic `docs/ui/` tokens+templates+instances → `ui-resolve.mjs`
compiles to a Godot ui-spec → `godot-ui-generation`; reviewed in Figma/HTML). The refactor of existing
screens happens only on user approval (boot-smoke + capture gated; code-built `.gd` last).

## VFX / juice (Jen)

When `vfx-readiness.mjs` reports the core loop works (a feature reached `done`, OR a visible feature is
verified in `feature-verify.json`, OR a `first-playable`-or-later milestone is logged — earlier phases
such as `brief-approved` do not count) AND no `.playdreams/var/jen/vfx-plan.json` exists yet AND
`scope-state.vfxPlan.proposed != true` AND the lane is production, the banner nudges and you dispatch Jen to run the
**`vfx-plan-generation`** skill: she publishes a NON-BLOCKING companion review page (`art-vfx-plan`, no
`--notify`) and stamps `stamp-vfx-plan`.

The plan (`vfx-plan.json`, Jen single-writes it) maps game MOMENTS → effects at an intensity/tier, each
pointing at a BUNDLED recipe the engine router (`_{godot,unity}-vfx-effects.md`) turns into code;
validate it with `vfx-validate.mjs`. (The trigger ships as code — hook + `vfx-readiness.mjs` + the
`scope-state.vfxPlan` field — so it reaches EXISTING projects on update, where CLAUDE.md does not.)

## Economy model (Civi)

When `economy-readiness.mjs` reports Gate B is stamped + `docs/GDD.md` exists AND no
`.playdreams/var/state/economy-model.json` yet AND `scope-state.economyModel.proposed != true`, the
banner nudges and you dispatch Civi to run the **`economy-model-generation`** skill: he authors the
model (provenance-stamped benchmarks), runs `economy-review.mjs --export` (validate → solvency sim → CSV bundle
under `docs/economy/csv/` + results + SVG charts), publishes a NON-BLOCKING companion review page
(`design-economy`, no `--notify`), and stamps `stamp-economy-model`.

The designer tweak loop is the CSV bundle in Excel/Sheets (import defaults to `--dry-run`; `--apply`
required). Verdicts (solvent/starved/inflationary/grind-wall/paywall) and thresholds are ADVISORY;
prototype lane is offered at `/promote`. The JSON is canonical; `docs/economy/` is a regenerated,
gitignored projection.

## Growth model (Dani)

When `growth-readiness.mjs` reports the **production** lane with Gate B stamped + `docs/GDD.md` on disk
AND no `.playdreams/var/dani/growth-model.json` yet AND `scope-state.growthModel.proposed != true`, the
banner nudges and you dispatch Dani to run the **`growth-model-generation`** skill: she authors the model
(positioning, competitive set with `storefront`/`locale`/`sourceUrl`/`accessedAt`, per-store ASO
hypotheses, paid channels, budgets, kill thresholds — **provenance-stamped `{value, source, asOf}` on
every benchmark-class number**), runs `growth-validate.mjs`, runs `growth-review.mjs` when an economy
model exists, publishes a NON-BLOCKING companion review page (`growth-positioning`, no `--notify`), and
stamps `stamp-growth-model`.

Verdicts are `scalable|marginal|underwater|unmeasured` and **ADVISORY**; `store-deploy.mjs validate` +
the first-submission STOP-and-ask stay the only blocking checks in her lane. **The verdict stays
`unmeasured`** until Civi's `economy-model.json` declares a valid `monetization.ltvBasis` (also on: no
positive paid CPI basis, assumption share over budget, sim failure) — that is the designed degrade,
reported with its reason, never worked around by inventing a number. The measured-cohort **conquest
gate** opens only on real cohorts on DECLARED channels across a genuine budget step; an undeclared
channel — or a declared one authoring no `scalingPolicy.minDaysBetweenSteps` — is no evidence and fails
it closed. Prototype lane is not armed (offered at `/promote`). Runs log a `growth` telemetry event and
refresh the `/game-status` growth line (`growth: marginal (roas 0.94) — review at growth-positioning`).
Knowledge: `_growth-research.md` (method) → `_growth-measurement.md` (the UA layer) →
`_growth-design.md` (store presence).
