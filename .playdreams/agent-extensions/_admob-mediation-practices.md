<!-- on-demand: Dani's OPERATIONAL AdMob-mediation playbook — HOW to run a mediation stack (bidding vs waterfall, eCPM floors, A/B testing, reports, Firebase targeting, ad-experience tuning). Single-vendor (Google/AdMob) tactical guidance, as of 2026-09-18. The WHO-leads-where market/network evidence is its sibling _ad-monetization-market.md; this is the HOW. Nothing here is a harness constant, and the specifics WILL drift — read the volatility block before quoting any window, report name, SDK version or product name. GROWTH_ETHOS.md is the doctrine; _growth-research.md is the evidence method; the UA/measurement layer is _growth-measurement.md. -->
# AdMob mediation — operational best practices (Dani)

The **HOW-to-run-mediation** complement to the market/network evidence in
`_ad-monetization-market.md`. That file answers *which networks lead which product-model and market*;
this one is the operational playbook for actually **running** an AdMob mediation stack — bidding vs
waterfall, eCPM floors, A/B testing, reports, Firebase targeting, and ad-experience tuning.

**Source — single vendor, cited by name only.** `Google AdMob — "AdMob Mediation best practices"`
(a Google/AdMob self-service checklist). This is **one vendor's guidance about its own product**:
tactical, promotional in places, and current-as-of only. It is not a neutral survey and carries no
independent corroboration — treat it as a starting-point playbook to *test against your own numbers*,
never as measured fact about your game. `GROWTH_ETHOS.md` is the doctrine (read first); the tag
convention (**[STABLE]** / **[VOLATILE]** / **[HYPOTHESIS]**) and source hierarchy are defined in
`_growth-research.md`.

**`as of` 2026-09-18 — and much of the below WILL drift. [VOLATILE, whole-file caveat]**
This is single-vendor product guidance for a product Google revises continuously. What decays:

- **SDK versions** (AdMob SDK for Android / iOS / Unity, and every mediated network's adapter) — a
  moving target by definition; §8 is "keep them current," not a version to pin.
- **The ad-expiry windows** — as stated: **4 hours for app-open ads**, **1 hour for rewarded,
  interstitial and banner ads**. A concrete, checkable number Google can change; re-verify against the
  live docs before wiring any cache-eviction logic to it.
- **Report names and surfaces** — "Ads activity", "Cohort", "User Activity", "eCPM Trends", the
  "Variant Selector", the "Summary Metrics Page", "Ad Inspector", "Smart Segmentation", "predicted
  non-payers", "Ad Network Optimization (ANO)". Google renames and reorganises these; the *capability*
  outlives the label.
- **Product names and mechanics** — Firebase Remote Config, Firebase A/B testing, "high engagement
  ads", collapsible/app-open/native formats, ANO's exact reordering behaviour. Names and defaults move.
- **Suggested numeric defaults** — the "start at 10–20% traffic allocation", the "three calls per
  network (High/Mid/Low)" tier count — are illustrative starting points in the checklist, not rules.

**What is DURABLE [STABLE, method]** — the strategic principles that survive the specific 2026 product:
**bidding out-competes a hand-tuned waterfall** because a live auction beats a static order;
**A/B-test allocation before you commit** and cap the blast radius of a losing variant; **lift LTV by
segmenting who sees ads** (show ads to predicted non-payers, protect payers); **tailor by region**
because network fill and eCPM vary by market; **balance monetization against the ad experience**
(frequency capping, valid impressions, content-over-ads); and **never let a held ad go stale** — you
are paid only for valid impressions. Quote the principle freely; re-verify every number and product
name against live docs before acting on it.

---

## 1. Bidding is the default; the waterfall is the fallback [STABLE, method]

The checklist's spine: **prefer real-time bidding over a manual waterfall.** A bid auction lets all
demand compete for each impression at once, so it structurally beats a static, hand-ordered waterfall
that can only guess the order in advance.

- **Expand bidding across the whole stack** — enable bidding for every supported network in the
  mediation group, not just one. More bidders = more auction competition = higher clearing eCPM. Some
  bidding sources need no SDK integration, lowering the cost of adding demand. **[VOLATILE — which
  sources are bidding-eligible and SDK-free changes.]**
- **Manage demand with mediation groups**, and **tailor by region** — network performance varies
  significantly by user geography, so use mediation-group country targeting rather than one global
  stack. This is the operational twin of the market file's "ad-first geography" finding
  (`_ad-monetization-market.md` §3): developing markets and tier-1 markets clear at different eCPMs on
  different networks. **[STABLE, method.]**
- **Monitor the bidders** — track win rate, eCPM, and revenue contribution per bidding source
  (§5); drop persistent underperformers, add new demand to test. **[STABLE, method.]**

## 2. Ad formats & targeting [VOLATILE]

- **Enable "high engagement ads"** for rewarded and interstitial placements — Google's opt-in for
  higher-performing demand on those formats. **[VOLATILE — a named, toggleable product feature.]**
- **Consider formats beyond the standard banner** — collapsible banners, app-open ads, and native ads
  (custom-sized, custom-styled) where they fit the UX. A format choice is a **product/UX decision**
  with a monetization consequence, not a pure yield knob — surface format changes that touch the play
  experience as a cross-track `nextSteps` to Civi, don't bake them into the growth model alone.
  **[STABLE, method.]**

## 3. Ad-unit setup [VOLATILE, mechanics]

- **Drive ad config from Firebase Remote Config**, not hard-coded values — lets you A/B test, segment,
  and roll out ad-unit changes **without shipping an app update**. This is the enabling mechanism for
  §4 and §7. **[VOLATILE — a specific Google product.]**
- **Adopt a per-placement ad-unit naming convention** — a unique code per placement is what makes
  granular reporting, control, and A/B testing possible. The durable principle: **you cannot optimise
  what you cannot distinguish** — instrument placements separately from day one. **[STABLE, method.]**
- **Validate the stack live with Ad Inspector** — real-time troubleshooting of third-party ad sources
  and SDK bidders before trusting the numbers. **[VOLATILE — a named tool.]**

## 4. Mediation A/B testing [STABLE method, VOLATILE surfaces]

Regularly A/B test mediation settings — waterfall orders, eCPM floors, bidding strategies, ad-unit
settings — to find the optimal config. This is the same discipline as the kill-threshold /
pre-registered-test posture in `GROWTH_ETHOS.md`, applied to yield:

- **Cap the blast radius of a losing variant.** Start with a **small traffic allocation (the checklist
  suggests ~10–20%)** and scale up only as confidence grows — so a bad variant can't tank revenue at
  full scale. **[STABLE method; the specific % is VOLATILE illustrative guidance.]**
- **Define ONE focused objective per test** (eCPM, revenue, or match rate) before designing it — a
  well-defined metric guides the design and the read. **[STABLE, method.]**
- **Reuse variants** (the "Variant Selector") to benchmark a new variation against an established one
  without rebuilding it. **[VOLATILE — a named surface.]**
- **Evaluate holistically, not on one metric.** A variant can *raise eCPM while lowering match rate* —
  net revenue is the real verdict. Read revenue, eCPM and match rate together (the "Summary Metrics
  Page" / comparison charts) before declaring a winner. **This is the durable trap:** optimising a
  single sub-metric can quietly cost net revenue. **[STABLE, method.]**
- **Refine continuously** — remove underperforming networks, introduce new ones to test, re-evaluate
  as conditions move (network shares rotate within a quarter — `_ad-monetization-market.md` §9).

## 5. Reports — the instrumentation layer [VOLATILE names, STABLE intent]

Know these four AdMob reports; their **names are volatile**, their **purpose is durable**:

| Report (name [VOLATILE]) | What it answers [STABLE intent] |
|---|---|
| **Ads activity** | Per-ad-unit impressions, clicks, revenue — where placement/format optimisation reads from |
| **Cohort** | Long-term engagement & monetization by install-date cohort — the retention/LTV lens on ad revenue |
| **User Activity** | Session duration, screen views — informs ad placement & targeting |
| **eCPM Trends** | How average eCPM moves over time — surfaces what's shifting your ad revenue |

Build **custom reports** to drill into a specific metric. The durable point: **decisions in §§1–4 and
§7 are only as good as the reporting that feeds them** — instrument first (§3 naming), then optimise.
**[STABLE, method.]**

## 6. Firebase advanced targeting — LTV via segmentation [STABLE method, VOLATILE product]

- **Test emerging markets deliberately** — use Firebase A/B testing and/or the User Activity report to
  evaluate ad performance in high-phone-usage emerging markets, target specific markets, test, and
  analyse before a broad rollout. Operational twin of the market file's developing-market ad-economics
  (`_ad-monetization-market.md` §3). **[STABLE, method.]**
- **Show ads to predicted non-payers earlier to maximise LTV.** The durable, cross-track principle:
  **segment who sees ads by predicted spend** — monetize predicted non-payers with ads while
  protecting predicted payers (and retention) from ad load. This is the operational form of the
  mediation-follows-product-design finding (`_ad-monetization-market.md` §4, the Candy Crush "ads only
  to predicted non-spenders" case) and connects directly to Civi's ads-vs-IAP-audience split
  ([[ads-vs-iap-audiences]], [[economy-is-incentive-design]]). **The segmentation *policy* is economy
  design (Civi's call)** — surface it as a `nextSteps` cross-reference; the growth model records the
  channel/targeting fit, it doesn't decide the monetization design. **[STABLE, method.]** The specific
  "predicted non-payers" / "Smart Segmentation" product naming is **[VOLATILE].**

## 7. Optimise the ad experience — monetization vs UX balance [STABLE method]

The whole section is one durable principle: **maximise revenue WITHOUT degrading the experience** —
they are not opposed, and over-monetizing costs retention (and eventually revenue).

- **Frequency capping** — cap ad exposure per user; tune it via Remote Config to balance monetization
  and satisfaction. **[STABLE, method.]**
- **Banner refresh rate** — tune to lift impressions/revenue per user without harming UX. **[STABLE,
  method.]**
- **Improve show rate** = raise the share of *valid, paid* impressions:
  - **Prefetch** — cache an ad ahead of the moment; if no cached ad is ready, fetch-then-cache before
    showing, to cut load time. **[STABLE, method.]**
  - **Never show an expired ad — you are paid only for VALID impressions.** Discard and re-request any
    ad object held without display **longer than 4h (app-open)** or **longer than 1h (rewarded /
    interstitial / banner)**. The *discipline* (evict stale ads, request fresh) is **[STABLE]**; the
    **4h / 1h windows are [VOLATILE]** — re-verify before hard-coding a cache-eviction TTL.
- **Keep more content than ads across consecutive screens** — a policy expectation assessed over
  *multiple screens* and *all* ad types (not just Google-served), not any single format. Over-loading
  ads across screens is a **policy violation risk**, not just a UX one. **[STABLE, policy-grounded.]**

## 8. Stay current [STABLE intent, VOLATILE specifics]

- **Keep SDKs updated** — the AdMob SDK (Android / iOS / Unity) and every mediated network's adapter,
  for the latest features and fixes. Version numbers are **[VOLATILE]** by nature; the *habit* is
  durable.
- **Avoid policy violations** — stay current with AdMob policy; the content-vs-ads rule (§7) is one
  common trap. Policy text and the specific common-violation list are **[VOLATILE]** — check live.

## 9. Waterfall strategy — the fallback, tuned [VOLATILE mechanics, STABLE direction]

For the non-bidding portion of the stack (bidding is still the preferred spine, §1):

- **Start tiered, then adjust on evidence.** Begin with a tiered approach — the checklist illustrates
  **three calls per network (High / Mid / Low eCPM floors)** — then read each call's revenue
  contribution: **if a call earns little, lower its floor; if it earns a lot, add a call with a higher
  floor above it.** Continuously monitor and adjust. The direction (evidence-driven floor tuning) is
  **[STABLE]**; the "three calls" starting shape is **[VOLATILE]** illustrative guidance. **[STABLE,
  method.]**
- **Apply Ad Network Optimization (ANO)** — Google auto-reorders the waterfall to keep the
  highest-paying networks on top. **[VOLATILE — a named product whose exact behaviour changes; verify
  it still exists and does what you assume before relying on it.]**

---

## How this connects to the rest of the pack

- **Market/network fit** — WHICH networks and markets to weight is `_ad-monetization-market.md` (§§3–6);
  this file is HOW to operate the stack once chosen. Read them together: the market file picks the
  channel, this file runs it, and **neither supplies a CPI/eCPM/LTV** — those come from measured
  cohorts or the UA-benchmark sources in `_growth-measurement.md` §2, stamped `{value, source, asOf}`,
  **never invented** to fill a gap.
- **Cross-track ownership** — ad *format/UX* changes (§2, §7) and the *segmentation policy* (§6) touch
  play experience and monetization design; those are Civi's economy/product calls, surfaced as
  `nextSteps`, not decided in `growth-model.json`. The growth model records channel/targeting fit and
  its provenance.
- **Nothing here is a harness constant.** To use any figure or setting from this file in a project,
  copy it into that project's `growth-model.json` as a provenance-stamped `{value, source: "research",
  asOf}` field — never `direct`, which stays reserved for measured cohorts of the game itself.

## Refresh [STABLE]

Single-vendor product guidance ages fast. Re-check on the `_growth-measurement.md` §2 cadence — **no
less often than every 90 days**, and **immediately** when Google revises the checklist, renames a
report/product, or changes the ad-expiry windows. The **strategic principles** (bidding > waterfall,
A/B-test allocation, LTV via segmentation, regional tailoring, monetization-vs-UX balance) are the slow
layer and the only parts that generalise past this snapshot; **every window, %, report name, product
name and SDK version is [VOLATILE]** and must be re-verified against live AdMob docs before it drives
code or spend.
