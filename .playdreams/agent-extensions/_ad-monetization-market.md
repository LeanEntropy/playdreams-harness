<!-- on-demand: the dated market/network/UA-landscape evidence for Dani — ad-network ecosystem (who leads which product-model and market), the advertiser/UA landscape (who buys installs and how), per-market ad-vs-IAP economics, genre/sub-genre revenue concentration, and the monetization-model split. One dataset, one period, MODELED ad revenue — read the sampling-bias block before quoting anything. Not harness constants: to use a figure, copy it into growth-model.json as {value, source:"research", asOf}. Method half is _growth-measurement.md §2; the doctrine is GROWTH_ETHOS.md; the evidence discipline is _growth-research.md. -->
# Ad-monetization market & network intelligence (Dani)

A **dated evidence file**, the market/network analogue of the `_retention-benchmarks` pair: it carries
figures, and every figure carries its publisher, period, definition and sampling bias. **Nothing in it
is a harness constant.** It informs three growth decisions — **which markets to target**, **which ad
networks / paid channels to plan**, and **how a game is positioned against the category** — and it does
**not** supply a CPI, an eCPM, an LTV or a ROAS (this source measures revenue *share*, not UA *cost*;
those are silences, §8). To use a number, copy it into the project's `growth-model.json` as a
provenance-stamped `{value, source: "research", asOf}` field — **never `direct`**, which stays reserved
for measured cohorts of the game itself.

`GROWTH_ETHOS.md` is the doctrine (read first, every time). `_growth-research.md` defines the tags
(**[STABLE]** / **[VOLATILE]** / **[HYPOTHESIS]**) and the source hierarchy; the UA/measurement layer
this feeds is `_growth-measurement.md` §1; the store-presence craft is `_growth-design.md`.

**Dataset.** One market-research dataset on the state of mobile-gaming ad monetization in 2026 (research window 2026-09-18; `asOf`: 2026-09 throughout unless a narrower period is stated). Everything below is **[VOLATILE]** — a single-dataset snapshot of a market that rotates within a quarter — unless tagged otherwise.

**Baseline + live data.** The dated 2026 baseline of the headline figures (ad-vs-IAP share by market, genre and sub-genre ad share, momentum, revenue-mix archetypes) also lives in `.playdreams/economy-kb/market-context-2026.json`. Treat both as a **baseline**: fetch current data via `civcharts_get` first, fall back to web search, and cite what you fetched (source + date).

---

## 1. The rules that keep these numbers honest [STABLE]

Before quoting any figure in this file, hold it against its sampling frame. These are the same four
rules as the retention pair (`_retention-benchmarks.md` §1), specialised to this source:

1. **One vendor, one panel — not a neutral census of the market.** Every figure derives from one
   **first-party panel of ~5M MAUs across 19 markets** (Brazil, Canada, France, Germany,
   India, Indonesia, Italy, Japan, Malaysia, Mexico, Poland, Saudi Arabia, South Korea, Spain,
   Thailand, Turkey, UK, US, Vietnam). China is **excluded** except iOS-only in one worldwide download
   chart. A market outside the 19 is simply not measured here — treat its absence as a silence, not a
   zero.
2. **Ad revenue is MODELED, not measured.** Ad dollars are **estimates**: `impressions × modeled CPM`,
   where impressions come from *observed ads-per-minute × time-spent* in the panel and CPM from
   cross-format/network benchmarks "enhanced with first-party winning-bid data." This is a
   reconstruction, not a billing feed. **Download and IAP** figures come from the app-store
   estimation platform (Google Play + iOS App Store only; no third-party Android stores; per-Apple/Google
   account, so one download per account; **IAP is gross of the store cut**). Different confidence on
   different columns — say which you are quoting.
3. **A share is not a level, and a rank is not a rate.** This report speaks mostly in **revenue
   share** (% of a genre/network/market) and **impression share**. A network leading a genre says
   nothing about that network's CPI for *your* game; a game topping the ad-revenue chart says nothing
   about its retention. Never let a share stand in for a cost or a rate it does not measure.
