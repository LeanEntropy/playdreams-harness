---
name: growth-model-generation
description: Dani positions a game for the market and plans UA into a reviewable growth-model.json, then publishes the positioning read (and the UA verdict, once an economy model exists) for the director. Run once the GDD is approved (Gate B), at /promote, or on request ("position the game", "who is this for", "will UA pencil").
globs: ["docs/GDD.md", "docs/features/**", ".playdreams/var/state/game-pillars.json", ".playdreams/var/dani/growth-model.json"]
---
<!-- GENERATED from .playdreams/skills/growth-model-generation/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Growth Model Generation (Dani)

Own the game's **market position**: declare who the game is for, why they pick it over the
alternatives, what each store is being optimized for, and what paid acquisition would have to cost
for it to work — as data, with a provenance label on every number. Pre-launch by design: it runs on
research and declared assumptions, no cohorts required.

Output: `.playdreams/var/dani/growth-model.json` (Dani single-writes it — sibling to
`listing-notes.md`). Schema: `.playdreams/ui-schemas/growth-model-schema.json`. **Non-blocking:** an
advisory review like a design gate, never a new hard production gate — never interrupt a mid-feature
build. Verdicts and thresholds are ADVISORY, per-project/genre-tunable.

## Inputs (read before positioning)

- **`GROWTH_ETHOS.md` first** — truth is the moat, hook first, modeled ≠ measured, per-store fit,
  best pick + 2 alternatives. When principles conflict, truth wins.
- **`docs/GDD.md` + `docs/features/*.md` + `game-pillars.json`** — the pillars, the shipped (or
  designed) features every differentiator must trace to, the monetization intent.
- **`.playdreams/var/state/economy-model.json` — READ-ONLY if it exists.** Civi single-writes it;
  never write or "fix" it. Cross-artifact needs (e.g. a missing `monetization.ltvBasis`) go out as
  `nextSteps` to Civi.
- **Genre** — resolve the taxonomy id via the `pd-game-design-knowledge` MCP (`search_genres` →
  `get_genre_details`); report Direct/Partial/None per the MCP rules and persist the verdict:
  `node .playdreams/scripts/telemetry.mjs verdict --server pd-game-design-knowledge --tool search_genres
  --match direct|partial|none`.
- **The live market** — WebSearch/WebFetch the actual top-of-category **mobile** listings. Structure
  and convention only; never a copied claim, never a competitor named in store copy.
