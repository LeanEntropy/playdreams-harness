<!-- on-demand: the METHOD half of the retention reference — the four rules that keep a number honest, the definition trap (incl. the GA4 "Rolling" inversion), what each instrument reports, the decay-ratio triage diagnostic, the percentile ladder and what generalizes from it, the documented silences, and the refresh cadence. Read before quoting ANY retention number and before stamping acquisition.retentionBands. The dated figures live in _retention-benchmarks-data.md. -->
# Retention Benchmarks — the method (Dani)

The one place a retention number may be looked up, split in two: **this file is the method**, and
`_retention-benchmarks-data.md` carries the **dated figures with their sampling bias attached**.
Neither is a set of harness constants. `GROWTH_ETHOS.md` is the doctrine; `_growth-research.md` is the
evidence method and defines the tags used below; `_growth-measurement.md` §2a is the three-check
summary this pair is the evidence for.

**Research window: 2026-08-04.** Access dates are 2026-08-04 unless stated.

---

## 1. The four rules that keep a number honest [STABLE]

1. **Never quote a figure without its definition, its date, and its sampler.** Every cell in the data
   file carries all three. A retention number stripped of them is not evidence, it is a rumour.
2. **A benchmark is not a target, and a top-quartile figure is not a benchmark.** These get quoted
   interchangeably across the trade press and they describe different things: a *median* says what
   the middle of the market does; a *P75/P90* says what a good game does; a *top-grossing
   install-weighted* number says what the handful of titles that own the category do. Say which one
   you mean, every time.
3. **Vendor-published benchmarks are drawn from that vendor's own client base.** Not neutral samples
   of the market, and nobody publishing them claims otherwise. Every source in the data file is
   labelled with the direction its sample skews.
4. **Where sources disagree, carry the disagreement.** A range with named endpoints and named sources
   is honest; a mean of two conflicting figures is a fabricated number with no source at all.

---

## 2. THE DEFINITION TRAP — read this before comparing anything [STABLE]

### 2.1 The canonical definitions — use these words, in this sense

> **Classic retention** — the most common measure in mobile games. **D1** = the % of players who
> installed on D0 and opened the app **on the next day**. **D7** = the % of D0 installers who opened
> the app **on day 7**, regardless of whether they returned on days 2–6. **D30** the same, on day 30.
> It is the **least flattering** measure and the **most used**.
>
> **Rolling retention** — a user who arrives on day 30 is counted as retained for **every day before
> it (2 through 30)**. It **always produces better numbers than classic**. It has real uses for
> subscription apps and for some marketing purposes, but it is **not the mobile-games default**.