4. **Where a figure is a point-in-time reading of a moving series, carry the trend, not just the
   point.** Network shares, sub-genre revenue and per-title trajectories all move month-over-month in
   the source; a single month quoted as "the number" is a snapshot mistaken for a constant.

---

## 2. Market structure — the ad-vs-IAP concentration split [VOLATILE]

The one genuinely **structural** finding, and the most decision-relevant for a mid-tier game:

- **Ad-monetized games are the distribution baseline.** ~**84%** of all mobile-game downloads across
  the 19 markets (May 2026; down gently from ~88.5% in Jul 2021 — durable, not eroding). The *share of
  games* carrying ad monetization rose ~45%→~56% since mid-2021, driven mostly by IAP-only titles
  leaving the market, not by a surge of new ad games.
- **Ad revenue is far LESS concentrated than IAP — this is the structural point.** By ad revenue,
  games ranked **#1,001+ hold ~29%** of the pool; by IAP those same tail ranks hold only **~9%**. At
  the head it inverts: top-10 titles take ~11% of ad revenue but ~22% of IAP; top-50 take ~26% of ad
  vs ~47% of IAP. The two models **converge only in the #101–500 band** (~24% each).

  **The growth reading [STABLE, method]:** *ad monetization rewards engagement at scale; IAP is closer
  to winner-takes-all.* A game that can attract and retain players but will not crack the top tier has
  a **materially larger addressable share of the ad economy than of the IAP economy** — which is a
  reason to weight ad monetization (and ad-tolerant positioning) for a title that is not betting on
  becoming a top-50 grosser. This is a way of reasoning about model choice that survives the specific
  2026 numbers; the numbers themselves decay. Model choice is Civi's economy call — surface it as a
  `nextSteps` cross-reference, don't decide it in the growth model. See [[economy-is-incentive-design]]
  and the ads-vs-IAP-audience split already in Civi's KB.

---

## 3. Per-market economics — ad-first vs IAP-first geography [VOLATILE]

Gaming **ad-vs-IAP revenue split by country** (Jan 2025 – May 2026, iOS+Play combined; ad-revenue
column is modeled per §1.2). Read as *"how much of this market's gaming revenue is advertising"*:

| Ad-dominant (≥50% ad) | Ad % | Balanced / IAP-tilted | Ad % | IAP-dominant | Ad % |
|---|---|---|---|---|---|
| India | ~70 | Vietnam | ~41 | UK | ~25 |
| Indonesia | ~56 | Mexico | ~40 | Italy | ~24 |
| Brazil | ~55 | Turkey | ~39 | Germany | ~24 |
| | | Saudi Arabia | ~37 | **US** | **~22** |
| | | France | ~31 | Canada | ~18 |
| | | Spain / Poland | ~29 / ~26 | **South Korea / Japan** | **~10 / ~10** |

**The growth reading [STABLE, method]:** *match the monetization emphasis and the target-market plan
to the geography, not to a global default.* Developing markets (India/Indonesia/Brazil) monetize a
lower-spend audience through advertising and will out-bid an IAP-only entrant in their own ad auctions
— an IAP-first design ported straight into India competes badly. Tier-1 IAP markets (US/JP/KR/Canada)
are where an IAP economy pays back. For UA this is where the *cheap, ad-monetizable* install volume
lives vs where the *high-value* install lives — but this file gives no CPI, so the actual cost gap is a
per-project research task (§8), not a number to quote from here.

---

## 4. Ad-network ecosystem — who leads, by product-model and market [VOLATILE]

The layer that most directly shapes **which paid channels / ad networks a `growth-model.json` should
declare and mediate**. Networks covered: AppLovin, AdMob, Meta Audience Network, Mintegral, Unity Ads,
InMobi, Supersonic, Digital Turbine (rest = "Other"). All figures = **share of modeled gaming ad
revenue**, Jan–May 2026 unless noted.

