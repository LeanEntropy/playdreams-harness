<!-- on-demand: the DATED EVIDENCE half of the retention reference — the recycled-table finding, the per-genre tables with per-cell provenance (AppsFlyer / GameAnalytics / Adjust), the coverage verdict, the computed decay ratios, the ladder checked against the market percentiles, and the source list with each sampler's skew. Look a number up here; read the METHOD in _retention-benchmarks.md first. Every figure is [VOLATILE] and none is a harness constant. -->
# Retention Benchmarks — the dated evidence (Dani)

The numbers half of the retention reference. **`_retention-benchmarks.md` carries the method** — the
definition trap, what each instrument reports, the decay-ratio diagnostic, the ladder, the documented
silences, and the refresh cadence. **Read it first**; a figure taken from this file without its four
attributes (publisher · period · definition · sampler) has become the hardcoded constant
`_growth-measurement.md` §2 forbids.

**Research window: 2026-08-04**; every access date is 2026-08-04 unless stated. Every table below is
**classic** retention (`_retention-benchmarks.md` §2.1) unless its row says otherwise.

---

## 1. The per-genre web is one 2022 table wearing a current date [STABLE finding]

**The most-quoted per-genre retention numbers on the internet — Match 32.65 / Puzzle 31.85 / Tabletop
31.30 and the rest — are AppsFlyer's Q3 2022 data.** The laundering chain is documented and
reproducible:

