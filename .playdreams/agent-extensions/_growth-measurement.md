<!-- on-demand: Dani's UA/measurement layer — the authored growth model, the LTV→CPI→ROAS join, the four ADVISORY verdicts, kill thresholds, the measured-cohort conquest gate, the benchmark pointer (incl. the three retention checks), and the promotion test. Read before authoring growth-model.json or reading a growth-review verdict. Store-presence craft is _growth-design.md; the evidence method is _growth-research.md. -->
# Growth measurement & UA economics (Dani)

The second half of the growth KB. **§1 is the UA/measurement layer** — the authored growth model, the
join, and the conquest gate. **§2 is a pointer, not data.** **§3 is the test for promoting a project
finding back into this pack.**

`GROWTH_ETHOS.md` is the doctrine and is read FIRST, every time. `_growth-research.md` carries the
tag convention (**[STABLE]** / **[VOLATILE]** / **[HYPOTHESIS]**), the source hierarchy and the
provenance rules every number below is stamped under; store-presence craft is `_growth-design.md`.

---

## 1. UA economics & measurement (the growth model, the join, the gate)

Three artifacts with a hard authored / measured / generated boundary — the same split as the economy
layer's canonical model vs regenerated projection:

| Artifact | Kind | Schema |
|---|---|---|
| `.playdreams/var/dani/growth-model.json` | authored (Dani single-writes) | `.playdreams/ui-schemas/growth-model-schema.json` |
| `.playdreams/var/dani/growth-observations.json` | measured cohorts (Dani single-writes) | `.playdreams/ui-schemas/growth-observations-schema.json` |
| `.playdreams/var/dani/results/growth-review.json` | generated (gitignored) | — |

`.playdreams/var/state/economy-model.json` is **Civi's** and is **read-only input**. The ownership
classifier blocks the write; a needed change goes out as `nextSteps`, never a direct edit.

**The two CLIs.** `node .playdreams/scripts/growth-validate.mjs` — schema plus the growth-specific
rules; exit 0 when valid **or absent**, exit 1 on field-level errors. `node
.playdreams/scripts/growth-review.mjs [--root <dir>] [--evaluation-day N]` — the join; writes
`results/growth-review.json`, refreshes the `/game-status` growth line, logs a `growth` telemetry event.
**Any verdict exits 0** — only a schema-invalid model or observations file exits 1. An absent model
is `status: "absent"` (also exit 0), not a failure.

### 1a. Blended CPI is paid-only

`blendedPaidCpi = Σ installShare × cpiUsd`, the **install-weighted mean over paid channels**.
`installShare` sums to 1 **across paid channels** — the validator hard-errors otherwise — so organic
is structurally excluded, never averaged in. Folding organic installs into the denominator is the
classic way to make a losing channel look profitable; it does not happen here.
`acquisition.organicInstallShare` is carried and **reported separately** in the review, and every
declared channel must have `cpiUsd > 0` (a hard validator error): "no paid CPI basis" must never
masquerade as a measured loss.

### 1b. `evaluationDay` is a check date, not a payback claim

`acquisition.evaluationDay` (D7 is the casual-mobile convention) and
`acquisition.targetRoasAtEvaluationDay` say *when we look* and *what we would want to see*. They do
**not** assert that spend is recovered by that day, and must never be written up as payback. Say
"D7 ROAS against a D7 target", never "7-day payback".

### 1c. The LTV→CPI→ROAS join, and its real limitation

1. Run Civi's economy model through the solvency sim **in-process, read-only** (the same
   `solvencyVerdict` the economy review runs).
2. `ltvAtEvaluationDay` = the segment-`share`-weighted cut of each segment's cumulative
   revenue-per-user timeline at `min(evaluationDay, horizonDays)`.
3. **Apply the basis rule.** `economy-model.json`'s `monetization.ltvBasis` ∈
   `gross | netOfStore | contributionMargin`. The `netRevenueShare` haircut is applied **only** when
   the basis is `gross`; applying it to an already-net LTV double-discounts by the store cut. A basis
   that is **missing OR outside that enum** (a typo like `"net"`) degrades to `unmeasured` — silently
   skipping the haircut would overstate ROAS, so an unknown basis is never treated as pass-through.
