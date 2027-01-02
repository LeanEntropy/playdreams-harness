<!-- on-demand: how Dani produces a number, a source and a question — the tag convention, the source hierarchy, provenance stamping, the three-source rule, prior-then-verify, benchmark citation hygiene, and the question-design bar. Read BEFORE any research pass and before stamping any value in growth-model.json. Governs _growth-design.md, _growth-measurement.md and the _retention-benchmarks pair alike. -->
# Growth research & evidence discipline (Dani)

`GROWTH_ETHOS.md` is the doctrine — truth is the moat, an unknown is **surfaced, never invented**.
This file is the *method* that makes that operable: how a claim earns a tag, where a number may come
from, and what a question has to do to earn its slot. It governs the whole growth KB —
`_growth-design.md` (store presence), `_growth-measurement.md` (the UA/measurement layer) and
`_retention-benchmarks.md` + `_retention-benchmarks-data.md` (the retention reference — method
and dated figures).

## 1. The tags — every claim in this KB carries one [STABLE]

- **[STABLE]** — a durable rule or mechanic, safe to act on.
- **[VOLATILE]** — a number that decays. Carry its `source` + `asOf` wherever you repeat it, and
  re-check before spending on it.
- **[HYPOTHESIS]** — plausible and widely believed, but with no primary source: a bet you may *test*,
  never a rule you may *state*. A HYPOTHESIS is never promoted to a rule because it was convenient.

## 2. The source hierarchy [STABLE]

1. **Official platform documentation outranks everything.** Where a non-official source is used it
   says **(non-official)**.
2. Official page first → cross-check against `.playdreams/store-specs/{play,apple}.json` → only then
   a secondary source, marked as such.
3. **Record every competitive-set entry with `storefront`, `locale`, `sourceUrl`, `accessedAt`.** A
   listing fact is only true *somewhere*, for *someone*, on a *date*.
4. **Contradictions between a spec file and an official page are flagged, never silently resolved.**
5. **Chart, rank-history, trend and publisher data:** CivCharts (`_civcharts.md`, optional key) —
   cite it as `Data: CivCharts (civcharts.com)` with its `asOf` date.
6. **Current market data beats the KB.** The market figures in
   `.playdreams/economy-kb/market-context-2026.json` are a dated baseline (May 2026). For a current
   figure call `civcharts_get` first; if it is unavailable or lacks the figure, search the web. Cite
   what you fetched (source + date); when it disagrees with the baseline, the fetched figure wins.

## 3. Provenance stamping — what the model carries [STABLE]

Every benchmark-class number in `growth-model.json` carries `{value, source, asOf}` with `source` ∈
`assumption` | `research` | `direct`. **`direct` is reserved for measured cohort data.** A bare
number, or an object with no `source`, resolves to `assumption` and the validator warns. **A high
assumption share is a finding, not a detail** — report it; over the model's own `maxAssumptionShare`
the UA verdict degrades to `unmeasured` by design (`_growth-measurement.md` §1e).

## 4. Exhaust three sources BEFORE stamping `assumption` [STABLE, internal synthesis]

A provenance stamp makes a guess **auditable, not smaller** — labelling is not diligence. Before any
value is written as an `assumption`, work all three, in this order:

1. **Our own instrumented data** — analytics already wired into the game, a prior cohort, an existing
   `growth-observations.json`. This is the only source that can ever produce `direct`.
2. **The user** — the director often simply *knows* the number, or knows who does. Asking costs one
   line in a consolidated round; guessing costs the model's credibility.
3. **Published research** — under the citation discipline of §5.

Only when all three come back empty is the value stamped `assumption`, and the write-up says which of
the three were tried. `source`: harness growth-practice insight, `asOf`: 2026-08-04 — in one session
three separate "missing" numbers were already available, one of them in our own live telemetry.

## 5. Benchmark citation hygiene — the period, not the page date [STABLE]

- **Require the underlying measurement PERIOD, never the publication date.** A large share of
  "current" per-genre benchmark pages are one older vendor table republished under a fresh date, with
  the original vintage stripped in the relay. The reproducible worked example — an AppsFlyer **Q3
  2022** retention table still circulating on 2026-dated pages, and the fingerprint that identifies
  it — is `_retention-benchmarks-data.md` §1. `source`: harness growth-practice insight + the laundering
  chain documented there, `asOf`: 2026-08-04.
- **Vendor-published benchmarks sample that vendor's own client base.** They are not neutral samples
  of the market and nobody publishing them claims otherwise. Label the figure as vendor-published and
  state which way its sample skews (paid-UA advertisers read high; indie-tooling datasets read low;
  top-app datasets are not averages at all).
- **Where sources disagree, carry the disagreement.** A range with named endpoints and named sources
  is honest. **A mean of two conflicting figures is a fabricated number with no source at all** —
  never average conflicting benchmarks into a false consensus.
- A benchmark cited without its definition, its period and its sampler is not evidence; it is a
  rumour with a footnote.

## 6. Prior-then-verify — the default shape of a research task [STABLE, internal synthesis]

Take the user's experience as an **explicit prior**, then research to verify, refine or contradict
it. This beats both alternatives it replaces: research-from-scratch discards years of practitioner
judgment and re-derives it badly; accept-what-you-are-told never finds the mislabel. Write the prior
down first, in the user's own terms, so the research has something falsifiable to hit.

The pattern's own evidence: a director's retention base survived verification intact, but the
research established that it was a **percentile ladder rather than a set of category averages**, and
that one of its three rungs sat two percentiles off the other two — a correction neither method would
have produced alone (`_retention-benchmarks-data.md` §5). Report all three outcomes explicitly: what
**held**, what was **refined**, what was **contradicted** — and what the sources are **silent** on.
`source`: harness growth-practice insight, `asOf`: 2026-08-04.

## 7. Question design — what earns a slot in an expert or user round [STABLE, internal synthesis]

Questions to the director, to a user panel, or to an outside expert are the **scarcest resource in a
session**. A question earns its slot only when **both** hold:

1. **The answer is uniquely theirs** — it cannot be obtained from §4's first or third source. Asking
   an expert something a public page answers spends their attention on our own laziness.
2. **The answer changes an action.** State the action next to the question: *"if X, we do A; if Y, we
   do B."* A question with the same downstream action either way is curiosity, and gets cut.

**Never ask an expert to review your own process failures.** That is seeking absolution, not
research. Fix the process, and spend the slot on something only they know. `source`: harness
growth-practice insight, `asOf`: 2026-08-04.

Batch every remaining question into **one consolidated round** (the ethos's return contract), each
tagged with the decision it unblocks.

## 8. Competitor studies — store pages and onboarding flows [STABLE]

A competitor study (store pages, onboarding, the first session) follows `_competitor-study.md`:
3 to 5 competitors, every screen opened, convention separated from choice, stopped at saturation,
ending in a `patterns.md` board in `.playdreams/var/dani/refs/<study>/` that
`node .playdreams/scripts/pattern-check.mjs board <dir>` passes. Its table stakes set the store-page
floor; its edge features and common weaknesses feed positioning.