`source`: a practitioner statement of the working definitions (**not** a vendor document), `asOf`:
2026-08-04, corroborated by the taxonomy in [devtodev](https://www.devtodev.com/resources/articles/retention-vs-rolling-retention-key-differences)
(non-official). **Classic is the default everywhere in this pair of files.**

### 2.2 Why the trap exists

**The same game shows materially different D1 under different definitions** — the spread between
definitions is comparable to the spread between a good game and a bad one. Four independent axes vary
between vendors:

| Axis | The options | Direction of the distortion |
|---|---|---|
| **Classic vs rolling** | returned **on** day N vs returned on day N **or any day after** | Rolling is **always ≥** classic, and the gap widens at longer horizons |
| **Day boundary** | calendar day (midnight-to-midnight, some timezone) vs a rolling 24h window anchored on the install timestamp | Calendar-day D1 is **inflated** for late-evening installs: install 23:40, play 00:30, counted as D1-retained after 50 minutes |
| **Range vs point** | that day only vs returned anywhere in a multi-day window | Range is **always ≥** point. A "D7" meaning "days 1–7" is a different metric than "day 7" |
| **What counts as a return** | any session/event vs an *engaged* session (duration or event-count floor) | The engaged variant is **lower**, sometimes much lower where accidental opens are common |

### 2.3 ⚠ WARNING — "Rolling" means the OPPOSITE thing in GA4. Do not pick it. [STABLE]

> **A live trap in a tool commonly wired into these games, and the error it produces looks like a
> failing game.**
>
> | | What it means | Direction vs classic |
> |---|---|---|
> | **Industry "rolling retention"** (§2.1) | returning on day N credits **every earlier day** | **LOOSER** → the number goes **UP** |
> | **GA4's `Rolling` calculation mode** | *"Each cell includes all cohort users who meet the return criteria for that period **as well as all previous periods**"* — the user must return in **every** consecutive period | **STRICTER** → the number goes **DOWN** |
>
> Anyone opening a GA4 Cohort exploration and selecting `Rolling` **expecting the flattering industry
> measure gets the harshest measure available instead**, and then compares it against a benchmark that
> is *higher* than classic. **The error is two-sided and points the same way both times: it makes a
> healthy game look like it is failing** — a team acting on it would kill or re-scope a title that was
> fine.
>
> **The mapping to use, every time:**
>
> - **GA4 `Standard` = classic = the industry default = what to use**, and what to compare against the
>   data file. *"Each cell includes all cohort users who meet the return criteria for that individual
>   period."*
> - **GA4 `Rolling`** = consecutive-return, **stricter** than classic, **≠ industry rolling**. It
>   answers a habit-formation question, not a benchmarking one.
> - **GA4 `Cumulative`** = returned in *any* period — the closest GA4 gets to the industry's rolling
>   sense, and still not the same construction. Do not substitute it for a rolling benchmark either.
>
> `source`: [Google, GA4 Cohort exploration](https://support.google.com/analytics/answer/9670133)
> (official) for the three modes verbatim. **Set the property's cohort mode to `Standard` and record
> that choice in the project's `growth-log.md`.**

### 2.4 What each instrument reports [STABLE]

- **GameAnalytics** — *"the amount of players installing on a specific day that returns a certain
  amount of days later"*; default Start Trigger = First Session, Return Trigger = Any session
  ([docs](https://docs.gameanalytics.com/products-and-features/analytics-iq/engagement-tools/retention/),
  official). **Classic** — stated in its own 2025 benchmarks report (*"The report uses classic, not
  Rolling Retention"*, via a non-official summary of an official report; the product docs do not
  restate it). **The day boundary is unstated in public docs** — a real gap: verify it in-product
  against a hand-computed cohort before comparing anything, and record the answer in the project's
  `growth-log.md`. Directly comparable to the data file's Block B, the only benchmark measured by the
  same instrument on the same definition — **GameAnalytics-to-GameAnalytics is the cleanest comparison
  available**; treat every other benchmark as a cross-check.
- **Firebase / GA4** — cohort inclusion by First touch, default return criterion Any event, three
  calculation modes (§2.3). **Day boundary is explicit and is a calendar day:** *"Daily: from midnight
  to midnight in the property timezone"*
  ([GA4 Retention overview](https://support.google.com/analytics/answer/11004084), official). Against
  an MMP-published benchmark (install-timestamp cohorts) a GA4 D1 reads **slightly high**, because
  evening installers get a short first day.
- **MMPs** — AppsFlyer: *Dn = players who installed on a specific day and are still active n days
  later, over total installs that day* (classic, install-anchored). Adjust: *unique users triggering
  at least one session in one day, over total installs in the cohort*, Day 1 = one day post-install
  ([glossary](https://www.adjust.com/glossary/retention-rate/) + [cohorts](https://help.adjust.com/en/article/cohorts),
  official). Neither pins the exact boundary arithmetic publicly; both are install-anchored, which is
  the part that matters against GA4.

**The operational rule.** Read a game's trend against **its own history in one tool** — that
comparison is definition-stable and is where nearly all the signal is. Use the data file only to
answer *"what tier of the market are we in"*, and compare like instrument to like. Never mix a GA4
number into an MMP benchmark row without saying so.

---

## 3. The decay ratio as a triage diagnostic [STABLE]

The claim under test — **D7 ≈ D1 / 2**, **D30 ≈ D7 / 2**, the shape behind 40/20/10 — was checked
against every published block (`_retention-benchmarks-data.md` §4). **The finding: the halving rule is
a property of the TOP of the market, not of the market.** It holds at top-25-revenue titles and at P99
on the D30 leg, degrades monotonically down the distribution, and at the median is not close. It is
**re-scoped, not falsified**: it is the shape of a *successful* game and the right shape to aim at, and
it is wrong as a description of typical performance. Sharper still, **the D7 leg is systematically the
weak one** — every block shows D7÷D1 below D30÷D7, so **days 2–7 are where the curve actually breaks**.
The honest casual-puzzle shape is **D7 ≈ D1 × 0.40** then **D30 ≈ D7 × 0.45**; 0.50/0.50 is the
aspiration.

**The ratio triages *where* the problem is; the level scores *how bad*. Read the shape before the
level** — the shape outlives the levels, which decay within a quarter.

| Observed | Most likely cause | First action |
|---|---|---|
| **Low D1**, downstream ratios healthy | Onboarding and the **first session** — the game is not landing its first impression | Fix the first session. Nothing downstream is readable until it is, and no paid traffic should be bought into it |
| **Healthy D1, D7 well under ~0.40 of it** | **Content depth or mid-game progression** — players liked it, then ran out of reason or hit a wall. The most common failure, and the leg the data says is weakest anyway | Instrument days 2–7 specifically: level-by-level drop-off, session 2/3 return, first failure point |
| **D30 under ~0.45 of D7** | **Long-term progression, or no reason to return** — the loop has no destination | Roadmap ask: LiveOps/event surface, a progression destination |
| **Every ratio holds, every level below the band** | Not a stage problem — **audience or traffic quality** | Look at the source mix; split paid from organic before touching the game |
| **Ratios above 0.50 on a small cohort** | Almost certainly **noise**, or a re-engagement/reattribution artifact | Re-read at n ≥ a few hundred installs before believing it |

Two standing cautions: **a ratio on a tiny or paid-only cohort is noise** (a paid cohort's D1 describes
the traffic as much as the game), and **the ratio is a triage instrument, not a target** — a
correctly-shaped curve can still belong to a game nobody stays in.

---

## 4. The decision ladder is a PERCENTILE ladder [STABLE]

The canonical casual-puzzle base — **good = D1 40 / D7 20 / D30 10**, **best in class = D1 50–55%**,
ladder **<30 kill · 30–35 medium-low · ~35 optimizable · 40 good · 50–55 best in class** — survived a
prior-then-verify pass against the published percentiles intact, with **two labelling corrections**
(the full verification is `_retention-benchmarks-data.md` §5):

1. **The rungs are market percentiles, not category averages.** *"40% is good"* means *"40% is
   top-10%"*, not *"a typical casual puzzle game gets 40%"* — the market median D1 sits far below the
   bottom rung, so the **kill line at 30% lands near P75** with more than half the public dataset
   beneath it. That is coherent as an **investment standard** (*don't put UA money behind a game
   outside the top quartile of D1*) and **wrong as a health diagnosis** handed to a developer. **Say
   which of the two you mean, every time.**
2. **The three rungs are not at the same percentile: 40/20/10 ≈ P90 / P90 / P97.** D30 = 10% is a
   **stretch target**; **D30 ≈ 5–7% is the realistic top-decile casual-puzzle outcome.**

**What generalizes to another genre, and what does not [STABLE]**

- **The STRUCTURE generalizes.** A kill line, an ambiguous band, a fixable band, a cleared state and a
  scale question is the right shape for any genre. Only the numbers move.
- **The rung VALUES do not, and the data says by how much.** D1 varies ~7pp between the best and worst
  genre at the same vintage — a puzzle ladder applied to strategy is roughly one rung too harsh, and a
  hypercasual game clearing the D1 rung can still be worthless (its D30 is 1.38%).
- **Nor across PLATFORMS — and the platform gap is bigger than the genre gap.** iOS 35.73% vs Android
  27.51% D1 (AppsFlyer Q3 2023) is 8.2pp, wider than the entire genre spread. **A blended D1 compared
  to a ladder rung is a category error when the platform mix moves.** Split the read by platform.
- **Do NOT derive a D7 or D30 ladder by applying the halving rule** — §3 shows the ratio is a
  top-of-market property, so a derived rung would be systematically too demanding below P90.
- **First-cut rung in an unfamiliar genre** (AppsFlyer Q3 2022 D1, stale, directional only): **high**
  Match / Puzzle / Tabletop 31–33% · **mid** RPG / Simulation / Action / Hypercasual 29–31% · **low**
  Shooting / Casino / Strategy 25–29%. Adjust for platform mix before use.

---

## 5. Documented silences — where the published data has nothing to say [STABLE findings]

A silence recorded as a finding is worth more than an estimate. **No credible source found**, in each
case after a direct search across GameAnalytics, Adjust, AppsFlyer, store-intelligence vendors, GameRefinery,
AppMagic and Liftoff:

- **Subgenre-level retention (worked example: mahjong solitaire / solitaire).** The retention trackers
  publish at genre level and stop above it, even where the subgenre is commercially significant and
  *is* tracked elsewhere (industry store data ranks Solitaire/Mahjong as the #1 Tabletop subgenre by US
  revenue and downloads — Aug 2020–Jul 2021, **five years old, and containing no retention figures at
  all**). The honest move is a **labelled proxy**: the "Tabletop" row (AppsFlyer Q3 2022), quoted as
  *proxy, Tabletop, Q3 2022* and **never** as "mahjong retention". Its D7÷D1 and D30÷D7 (0.38 / 0.46)
  are near-identical to Puzzle's, which is the only cross-check available.
- **Age-segmented retention — none exists, and the reason is structural.** Retention is measured by
  MMPs and SDKs that cohort on install; **age is not an attribute they hold** — it comes from survey
  panels, which do not measure cohorts. The two datasets never meet. What *does* exist is
  **engagement-intensity survey evidence** for 50+ players (AARP, *2023 Gamers 50-Plus*, fielded
  Jun–Jul 2022, n=5,953, US panel: 45% play every day, 12 h/week, 84% on a phone, genre preference
  puzzle/logic 73% · card/tile 69%; **zero retention figures — verified**). **Do not convert it into
  retention**: daily-play rate among *existing players of games in general* is a different population
  from an install cohort of *one specific new game*. Concretely — **do not shift a ladder rung to
  accommodate an older audience** (there is no evidence to shift it by, and the adjustment would be
  unfalsifiable), and **do not use "our audience is older" to excuse a D1 miss**, which is the failure
  mode this entry exists to block. A 45%-play-daily audience whose stated motivation is relaxation is
  *plausibly* stickier once engaged, and *equally plausibly* installs less habitually and tries fewer
  games, which would depress D1 while saying nothing about the game: **[HYPOTHESIS, direction
  unknown]**. It gets answered by a measured cohort of that game's own audience, at which point
  `retentionBands` become `direct` and no reference table is needed for it.
- **Idle/AFK and 4X as distinct genres** — only unsourced blog claims.
- **Any per-genre D1/D7/D30 breakdown newer than Q3 2022** (`_retention-benchmarks-data.md` §1).

---

## 6. Refresh [STABLE]

Re-check on the `_growth-measurement.md` §2 cadence — **no less often than every 90 days** for
anything used to set a threshold, and **immediately** when a new GameAnalytics annual benchmarks
report lands (January) or an MMP publishes a fresh per-genre table (which would be the first since Q3
2022 and should replace `_retention-benchmarks-data.md` §2 Block A outright). **Nothing in either file
is a harness constant:** to use a number, copy it into a project's `growth-model.json` as a
provenance-stamped `{value, source: "research", asOf}` field — **never `direct`**, which stays
reserved for measured cohorts of that game.