4. `roasAtEvaluationDay = ltv / blendedPaidCpi`, plus a per-channel ROAS for each declared channel.

**LIMITATION, surfaced not hidden — the day-N cut is IAP-basis.** The sim exposes one per-day
cumulative-revenue timeline per segment (IAP spend); ad revenue is banked only into the
retention-weighted **horizon** total. For an **ads-first** game the day-N LTV therefore
**understates** reality. The review records `horizonLtvUsd` (the blended horizon total, which does
include ad revenue) and carries `ltvNote` saying exactly this — repeat it wherever the number is
shown. Regardless of basis, this is **modeled relative LTV under declared assumptions**: the shape is
the signal, never an absolute dollar claim.

> **`monetization.ltvBasis` is an OPTIONAL field of the economy contract** (`economy-model-schema.json`,
> `monetization.properties.ltvBasis`) — it validates, but nothing requires it, so a model that predates
> the growth layer simply omits it and every verdict stays `unmeasured` by design. That is the designed
> decoupling, not a bug. Ask Civi to declare it via `nextSteps` — `gross` is the right answer whenever
> the `iapCatalog` carries store prices — and **never write the economy model yourself**. (On an older
> harness build whose `monetization` block does not list the field: that block is
> `additionalProperties: false`, so the field cannot be declared validly at all there; same degrade,
> same rule.)

### 1d. The verdicts — all four ADVISORY

`scalable | marginal | underwater | unmeasured`. Boundaries are **inclusive**: `roas ≥ scalableRoas`
→ `scalable`; `roas ≥ marginalRoas` → `marginal`; otherwise `underwater`. Both thresholds live in
`verdictThresholds` (per-project, per-genre knobs — never doctrine), and `marginalRoas ≤ scalableRoas`
is enforced. **No verdict is a gate.** `store-deploy.mjs validate` and the first-submission
STOP-and-ask remain the only blocking checks in Dani's lane.

**`unmeasured` fires when — and only when:**

| Trigger | Meaning |
|---|---|
| no `economy-model.json` | LTV cannot be modeled at all |
| no positive paid CPI basis (no channels, or blended CPI ≤ 0) | nothing to divide by — not a loss |
| `assumptionShare > verdictThresholds.maxAssumptionShare` | too speculative to judge |
| `monetization.ltvBasis` missing **or** outside the enum | the haircut cannot be applied correctly |
| the solvency sim throws | the economy input is unusable |

`unmeasured` is **a verdict, not an error** — report it **with its reason**. Inventing a number to
make it resolve is the single worst thing this layer can do.

### 1e. The benchmark-class set (what `assumptionShare` actually counts)

Exactly five kinds of field, and no others: `acquisition.targetRoasAtEvaluationDay`,
`acquisition.netRevenueShare`, `acquisition.organicInstallShare`, `acquisition.retentionBands` (its
`source`/`asOf` ride at the **object** level, beside `d1`/`d7`), and each
`acquisition.channels[i].cpiUsd`. `assumptionShare` = the fraction of the *present* fields in that
set resolving to `assumption`.

**`killThresholds` and `budget` are deliberately EXCLUDED.** They are operational floors and caps — a
*decision*, not a researched benchmark — so they stay bare numbers and score nothing. The schema, the
validator and the authoring skill all name this same set; keep them identical if any one changes.

### 1f. Kill thresholds — pre-register, then hold

`killThresholds` (`maxCpiUsd`, `minD1`, `minD7`, `minRoasAtEvaluationDay`) are written **before any
spend** and **never moved after a miss**. Guidance:

- Derive `maxCpiUsd` from what the model says is affordable (target ROAS × modeled LTV), not from
  what a channel happens to cost. A ceiling set to whatever was paid is not a threshold.
- Set `minD1`/`minD7` at or just under the LOW end of `retentionBands` — a cohort below the band is
  not a soft signal, it is a different game than the one modeled.
- `budget.scoutUsd` buys the *test*; `conquestDailyUsd` is spent only after the gate opens.
- Moving a threshold to rescue a losing channel is the same sin as an untraceable claim in a
  listing. Kill it, write down why, and change the model deliberately in a separate pass.

### 1g. The conquest gate — measured cohorts only

