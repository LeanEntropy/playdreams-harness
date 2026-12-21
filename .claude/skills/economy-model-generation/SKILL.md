---
name: economy-model-generation
description: Civi models and simulates a game's economy into a reviewable economy-model.json, then reviews the solvency verdict with the director like a design gate. Run once the GDD is approved (Gate B), at /promote, or on request ("model the economy", "will this monetize", "check the balance").
globs: ["docs/GDD.md", "docs/features/**", ".playdreams/var/state/game-pillars.json", ".playdreams/var/state/economy-model.json"]
---
<!-- GENERATED from .playdreams/skills/economy-model-generation/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Economy Model Generation (Civi)

Own the game's **commercial layer**: declare the economy (currencies, faucets, drains, progression,
segments, monetization) as data, let the deterministic simulator judge it, and review the verdict
with the director. Pre-code by design — it runs on declared numbers, no game required.

Output: `.playdreams/var/state/economy-model.json` (Civi single-writes it — sibling to
`game-pillars.json`). Schema: `.playdreams/ui-schemas/economy-model-schema.json`. **Genre-agnostic:**
faucets/drains subscribe to the event algebra (`day`, `session_start`, `minute_active`,
`level_attempt`, `level_complete`, `level_fail`, `tier_advance`) — never a game's nouns.
**Non-blocking:** an advisory review like a design gate, never a new hard production gate — never
interrupt a mid-feature build. Verdicts and thresholds are ADVISORY, per-project/genre-tunable.

## Inputs (read before modeling)

- **`docs/GDD.md` + `docs/features/*.md` + `game-pillars.json`** — the monetization intent, resource
  nouns, prices, difficulty curve.
- **`docs/balancing.csv` — the `system=economy` rows** — the GDD holds systems, not values, so the
  economy numbers the GDD named already live here as seed. Read them as the starting currencies /
  faucet / drain amounts. **Once this model exists, `economy-model.json` OWNS the economy numbers**;
  retire the sheet's economy rows to a pointer so there is one owner per value (bridge:
  `_economy-design.md`). The sheet keeps every non-economy parameter.
- **Genre benchmarks** — pull from the matching guide via the `pd-game-design-knowledge` MCP
  (`search_genres` → `get_game_design_guide`); report Direct/Partial/None per the MCP rules and
  persist the verdict (`telemetry.mjs verdict`).
- **The knowledge pack** — `.playdreams/agent-extensions/_economy-design.md` (doctrine, the
  benchmark index, threshold tuning by genre, healthy-vs-predatory bands, the GDD→model bridge).

## Flow

1. **Gather.** Read the inputs above. List currencies, every "player earns X when Y", every price,
   the difficulty ramp, and the genre's segment/retention defaults. For `channelLean` and target
   markets read `.playdreams/economy-kb/market-context-2026.json` — a dated baseline; for current
   figures call `civcharts_get` first, then search the web, and cite what you fetched.