- **A two-network market.** AppLovin + AdMob together ≈ **65%** of global gaming ad revenue (up from
  ~61% at the start of the window). **AppLovin ≈ 36% overall**, **AdMob ≈ 29% overall**. The rest are
  single-digit-to-low-teens: Meta Audience Network is the notable **riser** (~11%→a mid-teens peak in
  late 2025, easing back ~11%), with Unity Ads, InMobi, Mintegral, Supersonic, Digital Turbine below.
- **They do not split it evenly — leadership tracks product model:**

  | Product model | Leading network(s) | Reading |
  |---|---|---|
  | **Hypercasual** | **AppLovin ~41%** (May '26), AdMob ~24% | AppLovin's interstitial + rewarded-video demand is the hypercasual/hybrid engine |
  | **Casual** | **AdMob ~33%**, AppLovin close behind (~31%, and gaining) | Google demand + fill across high-volume casual audiences; Meta AN meaningful here (~12–18%) |
  | **Hybridcasual** | **AppLovin ~37%**, AdMob ~27% | Same rewarded-video fit as hypercasual |
  | **Mid-core** | **AdMob ~55–58%**, AppLovin ~16% | Google's broader advertiser demand dominates the smaller mid-core ad pool |

- **…and tracks market:** AppLovin leads the **western** economies (**US ~$767M**, and it out-earns
  Google in the **UK**); **AdMob leads the emerging / high-volume markets** (e.g. **India**, where it
  leads both revenue and impressions) by prioritising global scale and fill over high western eCPMs.
  By **impressions** (not revenue) AdMob's volume lead is wider still in emerging markets — the
  revenue-vs-impression gap is the eCPM story.
- **Genre demand concentration:** puzzle audiences carry **>50% of gaming ad revenue on most networks**
  (AppLovin, Meta AN, InMobi, Unity). **AdMob and Mintegral are the exceptions** — AdMob has the most
  balanced genre mix, Mintegral skews arcade (its Chinese-publisher heritage). *A non-puzzle game may
  find a better demand fit on AdMob or Mintegral*, where non-puzzle genres are a larger share.

**The growth reading [STABLE, method]:** *pick the network stack from the game's product-model AND its
target markets, not from a single "best network."* Rewarded-video-heavy hyper/hybridcasual in the west
→ AppLovin-forward; high-volume casual, or emerging-market reach → AdMob-forward; non-puzzle demand →
weight AdMob/Mintegral. **The channels a `growth-model.json` declares should reflect this fit** — but
the model still owns the per-channel `cpiUsd` as project research (§8); this file chooses the channel,
not its cost.

**Mediation is downstream of PRODUCT DESIGN, not just yield [STABLE, method].** The clearest case in
the source: **King (Candy Crush)** runs a near-inverted stack — AdMob ~51%, Meta AN ~32%, AppLovin
just ~7% — because Candy Crush shows ads **only to predicted non-spenders**, and AdMob's Smart
Segmentation is built to identify that group; AppLovin's strength (maximising rewarded-video CPMs
across a broad audience) solves a different problem. A game that segments payers from non-payers picks
its mediation differently from one that monetizes the whole base with rewarded video. Decide the
monetization design first (Civi's economy call), then the stack.

---

## 5. The advertiser / UA landscape — who buys installs, and how [VOLATILE]

Who a new game's paid campaigns actually bid against. Ranked by **estimated impressions**, Jan–May
2026:

- **Top advertisers overall:** TikTok, Facebook, Gossip Harbor, Arrows Puzzle Escape, Kingshot, Temu,
  Pixel Flow!, Block Blast!, Royal Kingdom, SHEIN — each clearing **billions** of impressions. So the
  install auction is contested by **three kinds of buyer at once**: social platforms (TikTok,
  Facebook, Instagram), global e-commerce (Temu, SHEIN, Shopee), and aggressive-UA games (Gossip
  Harbor, Arrows Puzzle Escape, Kingshot, Pixel Flow!).
- **Leadership shifts by product model:** **TikTok** tops Hypercasual, **Facebook** tops Casual,
  **Kingshot** tops Hybridcasual. In the **US, Pixel Flow!** is the single largest advertiser across
  hyper/hybrid/casual combined (~**2.4B** impressions) — a hybridcasual title out-spending every social
  and e-commerce buyer in its market.
- **Brand (non-gaming) advertisers take a large, genre-specific slice of in-game impressions:**
  **31–49%** across the top-100 games per genre, **peaking ~49% in Sports**. Category leaders:
  **Shopping** leads Puzzle (~9%) and Tabletop; **Finance** leads Sports (~9%); **Entertainment** is
  the one non-gaming category in *every* genre's top four (streaming/video = the universal in-game
  advertiser). This is the demand that funds the eCPMs a publisher earns — and, from the buy side,
  part of what a UA campaign competes against for the same inventory.