Conquest (scale-up) opens only on **measured** data. Modeled numbers never open it, in any phase.
Empty or absent observations return `{eligible: false, blockedBy: ["no measured cohort"], qualifyingCohorts: []}`.

A cohort **qualifies** when ALL hold: its `channel` is **declared** in `acquisition.channels` · it
carries a numeric `cpiUsd` · its `d1` and `d7` fall **inside** the model's `retentionBands` ·
`spendUsd ≥ minSpendUsd` (defaulting to `budget.scoutUsd`) · `installs ≥ minInstalls` (default 30) ·
it is **fresh** — age within `freshnessDays` (default 30) **and not negative**, so a future-dated
cohort is never fresh · it carries `revenueUsd` or `revenueIsProxy: true` when `requireRevenue`
(default true) · and its CPI is at or under `killThresholds.maxCpiUsd`.

The gate then additionally requires **a genuine budget step**: within one channel, a **later** cohort
(anchored on `dateRange[0]`, else `collectedAt`) whose `spendUsd ≥` an earlier cohort's ×
`scalingPolicy.budgetStepFactor` **and** dated at least `minDaysBetweenSteps` after it. Same-day
pairs and higher-spend-first pairs do **not** count — the gate proves *sequencing*, not magnitude.

**An UNDECLARED channel is no evidence, and fails the gate closed.** A cohort on a channel absent
from `acquisition.channels` resolves to no `scalingPolicy`, so it would inherit the most permissive
defaults there are (step 1.5, gap 0) and two same-day cohorts could open conquest on nothing.
Channel-id drift — a typo, a rename, a channel measured before it was planned — reaches this in
normal use, so such cohorts are excluded from the qualifying set **and named in `blockedBy`**: an
incomplete model↔measurement join is a reason to withhold the scale-up advisory, never to silently
drop data. Fix it by declaring the channel or correcting the cohort.

**A DECLARED channel that authors no `scalingPolicy.minDaysBetweenSteps` governs no budget step —
same failure, one layer in.** The temporal guard is never defaulted: an absent gap would hand a
declared-but-unplanned channel that same permissive `0`, and two same-day cohorts would open
conquest with no sequencing evidence at all. Such a channel's cohorts still **qualify** (the
measurement is sound — it is the model that is incomplete), but they count as no scale-up evidence
and the channel is **named in `blockedBy`**. The fix is one authored field on the channel. Note the
asymmetry, it is deliberate: an **absent** gap is an authoring gap and fails closed; an **explicit**
`minDaysBetweenSteps: 0` is honoured, because gate parameters live in the model and the sin is the
harness inventing the loosest setting, not respecting one the author signed. `budgetStepFactor`
keeps its `1.5` default — a declared gap with a defaulted multiple is still a genuine, sequenced
scale-up; a defaulted gap is not.

`scalingPolicy` stays **optional in the schema** on purpose: this layer is ADVISORY, so an authoring
gap must degrade to a withheld verdict, never to an exit-1 validation error, and a positioning-only
model that has not planned scale-up yet must keep validating. The gate fails closed instead.