2. **Model.** Start by **composing from the KB** when the game's genre and feature list are known —
   `node .playdreams/scripts/economy-compose.mjs compose --genre <genre_id> --features <ids from
   docs/features/*.md>` reads the genre archetype + feature deltas from `.playdreams/economy-kb/` and
   emits a complete benchmark-sourced model (`genre-guide`/`direct` provenance, solvent baseline) to
   tune toward the actual game (`genre_id` is the taxonomy id in `docs/game-brief.md`; map each
   feature file to a KB feature id by name/alias — unmatched files contribute no delta and the report
   names them; features default to the genre's canonical set when `--features` is omitted). It refuses
   to overwrite an existing model (`--force` only on explicit user choice). **Fall back to a bare
   preset** — `node .playdreams/scripts/economy-preset.mjs list` then `apply --genre <preset>` — when
   the genre + features aren't known yet. **When a new feature file appears after the model exists**,
   `node .playdreams/scripts/economy-compose.mjs add-feature --feature <id>` proposes just that
   feature's delta (additive-only, writes `economy-model.proposed.json` + a field-level diff; default
   `--dry-run`, `--apply` lands it — Civi's hand-tuning is never overwritten). **The composer's report
   is an incentive/KPI audit, not just a compose log** — review the retention-vs-monetization lever mix
   (gain/loss, soft/hard) and its design-gap flags alongside the solvency verdict. Then author/update
   `economy-model.json`:
   currencies (soft/hard), faucets, drains (gates = non-optional drains on `tier_advance`),
   progression tiers, segments (F2P/minnow/dolphin/whale), session cadence, IAP catalog + ads
   config, churn baseline, thresholds. **Stamp provenance on
   every benchmark-class number**: `{ "value": 0.45, "source": "genre-guide" }` when pulled from a
   guide, `"assumption"` when invented; `direct` is reserved for measured data. Bare numbers default
   to `assumption` and the validator warns — a high assumption count is itself a review finding.
3. **Declare the fork (level-based / channel-forked games).** When the game is level-based, capture
   the level model at compose time (`--level-model moves|time|objective|endless`) or set
   `progression.levelModel` in the model — `"moves"` engages the near-win continue modeling; absent
   = off (fail-closed). When the genre monetizes by channel choice (casual/puzzle), capture the
   GDD's channel fork with `--channel ads-first|iap-first|hybrid` (or set `monetization.channel`)
   so the genre-aware channel audit judges the composed surfaces against it. Then place
   `progression.tiers[i].nearWinRate` on the spike tiers — the designed near-win wall; the continue
   offer only fires where it's > 0. Doctrine: `_economy-design.md` "Modeling the fork".
   **Declare `monetization.ltvBasis` when a growth/UA read is wanted** — `gross` | `netOfStore` |
   `contributionMargin`. It says whether this model's LTV still contains the storefront's cut:
   `gross` = it does (an `iapCatalog` priced at store prices — the normal case, so **`gross` is the
   default answer**), `netOfStore` = the cut is already removed, `contributionMargin` = the cut AND
   variable costs are already removed. Dani's `growth-review.mjs` applies its `netRevenueShare`
   haircut **only** to `gross`; declaring an already-net model as `gross` double-discounts the LTV by
   ~30% and understates ROAS, and declaring a gross model as net overstates it. Absent = the UA
   verdict stays `unmeasured` (fail-closed, never a wrong number).
4. **Run the loop:**
   ```bash
   node .playdreams/scripts/economy-review.mjs --export
   ```
   It validates (schema + duplicate ids + cross-refs + dot-decimal rules; errors exit 1), simulates
   every segment over D1/D7/D30 (verdicts + the REQUIRED sensitivity report + monetization read),
   and (`--export` only — without it nothing under `docs/economy/` is written) regenerates
   `docs/economy/csv/` (the editable bundle), `docs/economy/csv/results/` (verdict,
   sensitivity, timeline, spend-pressure), and `docs/economy/charts/*.svg`.
   **The designer tweak loop:** edit the CSVs in Excel / Google Sheets / LibreOffice (or ask Civi to
   edit the JSON) and re-run — the CLI previews the field-level delta and **defaults to `--dry-run`;
   `--apply` is required** to land it. Additions/deletions always appear in the preview, never
   silently. For a rich collaborative loop, the **`economy-sheets-sync`** skill round-trips the
   bundle through Google Sheets (one native Sheet per table; MAIN session only — it drives the
   Drive MCP). A file locked open in Excel falls back to a `.new.*` sibling — close it and re-run.
5. **Review — like a design gate (NON-BLOCKING).** Publish Companion page `design-economy` (Civi
   owns `design-*`; no `--notify` — it lands quietly in "Needs your attention"): the verdict banner
   (overall + per-segment + reasons), a `| Segment | Verdict | LTV shape | Retention D1/D7/D30 |
   Blocked days |` table, the **SVG wallet-trajectory charts** (embed
   `docs/economy/charts/wallet-<currency>.svg` — the v1 graphical surface), the sensitivity read
   (name every verdict flip point), the provenance summary (flag a high assumption count), and the
   CSV bundle path. Keep the epistemic wording verbatim: LTV is "modeled relative LTV under declared
   assumptions"; retention is "assumption-modeled retention" — never a forecast. Build the site with
   `node .playdreams/scripts/render-companion-site.mjs`. STOP for the director's read; revise on
   feedback. An OFFER — do not block the build.
6. **Stamp** the one-shot so the SessionStart economy nudge stops firing (it is armed by
   `economy-readiness.mjs` once Gate B is stamped and no model exists):
   ```bash
   node .playdreams/scripts/scope-state.mjs stamp-economy-model --registry-page design-economy
   ```
7. **Re-run on every economy-relevant tuning change** — one CLI, cheap. The `/game-status` panel shows
   the last verdict (`economy: grind-wall (f2p day 9) — review at design-economy`).
8. **Optional offer:** the `kpi-dashboard` skill publishes the economy + growth verdicts as one private, shareable claude.ai page (a snapshot; never a gate).

## Guardrails

- **Declare, don't code.** The model is data; no game code is written or required. Phase-2 probes
  will later measure the shipped game into the same shape (`source: "direct"`).
- **Genre-agnostic.** Event names from the algebra only; illustrative nouns live in review prose,
  marked as examples.
- **Single-writer.** Civi writes `economy-model.json` and the generated `docs/economy/` surfaces;
  the JSON is canonical (the CSVs are a regenerated projection — gitignored).
- **Epistemics are non-negotiable.** Never present modeled numbers as forecasts; keep provenance
  labels on every benchmark; surface the sensitivity flips — a verdict that flips under its bands is
  the finding, not noise.
- **Healthy over extractive.** `paywall` on the F2P segment is a design smell, not a strategy
  (bands: `_economy-design.md`). The sim reports; the doctrine judges.