**The growth reading [STABLE, method]:** *your paid-UA competition is not only other games.* The
aggressive-UA games above are the ones setting the clearing price on shared inventory; the retail/
social giants are bidding for the same attention. Treat the top-advertiser list for the game's product
model as the **live competitive-pressure read on install cost** (still not a CPI — a direction), and
recognise that the same brand demand that raises your buy-side cost is the demand monetizing your
sell-side ads.

---

## 6. Genre & sub-genre concentration — and the rotation [VOLATILE]

Where the ad-revenue pool actually sits, and how fast it moves (Feb–Apr 2026 shares; growth = Jan–May
2026 vs 2025):

- **Product model:** Hypercasual and Casual have converged to **~40% each** of gaming ad revenue;
  **Hybridcasual ~16%**; Mid-core ~4%.
- **Genre:** **Puzzle dominates at ~53%** — nearly **4×** Arcade (~13%), the next largest; then
  Simulation, Tabletop. **Sub-genre:** Block leads (~10%), then Match Pair / Sort / Match Swap
  (~7% each), Word, Platformer/Runner, Solitaire, Numbers.
- **The rotation is live, and it is inside puzzle.** Biggest absolute ad-revenue gainers: **Hypercasual
  Match Pair (+$105M**, led by Vita Mahjong roughly doubling to ~$90M), **Hypercasual Solitaire
  (+$64M)**, **Hybridcasual Sort (+$41M**, largely Pixel Flow! from zero). Casual Match-Swap and Word
  **fell** — a broad Casual-tier retreat (Candy Crush's ad revenue declined even as it held #1 in its
  genre). Block held the #1 sub-genre spot while newer match/sort mechanics took the growth.
- **The arrow-game breakout is the cleanest naming-trend case.** Two titles on a single rule (*an
  arrow moves only if its path to the grid edge is clear*) — Arrows Puzzle Escape and Arrows GO! —
  went from **zero to #1 and #5 by worldwide downloads inside a year** (Lessmore's global launch Jul
  2025, out of China's WeChat mini-game ecosystem). No IP, no story, no language barrier.

**The growth reading — reinforces two methods already in the pack, does not restate the numbers:**

- **Study the category first (ethos Principle 9), and read the ROTATION, not just the current
  leader.** The sub-genre that funds the category today is not the one growing fastest; a positioning
  and ASO storyboard scanned against last year's leader misses where attention is moving.
- **A title-keyword count UNDERCOUNTS a mechanic trend [STABLE, method — already promoted, see
  `_growth-measurement.md` §3].** The arrow breakout is the same shape as the earlier "arrow" title-
  count case: the naming convention lags the mechanic, and the mechanic can go zero-to-#1 in a year.
  Count the mechanic's *trajectory*, never assume the current top titles' vocabulary is the ceiling.
- **Non-puzzle games plan a different network mix (§4) and a different demand story** — the genre
  concentration is exactly why demand fit, not just eCPM, drives the channel choice.