All gate parameters (`conquestGate.minSpendUsd`, `minInstalls`, `freshnessDays`, `requireRevenue`,
and each channel's `scalingPolicy`) live in the model, not in doctrine.

### 1h. Where measured cohorts come from — the metrics pipeline (pointer)

Cohorts are built by script, never typed in: `metrics-pull.mjs` (GA4 + Play → `daily-metrics.csv`)
→ `growth-observe.mjs` (+ manual `ua-spend.json` → `growth-observations.json`) → `growth-review.mjs`.
Commands, keys, join rules, skip reasons: **`_metrics-pull.md`**. Never hand-fill a skipped cohort.

### 1i. When the pass is offered

The positioning pass arms on the **production** lane once Gate B is stamped and `docs/GDD.md` exists,
while no `growth-model.json` has been authored and the one-shot is unspent. It is **not** blocked on
the economy model — audience, hook, claims and store copy come from the GDD, not from LTV; the UA
verdict simply stays `unmeasured` until Civi's model lands. Prototype-lane projects are not armed:
positioning is offered at `/promote` or on request.

---

## 2. Benchmark numbers — POINTER ONLY [VOLATILE]

**This pack deliberately contains no canonical CPI, LTV, ROAS, eCPM or retention constants.** Those
belong in the model as provenance-stamped `{value, source, asOf}` fields, researched per project, per
storefront, per platform, per channel — because the volatility is severe:

- NA gaming CPI rose ~31% YoY and EU ~47% YoY into 2025; iOS tier-1 CPI ≈ $4.22 vs Android ≈ $2.97,
  with iOS ranging roughly $2–$5+; 12-month-old benchmarks misjudge performance by ~20–40%; refresh
  no less often than every 90 days. **[VOLATILE]** (non-official, blog-sourced, ranges only)
  `asOf`: 2026-07-24 — [GameGrowthAdvisor](https://gamegrowthadvisor.com/blog/2026-03-17-user-acquisition-cpi-benchmarks-2026/) ·
  [FoxData](https://foxdata.com/en/blogs/2026-mobile-game-user-acquisition-cost-benchmarks-how-much-should-you-spend/) ·
  [Segwise](https://segwise.ai/blog/cpi-ipm-roas-benchmarks-optimizing-ad-spend) ·
  [Admiral Media](https://admiral.media/mobile-app-marketing-benchmarks-2026/)

A single per-genre CPI constant would be wrong by tens of percent within two quarters. **Never
hardcode one here.** Genre-side economy benchmarks (ARPDAU, retention shape, eCPM bands) stay in the
`pd-game-design-knowledge` genre guides — pull and stamp them, don't invent.

**The one carve-out, and why it is not an exception to the rule.** `_retention-benchmarks.md` and
its `_retention-benchmarks-data.md` half do carry figures. It is a **dated evidence file, not doctrine**: every cell there carries its publisher,
period, definition and sampling bias, the file has a refresh cadence, and nothing in it may be read
as a harness constant. To *use* a number from it, copy it into the project's `growth-model.json` as
`{value, source: "research", asOf}` — **never `direct`**, which stays reserved for measured cohorts
of that game. A figure quoted out of that file without its four attributes has become exactly the
hardcoded constant this section forbids.

**The market/network landscape lives in a second dated evidence file — and it does NOT close the CPI
gap above.** `_ad-monetization-market.md` carries the ad-network ecosystem (which network fits which
product-model and market), the advertiser/UA landscape, per-market ad-vs-IAP economics, and
genre/sub-genre revenue concentration — a single-dataset (2026), **modeled**-ad-revenue snapshot,
provenance and sampling bias attached, refresh cadence owned, silences documented, exactly as this
carve-out requires. It answers *which markets and which channels to plan*; it supplies **no CPI, eCPM,
ROAS or LTV** — those stay the per-project research above. Same rule: to use a figure, copy it into
`growth-model.json` as `{value, source: "research", asOf}`, never `direct`, and corroborate a
single-source number before it sets a threshold.

**Sketch for a future structured layer (NOT built).** If repeated real-project research ever proves
the need, the shape is the economy KB's: `ranges` of `{low, high, dimensions: {storefront, platform,
channel}, source, asOf}` plus a staleness/drift `--check`, refreshed by a routine research dispatch.
Until a project has done the same UA research twice, that machinery is not worth its maintenance —
provenance-stamped fields in `growth-model.json` are enough.

### 2a. Retention — establish the definition, the percentile, and the shape [STABLE]

Retention is the number most often compared wrongly, and all three failures are silent. Run these
checks **in order** before a retention figure touches `acquisition.retentionBands`, a kill threshold,
or a sentence to the director. The dated evidence for all three — figures, samplers, percentile
boundaries — lives in `_retention-benchmarks.md` (method) and `_retention-benchmarks-data.md`
(figures); only the checks are restated here.

1. **Establish which DEFINITION both sides use.** *Classic* (returned **on** day N) is the
   mobile-games default and the least flattering; *rolling* credits every earlier day and therefore
   always reads higher. **GA4's `Rolling` calculation mode is the OPPOSITE of industry rolling** — it
   requires a return in **every** consecutive period, making it *stricter* than classic, not looser.
   The same word points in opposite directions in the two contexts, and the resulting error is
   two-sided in the same direction: a reader who picks GA4 `Rolling` expecting the flattering measure
   gets the harshest number available **and** compares it against a benchmark that is higher than
   classic, then concludes a healthy game is dying. **Use GA4 `Standard` = classic = the industry
   default**; GameAnalytics reports classic. `source`:
   [Google, GA4 Cohort exploration](https://support.google.com/analytics/answer/9670133) (official) ·
   `asOf`: 2026-08-04. Full trap, plus the day-boundary and engaged-session axes:
   `_retention-benchmarks.md` §2.
2. **Establish whether a ladder is a MEDIAN or a PERCENTILE.** A benchmark ladder is almost always
   market **percentiles**, and is almost never labelled as one. The canonical casual-puzzle 40/20/10
   maps to roughly **P90 / P90 / P97** — its three rungs are not even at the same percentile — while
   the market median D1 sits far below the bottom rung, so a "kill line" set just under it lands near
   P75 with most of the market beneath it. That is coherent as an **investment standard** ("don't put
   UA money behind a game outside the top quartile") and wrong as a **health diagnosis** handed to a
   developer. **Say which one you mean, every time.** Percentile mapping and its sampler:
   `_retention-benchmarks.md` §4 and `_retention-benchmarks-data.md` §2 / §5.
3. **Read the SHAPE before the level — the decay ratio is a triage diagnostic.** Compare the measured
   curve's D7÷D1 and D30÷D7 against the expected decay; the deviation localizes the problem. Low D1 →
   onboarding and the first session, and nothing downstream is readable until it is fixed. D7 far
   below the expected fraction of D1 → content depth or mid-game progression. D30 below the expected
   fraction of D7 → no destination, no reason to return. Every ratio holding while every level sits
   below the band → audience or traffic quality, not a stage problem. **The shape outlives the
   levels**, which decay within a quarter — which is exactly why the ratio method is promotable here
   and the numbers are not (§3). Triage matrix: `_retention-benchmarks.md` §3; the computed ratio
   table: `_retention-benchmarks-data.md` §4.

Two cautions on all three: a ratio taken on a tiny or paid-only cohort is **noise** (read paid and
organic separately — a paid cohort's D1 describes the traffic as much as the game), and the ratio
is a **triage instrument, not a target** — a correct curve can still belong to a game nobody stays in.

---

## 3. The promotion test — what may be nominated back to the harness

Most of what a project teaches Dani belongs to that project. The test for promoting a finding into
this pack is **not** *"is this a best practice"* — it is **"would this be true for a game we have
not built yet."**

- **Never promotable:** one game's CPI, its creative winner, its channel mix, its competitive set,
  its keyword ranks. n=1, genre-bound, and decayed within a quarter. Those live in the project —
  `growth-log.md` for the judgment, `growth-model.json` for the numbers.
- **Promotable: a METHOD.** *Pre-register kill thresholds before spend, then hold them.* *Treat a
  title-keyword count as an UNDERCOUNT of a mechanic trend* — puzzle titles containing "arrow" went
  9 → 86 → 871 across 2024-2026, yet the #2 title by downloads did not contain the word at all, so
  the count reads the naming convention, not the mechanic. *Model off-store D2C as a channel
  distinct from store IAP.* Each is a way of reasoning that survives the game it came from.
- **Only [STABLE], method-shaped findings qualify.** A [VOLATILE] number is never promoted (it would
  become a hardcoded constant — §2). A [HYPOTHESIS] is never promoted; a hypothesis that survives
  real testing is re-tagged first, on its evidence, and promoted only after.
- **A whole REFERENCE FILE is the one shape in which dated numbers may travel** — and it is a higher
  bar, not a loophole. It qualifies only when the *methods and definitions* are [STABLE] and
  game-agnostic, every figure carries publisher · period · definition · sampling bias, the silences
  are documented as findings, and the file owns a refresh cadence. The `_retention-benchmarks`
  pair is the worked precedent. Anything less is a [VOLATILE] number wearing a filename.
- **Promotion is a HUMAN decision, routed through the harness-dev repo — never automatic
  propagation.** A finding auto-propagated to every project arrives stripped of the context that
  made it true, and the receiving project cannot tell it apart from doctrine. Nominate via
  `harness-insights.mjs growth-practice "<observation>" "<suggestion>"`; that is a queue for review,
  not a write into this pack.