- **Origin:** AppsFlyer, *2022 App Retention Benchmarks* — **Q3 2022**, 11bn installs / 11,000 apps.
- **Honest relay:** [Mistplay](https://business.mistplay.com/resources/mobile-game-retention-benchmarks/)
  reproduces the table and **correctly attributes it to AppsFlyer Q3 2022**.
- **Laundered:** [Segwise](https://segwise.ai/blog/mobile-gaming-app-user-retention-strategies)'s
  *"Mobile Game Retention Benchmarks 2026"* republishes the identical table citing "Mistplay 2026" —
  the 2022 vintage is gone, and further current-dated blogs copy it from there.
- **A second, independent drift on the same page:** it attributes *"D1 26%, D7 10%, D30 below 4%"* to
  the GameAnalytics 2026 report; the report itself says **~22% / just under 4% / ~0.7%** median (read
  from the PDF, §6). All three are wrong in the same optimistic direction.

**Consequence:** treat any current-dated per-genre retention table as **Q3 2022 AppsFlyer data until
proven otherwise**, and check whether it reproduces the **31.85** puzzle figure — that number is the
fingerprint. No fresher per-genre D1/D7/D30 breakdown has been published; §2 Block B is why.

---

## 2. The tables — rows are NOT comparable across blocks

**Block A — MMP genre breakdown, install-weighted, classic, install-anchored.** Publisher:
**AppsFlyer**, *2022 App Retention Benchmarks* (vendor-published). Period: **Q3 2022**. Sample: 11bn
installs / 11,000 apps. Bias: clients large enough to buy paid UA and pay for attribution — reads
*higher* than the true market floor, weighted toward big advertisers. **~4 years stale — flag it every
time you use it.** **[VOLATILE]**

| Genre | D1 | D7 | D30 | | Genre | D1 | D7 | D30 |
|---|---|---|---|---|---|---|---|---|
| Match | 32.65% | 13.98% | 7.15% | | Hyper Casual | 29.31% | 5.90% | 1.38% |
| Puzzle | 31.85% | 12.18% | 5.35% | | Shooting | 28.54% | 6.45% | 1.79% |
| Tabletop (card & board) | 31.30% | 11.90% | 5.51% | | Casino | 28.16% | 9.85% | 4.10% |
| RPG | 30.54% | 9.85% | 3.48% | | Strategy | 25.39% | 8.06% | 3.12% |
| Simulation | 30.10% | 8.71% | 2.96% | | *All gaming* | *29.46%* | *8.70%* | *3.21%* |
| Action | 29.77% | 7.64% | 2.14% | | | | | |

Same source, **platform split, Q3 2023**: iOS **35.73 / 12.59 / 5.04**, Android **27.51 / 7.49 /
2.64**. A ~8pp D1 platform gap is larger than most genre gaps in the table — **always state the
platform.**

**Block B — the current all-genre distribution, game-weighted percentiles, classic.** Publisher:
**GameAnalytics**, *2026 Mobile & PC Gaming Benchmarks* (vendor-published; read from the report PDF,
not a summary). Period: **1 Jan – 31 Dec 2025**. Sample: **16,262 mobile games**, ≥1,000 MAU,
iOS+Android, 9 regions, live games only. Bias, stated by the report's own analyst: GameAnalytics is
*"widely used by indies and early-stage teams, while many top-performing studios store data in-house
and never appear in public benchmarks"* — **skewed low relative to the commercial market**, and its
percentiles are **per-game, not per-install** (a 1,000-MAU game counts the same as a 10M-MAU one).
**[VOLATILE]**

| Percentile | D1 | D7 | D30 |
|---|---|---|---|
| P25 | 12.45% (down from 13.42%) | ~1.5%¹ | — |
| **P50 (median)** | **~22%** | **just under 4%** | **0.69–0.79%** |
| P75 | just above 30% | 6–7% | 1.6–1.8% |
| P90 | ~40% | ~12% | ~4% |
| P99 | 64–68% | 25%+ | 13–15% |

¹ P25 D7 is from the 2025 edition (2024 data), not the 2026 report.

**There is NO genre breakdown in the 2026 report** — verified in the full text: *"This data combines
insights from iOS and Android, **across all genres** and regions"*. The 2025 edition (2024 data,
11,600 games, 16 genres, 1.48bn+ MAU) had genre coverage but published it **qualitatively only** —
arcade leads on D1; *"the best genres for medium and long-term retention are board games, card games,
puzzles, and casino games."* No percentages. **This is why §1's 2022 table has no successor.**

**Block C — top-titles view, MMP-sampled.** Publisher: **Adjust**, *Gaming App Insights Report 2026*
(vendor-published). Period: **Jan 2024 – Jan 2026**. Sample: top 5,000 apps in Adjust's dataset, 23
genres, 6 regions, 21 countries. Bias: **top-app skew by construction** — Adjust says so: *"Top games
in the market regularly exceed 40-50% D1 Retention. Benchmarking against averages is somewhat
misleading."* **[VOLATILE]**

| Segment | D1 | D7 |
|---|---|---|
| All gaming, 2025 | 27% | no credible source found |
| Casual — top-25 revenue titles, end 2025 | ~30% | 14–15% |
| Midcore — top-25 revenue titles, end 2025 | 44–45% | 20–21% |
| Hypercasual — top-25 revenue titles, end 2025 | 38–40% | above casual (overtook it during 2025) |
| Family games, 2025 | 23% (up from 18%) | no credible source found |

Adjust's trend claim is worth more than its levels: **top-casual D7 declined steadily from early 2022
through late 2025**, and **hybrid-casual — historically below casual on D7 — has overtaken it.**

**Block D — carried only so it is not mistaken for evidence.**
[Playio](https://blog.playio.co/d1-d7-d30-retention-benchmarks-2026) (non-official, no published
methodology) states a top-grossing **match-3 install-weighted 47 / 24 / 13** and a cross-genre median
of ~26 / ~10 / 3–4. The match-3 figure is **unverifiable — [HYPOTHESIS]**; the cross-genre median
**contradicts** Block B's directly-read 22 / <4 / ~0.7 and is carried as a disagreement, **not**
averaged with it. Same source relays AppsFlyer *State of Subscriptions 2026*: subscription apps 14%
D30 vs ad-supported 5.4% D30 — plausible, unverified against the primary.

---

## 3. Per-genre coverage verdict

| Genre | Credible current data? | What exists |
|---|---|---|
| Casual puzzle | **Partial** | Block A Q3 2022 (31.85/12.18/5.35, stale) + Block C top-casual + Block B all-genre distribution |
| Match-3 | **Partial** | Block A "Match" (32.65/13.98/7.15, stale); the 47/24/13 figure is unverified |
| Hypercasual | **Two vintages** | Block A (29.31/5.90/1.38); Block C top-titles D1 38–40% |
| Midcore / RPG | **Partial** | Block A RPG (30.54/9.85/3.48); Block C midcore 44–45% D1, 20–21% D7 |
| Strategy / 4X | **Stale only** | Block A Strategy (25.39/8.06/3.12). **No 4X-specific data** |
| Casual card & board | **Stale proxy only** | Block A "Tabletop" (31.30/11.90/5.51) + GameAnalytics' qualitative "board and card games are among the best for medium and long-term retention" |
| Simulation / idle | **Stale, idle absent** | Block A Simulation (30.10/8.71/2.96). **Idle/AFK as a distinct genre: no credible source found** |

Subgenre level (mahjong solitaire, solitaire), age-segmented retention, and anything newer than Q3
2022 per genre are **documented silences** — `_retention-benchmarks.md` §5.

---

## 4. The computed decay ratios [STABLE conclusion, VOLATILE inputs]

The claim under test: **D7 ≈ D1 / 2** and **D30 ≈ D7 / 2** — the shape behind the classic 40/20/10.
Ratios computed from the figures in §2:

| Source / segment | D7÷D1 | D30÷D7 | vs the 0.50 rule |
|---|---|---|---|
| AppsFlyer Q3'22 — Match | 0.43 | 0.51 | D7 short, D30 holds |
| AppsFlyer Q3'22 — Puzzle | 0.38 | 0.44 | both short |
| AppsFlyer Q3'22 — Tabletop | 0.38 | 0.46 | both short |
| AppsFlyer Q3'22 — Casino / Strategy / RPG | 0.35 / 0.32 / 0.32 | 0.42 / 0.39 / 0.35 | short |
| AppsFlyer Q3'22 — Simulation / Action / Hyper Casual | 0.29 / 0.26 / 0.20 | 0.34 / 0.28 / 0.23 | well short |
| AppsFlyer Q3'22 — *all gaming* | 0.30 | 0.37 | short |
| GameAnalytics 2025 — **P50 median** | **0.18** | **0.18** | collapses |
| GameAnalytics 2025 — P75 / P90 | ~0.22 / 0.30 | ~0.26 / 0.33 | far short / short |
| GameAnalytics 2025 — P99 | 0.38 | **0.56** | D30 exceeds the rule |
| Adjust 2025 — top-25 casual / midcore | **0.47–0.50** / **0.45–0.47** | n/a | **rule holds** |
| Playio (unverified) — top-grossing match-3 | 0.51 | 0.54 | rule holds |

**The finding: the halving rule is a property of the TOP of the market, not of the market.** It holds
at top-25-revenue titles and on the P99 D30 leg; it degrades monotonically down the distribution, and
at the median it is not close — the median game loses **82%** of its D1 cohort by D7, not 50%. **No
genre in Block A reaches 0.50 on D7÷D1**; the best (Match) is 0.43. The rule is **not falsified — it
is re-scoped:** it describes the decay shape of a *successful* game and is the right shape to aim at,
and it is wrong as a description of typical performance.

**A sharper reading of the same numbers: the D7 leg is systematically the weak one.** Across every
block, D7÷D1 comes in below D30÷D7 (Puzzle 0.38 vs 0.44; Tabletop 0.38 vs 0.46; all-gaming 0.30 vs
0.37; P99 0.38 vs 0.56). Whatever survives week one tends to reach day 30 at close to the halving
rate. **Days 2–7 are where the curve actually breaks**, and a single "healthy decay" ratio hides that.
Expect **D7 ≈ D1 × 0.40** and **D30 ≈ D7 × 0.45** as the honest casual-puzzle shape; 0.50/0.50 is the
aspiration. The triage this licenses is `_retention-benchmarks.md` §3.

**Contradiction worth carrying:** GameAnalytics' own commentary proposes replacing 40/20/10 with
**35/15/5** (*"Does the classic 40/20/10 (D1/D7/D30) retention rule need updating? Probably."*, Jan
2026 highlights deck). Note 35/15/5 has ratios **0.43 / 0.33** — the proposed replacement is itself
*steeper* than halving, and its D30 leg is steeper than anything in the published genre data. One
analyst's hedged proposal, not a measurement. **[HYPOTHESIS]**

---

## 5. The ladder checked against the market percentiles

The canonical casual-puzzle base — **good = D1 40 / D7 20 / D30 10**, **best in class = D1 50–55%**,
ladder **<30 kill · 30–35 medium-low · ~35 optimizable · 40 good · 50–55 best in class** — was put to
a prior-then-verify pass (`_growth-research.md` §6) against Block B. `source`: practitioner base
(~20 years in mobile games), `asOf`: 2026-08-04; verification against GameAnalytics 2025 data.

**HELD.** 40/20/10 is the long-standing industry canon, named as *"the classic 40/20/10 rule"* by
GameAnalytics' own 2026 commentary and stated verbatim by [Solsten](https://solsten.io/blog/d1-d7-d30-retention-in-gaming)
(non-official). The **40% "good" rung is precisely P90**: *"The top 10% (P90) maintained D1 retention
at around 40% for the whole year"* — the base's most load-bearing number lands on a percentile
boundary in a 16,262-game distribution it was not derived from. **"Best in class 50–55%" sits
correctly between P90 (40%) and P99 (64–68%)**, corroborated by Adjust (*"top games regularly exceed
40-50% D1"*), and is if anything conservative. The halving shape is real **at that level of game**
(§4). The genre ordering behind it is right (§2 Block A; GameAnalytics independently names board,
card, puzzle and casino as the best genres for medium and long-term retention).

**REFINED — two labelling corrections, both of which make it more useful:**

1. **The rungs are market percentiles, not category averages.** The median D1 across 16,262 games is
   **~22%**, and all-gaming D1 is **27%** (Adjust 2025). *"40% is good"* means *"40% is top-10%"*, not
   *"a typical casual puzzle game gets 40%"*. The base's **kill line at 30% sits near P75**, so **more
   than half the games in the public dataset fall below it**. As an **investment standard** that is
   coherent and probably right — *don't put UA money behind a game outside the top quartile of D1*. As
   a **health diagnosis** handed to a developer it would be wrong.
2. **The three rungs are not at the same percentile.** GameAnalytics P90 D30 is **~4%** and even P99
   is **13–15%**, so D30 = 10% is roughly a **P97** outcome while D1 and D7 are both ≈P90 —
   **40/20/10 ≈ P90 / P90 / P97.** The genre data agrees: the best D30 in Block A is Match at
   **7.15%**, Puzzle **5.35%**. Treat **D30 = 10% as a stretch target** and **D30 ≈ 5–7% as the
   realistic top-decile casual-puzzle outcome**.

**CONTRADICTED: nothing.** No source found contradicts the base's structure, ordering, or its
best-in-class ceiling. The one published proposal to replace 40/20/10 (35/15/5) is hedged, is not a
measurement, and carries a D30 leg steeper than any genre in the data (§4). What generalizes to
another genre, and what does not, is `_retention-benchmarks.md` §4.

---

## 6. Sources — each with the direction its sample skews

**Primary, read directly.** (1) **GameAnalytics, *2026 Mobile & PC Gaming Benchmarks*** —
[report](https://www.gameanalytics.com/reports/2026-mobile-pc-gaming-benchmarks) ·
[PDF](https://investgame.net/wp-content/uploads/2026/01/2026-01-27-2026-mobile-pc-benchmarks_compressed.pdf) ·
[highlights](https://investgame.net/wp-content/uploads/2026/01/2026-01-20-Mobile_retention_benchmarks_2026.pdf);
data 2025, 16,262 games ≥1k MAU. *Vendor-published; indie/early-stage skew acknowledged in the report;
per-game not per-install; no genre breakdown.* Full text extracted from the PDF, not a summary. ·
(2) **Google, GA4 Retention overview** — [answer/11004084](https://support.google.com/analytics/answer/11004084),
official, definitional. · (3) **Google, GA4 Cohort exploration** —
[answer/9670133](https://support.google.com/analytics/answer/9670133), official; the
Standard/Rolling/Cumulative definitions and the property-timezone day boundary. ·
(4) **GameAnalytics retention docs** — [docs.gameanalytics.com](https://docs.gameanalytics.com/products-and-features/analytics-iq/engagement-tools/retention/),
official; *does not state the day boundary — a documented gap.* · (5) **AARP, *2023 Gamers 50-Plus***
— [aarp.org](https://www.aarp.org/pri/topics/social-leisure/activities-interests/2023-gamers-50-plus/);
fielded 23 Jun–13 Jul 2022, n=5,953, NORC Foresight 50-plus Panel. *Self-reported, US-only, panel
skews toward engaged 50+ internet users; contains no retention data; ~4 years old.*

**Vendor benchmark reports.** (6) **AppsFlyer, *2022 App Retention Benchmarks*** —
[appsflyer.com](https://www.appsflyer.com/resources/reports/app-retention-benchmarks/); Q3 2022, 11bn
installs / 11,000 apps. *Vendor-published; clients large enough to pay for attribution and buy paid UA
— reads high vs the market floor; install-weighted.* **~4 years stale; the most over-recycled table in
the category (§1).** · (7) **Adjust, *Gaming App Insights Report 2026*** —
[adjust.com](https://www.adjust.com/blog/gaming-app-insights-2026/) ·
[summary](https://gamedevreports.substack.com/p/adjust-gaming-app-insights-report); Jan 2024–Jan 2026,
top 5,000 apps. *Explicit top-app selection — not market averages, and Adjust says so.* Accessed via
the summary; the primary returned HTTP 429. · (8) **GameAnalytics, *2025 Mobile Gaming Benchmarks*** —
[report](https://www.gameanalytics.com/reports/2025-mobile-gaming-benchmarks) ·
[summary](https://gamedevreports.substack.com/p/gameanalytics-mobile-gaming-benchmarks); 2024 data,
11,600 games, 16 genres, 1.48bn+ MAU. *Same indie skew; **source of the "classic, not Rolling
Retention" statement**; genre coverage qualitative only.* · (9) **Store-intelligence industry data, US
mobile Tabletop games (2021)** — Aug 2020–Jul 2021, published Aug 2021. *Store-intelligence estimates, US only, **five years old**,
revenue and downloads only — no retention.* · (10) **Mistplay, *The big list of mobile game retention
benchmarks*** — [business.mistplay.com](https://business.mistplay.com/resources/mobile-game-retention-benchmarks/).
*A correctly-attributed relay of (6); loyalty-platform vendor, but the relay dates its source
honestly, which is why it is cited rather than the copies.*

**Secondary / non-official — corroboration, or documented as unreliable.** (11) **Segwise** —
[segwise.ai](https://segwise.ai/blog/mobile-gaming-app-user-retention-strategies). *(non-official)*
**Cited as evidence of the laundering problem, not as a data source** — republishes (6)'s Q3 2022 table
as "Mistplay 2026" and misstates the (1) medians. **Do not use for numbers.** · (12) **Playio** —
[blog.playio.co](https://blog.playio.co/d1-d7-d30-retention-benchmarks-2026). *(non-official, no
published methodology)* Source of the unverified match-3 47/24/13; **[HYPOTHESIS]**, carried as a
disagreement with (1). · (13) **Solsten** — [solsten.io](https://solsten.io/blog/d1-d7-d30-retention-in-gaming).
*(non-official, undated, unsourced)* Used **only** to corroborate that 40/20/10 is the long-standing
canon; its further *"50% or higher seems to be the new standard"* is unsourced **[HYPOTHESIS]** and
would place the standard near P95. · (14) **devtodev** —
[devtodev.com](https://www.devtodev.com/resources/articles/retention-vs-rolling-retention-key-differences).
*(non-official)* Used for the classic/rolling/range taxonomy, which is consistent across every source
found. · (15) **Adjust glossary + cohorts docs** —
[glossary](https://www.adjust.com/glossary/retention-rate/) · [cohorts](https://help.adjust.com/en/article/cohorts).
*Official product docs*, used for Adjust's definition. · (16) **Admiral Media, *Mobile Game Marketing
Benchmarks 2025*** — [admiral.media](https://admiral.media/mobile-game-marketing-benchmarks/).
*(non-official; the agency's own client data, 200+ game campaigns, 8 channels, 2025.)* Its genre CPI
table cross-refs `_growth-measurement.md` §2; **its retention line does not state which day and is
therefore unusable** — recorded so nobody tries.

**Searched, nothing usable found:** industry *State of Gaming 2026* reports (retention discussed
directionally in secondary coverage, no public figures) · Liftoff/Singular *Casual Gaming Apps Report*
· GameRefinery, AppMagic, Tenjin, SuperScale — no public per-genre retention tables; and none of the
silences in `_retention-benchmarks.md` §5.