---

## 7. Monetization-model strategy — the hybridcasual bifurcation [VOLATILE, mostly Civi's turf]

Included for **positioning** context; the model *choice* is economy design (Civi), surfaced as
`nextSteps`, never decided in the growth model. Recorded so a positioning pass reasons about it
honestly:

- **Hybridcasual has split into two models with different ceilings.** IAP-focused titles (Pixel Flow!,
  Magic Sort!, Color Block Jam — IAP ~78–96% of revenue) averaged **~$83M** total revenue over Jan–May
  2026; ad-focused titles (Paper.io 2, Zen Word — ads ~75–97%) averaged **~$21M**. *Ads set a reliable
  floor; IAP sets the ceiling.* **≈2× revenue gap** in this cohort.
- **Hybrid works when it segments.** Candy Crush pivoted an ads-free game to a hybrid where **ads are
  ~10–15% of revenue**, shown to non-spenders as *helpful lifelines at the fail moment* (extra lives,
  boosters) — monetizing non-payers without taxing payers or retention.
- **Depth as a positioning moat when CPI rises [HYPOTHESIS — single title].** Pixel Flow! bet on
  deterministic, skill-driven difficulty ("failure is your fault"), narrowing the funnel but driving
  ~52 min/day over ~9 sessions — engagement that supports aggressive ad delivery *and* IAP conversion
  on genuine frustration. Presented in-source as *depth beating wide-funnel strategies in a rising-CPI
  market*. One title, one vendor's read — a positioning **hypothesis to test**, never a rule, and never
  a claim in a listing without the game's own evidence (ethos Principle 1).

---

## 8. Documented silences — what this source does NOT answer [STABLE findings]

A silence recorded is worth more than an estimate. This report is a **revenue/share/landscape** report;
it is **not** a UA-cost or retention report. It contains **no**:

- **CPI, eCPM, ROAS, LTV, or payback** figure of any kind. The channel and market choices above tell
  you *where* to play and *which* network fits; the **cost** of playing there is a per-project research
  task. For CPI/eCPM ranges, pull and stamp from the UA-benchmark sources in `_growth-measurement.md`
  §2 (blog-sourced, ranges only, ~90-day decay), or from measured cohorts — never invent one to fill
  this gap.
- **Retention or engagement-curve** data (one per-title daily-minutes stat aside). For retention use
  the `_retention-benchmarks` pair and its definition discipline; do not convert a revenue share or an
  impression volume into a retention proxy.
- **Creative-level** intelligence (which ad concepts win) — impression *counts* per advertiser, not
  creative performance.
- **Coverage outside the 19-market panel** (China beyond one iOS download chart; any smaller market),
  and **no third-party Android store** data. Absence there is unmeasured, not zero.
- **A second dataset.** Everything is one panel with one modeling method for ad dollars (§1.2). Where a
  figure matters to a threshold, corroborate it against an independent source before it leaves this
  file — a single-vendor number is a cross-check waiting for its pair, per `_growth-research.md`'s
  exhaust-three-sources rule.

---

## 9. Refresh [STABLE]

Re-check on the `_growth-measurement.md` §2 cadence — **no less often than every 90 days** for anything
used to shape a channel plan or a target-market decision, and **immediately** when a market-intelligence
vendor or an independent house (AppMagic, Adjust, AppsFlyer and similar) publishes a fresher ad-monetization
or network-share read. The **network shares and sub-genre rotation move fastest** (visible month-over-
month in the source) and age first; the **structural findings** — ad-monetized games as the download
baseline (§2), the ad-vs-IAP concentration inversion (§2), the ad-first geography of developing markets
(§3), mediation-follows-product-design (§4) — are the slow, method-shaped layer and are the only parts
that generalise past this snapshot. **Nothing here is a harness constant:** to use a figure, copy it
into a project's `growth-model.json` as `{value, source: "research", asOf}` — never `direct`.