- **`_ad-monetization-market.md`** (the growth pack's dated market/network evidence) — read before
  choosing **target markets** (§3, ad-first vs IAP-first geography) and **paid channels / ad networks**
  (§4, network fit by product-model and market; mediation follows product design). It supplies no CPI/
  eCPM/ROAS — stamp those per project — but it is where the channel *selection* and market *targeting*
  in steps 3 and 5 should be grounded.
- **Market figures** — `.playdreams/economy-kb/market-context-2026.json` is the dated baseline (ad
  vs IAP by market, genre ad economics). For current numbers call `civcharts_get` first, then search
  the web; stamp what you fetched as `source: "research"` with its date.

## Flow

1. **Gather.** Read the inputs above. Write down, separately: the **facts** (what the game ships,
   what the GDD promises) and the **hypotheses** (what the market probably rewards). They never
   merge — a hypothesis presented as a fact is the failure mode this whole pass exists to prevent.
2. **Position.** Audience (primary + secondary), the one-line `hook`, the `promise` the game itself
   keeps, and `differentiators` — **every differentiator carries `evidence`** (a GDD §, a feature
   file, a shipped behaviour); the validator hard-errors on an unevidenced claim. Derive
   `approvedClaims` from the evidenced set and `prohibitedClaims` from what the game does NOT do.
   Every evidence and approved-claim row **cites** `GDD §<section>`, `docs/features/<file>.md`,
   `feature: <ID>` or a decision id (`D-<n>`) — `growth-validate` warns on an uncited row.
   Present the hook as **best pick + 2 alternatives**, per the ethos.
3. **Competitive set.** Each entry carries `name`, `store`, `storefront`, `locale`, `sourceUrl`,
   `accessedAt` — a listing claim is only true *somewhere*, for *someone*, on a *date*, so all four
   scoping fields are required, not optional.
4. **Store strategies.** Per-store keyword hypotheses and copy angles under `storeStrategies.play` /
   `.apple` — authored independently (Play indexes the full description; Apple has a separate
   100-byte keyword field). Label them as HEURISTICS: bets until measured, never rules.
5. **Acquisition plan.** `evaluationDay` (D7 is the casual-mobile convention), paid `channels` with
   `installShare` summing to 1 and a positive `cpiUsd` each, `budget`, `killThresholds`,
   `retentionBands`, and optional `conquestGate` overrides. **Pre-register the failure conditions** —
   kill thresholds are written BEFORE any spend, and never moved after a miss.
   **Channel `id`s are the join key for measured cohorts:** `growth-observations.json` cohorts are
   matched to `acquisition.channels[].id`, and a cohort on an undeclared channel is excluded from the
   conquest gate and named in `blockedBy`. Declare the channel here (or correct the cohort) — never
   let the two drift.
   **Author `scalingPolicy` on every channel you intend to scale.** `minDaysBetweenSteps` is the
   conquest gate's temporal guard and is **never defaulted**: a channel that omits it governs no
   budget step, so its cohorts count as no scale-up evidence and the gate names it in `blockedBy`
   (the model validates fine — this is a withheld verdict, not an error). Write the pair explicitly
   (`{ "budgetStepFactor": 1.5, "minDaysBetweenSteps": 3 }`); an explicit `0` is a legitimate choice,
   an absent one is a gap.
6. **Stamp provenance on every benchmark-class number** — `{ "value": 2.1, "source": "research",
   "asOf": "2026-07" }`; `source` ∈ `assumption` | `research` | `direct` (`direct` is reserved for
   measured data). The benchmark-class set is **exactly**: `acquisition.targetRoasAtEvaluationDay`,
   `acquisition.netRevenueShare`, `acquisition.organicInstallShare`, `acquisition.retentionBands`
   (its `source`/`asOf` ride at the OBJECT level, next to `d1`/`d7`), and each
   `acquisition.channels[i].cpiUsd`. Those are the fields `assumptionShare` scores.
   **`killThresholds` and `budget` are deliberately NOT in that set** — they are operational
   floors and caps (a *decision*), not researched benchmarks, so they stay bare numbers and never
   count toward the assumption share. A bare or unlabeled benchmark defaults to `assumption` and the
   validator warns; a high assumption count is itself a review finding.
7. **Validate:**
   ```bash
   node .playdreams/scripts/growth-validate.mjs
   ```
   Exit 0 = valid (or no model yet); exit 1 prints the field-level errors — fix them. Warnings
   (unlabeled provenance, `assumptionShare` over `verdictThresholds.maxAssumptionShare`) are
   findings to report, not failures.
8. **Run the UA read when it can be read.** If `economy-model.json` exists, run:
   ```bash
   node .playdreams/scripts/growth-review.mjs
   ```
   It joins the modeled LTV against the paid blended CPI and writes
   `.playdreams/var/dani/results/growth-review.json` — verdict `scalable | marginal | underwater |
   unmeasured`. **Not blocked on the economy model:** with no model, no declared
   `monetization.ltvBasis`, no positive paid CPI basis, or too many assumptions, the verdict is
   `unmeasured` (exit 0, a verdict — not an error). Report it as such and say WHY; never invent a
   number to make it resolve.
9. **Review — like a design gate (NON-BLOCKING).** Publish Companion page `growth-positioning`
   (Dani owns `growth-*`, `author: "dani"`; **no `--notify`** — it lands quietly in "Needs your
   attention"): the positioning read (audience / hook + the 2 alternatives / promise), a
   `| Differentiator | Evidence |` table, the competitive set with its `sourceUrl` + `accessedAt`,
   the per-store keyword hypotheses marked as bets, the **provenance summary** (which numbers are
   researched vs assumed, and the `assumptionShare`), and the UA line —
   `growth: <verdict> (roas <n>)` — or `unmeasured` plus the reason. Keep the epistemic wording
   verbatim: LTV is "modeled relative LTV under declared assumptions"; the day-N cut is IAP-basis
   (see `ltvNote` in the review). Author with `companion-page.mjs writePage`, then build the site
   with `node .playdreams/scripts/render-companion-site.mjs`. STOP for the director's read; revise
   on feedback. An OFFER — do not block the build.
10. **Stamp** the one-shot so the SessionStart growth nudge stops firing (it is armed by
    `growth-readiness.mjs` once Gate B is stamped, `docs/GDD.md` exists, and no growth model does):
    ```bash
    node .playdreams/scripts/scope-state.mjs stamp-growth-model --registry-page growth-positioning
    ```
11. **Re-run on every positioning-relevant change** — one CLI, cheap. The `/game-status` panel shows the
    last UA verdict (`growth: marginal (roas 0.94) — review at growth-positioning`).
12. **Optional offer:** the `kpi-dashboard` skill publishes the growth + economy verdicts as one private, shareable claude.ai page (a snapshot; never a gate).

## Guardrails

- **Truth is the moat.** Every differentiator traces to evidence; every competitor traces to a
  dated, storefront/locale-scoped source. An unknown is **surfaced, never invented**.
- **Modeled ≠ measured.** Nothing in this model is a measurement. `source: "direct"` is reserved for
  real cohort data (`growth-observations.json`), and the conquest gate opens only on measured
  cohorts — modeled numbers never open it, in any phase.
- **Pre-register, then hold.** Kill thresholds are written before spend and never moved after a
  miss; a failed test is killed, not renegotiated.
- **Single-writer.** Dani writes `growth-model.json`, `growth-observations.json`, `growth-log.md`
  (the learning log — what worked, what was killed and why; never raw cohort rows) and the generated
  `results/`; `economy-model.json` is Civi's and is read-only here. Cross-track changes go out as
  `nextSteps`, never a direct write.
- **Not blocked on the economy model.** Audience, hook, claims, and store copy need the GDD, not
  LTV. Author the positioning now; the UA verdict stays `unmeasured` until Civi's model (with
  `monetization.ltvBasis`) lands.
- **Rules vs heuristics stay separate.** Char budgets and store policy are RULES; title formulas,
  keyword picks, and CPI expectations are HEURISTICS. Never give a heuristic a rule's certainty.
- **Nothing here spends money.** Campaign structure and budgets are artifacts; execution stays
  manual — the harness has no ad-network APIs and opens no accounts.
