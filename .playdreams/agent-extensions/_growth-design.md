<!-- on-demand: Dani's store-presence knowledge pack — platform rules, ASO indexing mechanics, listing conversion craft, copy/positioning methods, featuring criteria, and colour as principle-only. Read before authoring a listing or a store-image set. GROWTH_ETHOS.md stays the doctrine, _growth-research.md is the evidence method; this is the reference. -->
# Growth & Market Positioning (Dani) — store presence

The first half of the growth KB: **what the stores enforce, index and reward, plus the methods that
turn a GDD into a listing.** The pack is eight files, all read on demand:

| File | What it holds |
|---|---|
| **this file** | Platform rules, ASO mechanics, listing conversion craft, copy/positioning methods, featuring, colour (§§1–6) |
| `_growth-research.md` | The evidence method — tags, source hierarchy, provenance stamping, the three-source rule, prior-then-verify, question design. **Read it first on any research pass.** |
| `_growth-measurement.md` | The UA/measurement layer — the growth model, the LTV→CPI→ROAS join, kill thresholds, the conquest gate, the benchmark pointer, the promotion test |
| `_metrics-pull.md` | The measured-metrics pipeline — `metrics-pull.mjs` (GA4 + Play into `daily-metrics.csv`), the manual `ua-spend.json`, and `growth-observe.mjs` (the join into `growth-observations.json`, its rules and skip reasons) |
| `_retention-benchmarks.md` + `_retention-benchmarks-data.md` | The one place a retention number may be looked up — the method, then the dated figures with each sampler's skew attached |
| `_ad-monetization-market.md` | The dated market/network/UA-landscape evidence — ad-network fit by product-model and market, the advertiser/UA landscape, per-market ad-vs-IAP economics, genre/sub-genre concentration. Read before choosing target markets or paid channels. |
| `_admob-mediation-practices.md` | The operational AdMob-mediation playbook — HOW to run the stack (bidding vs waterfall, eCPM floors, A/B testing, reports, Firebase targeting, ad-experience tuning). Single-vendor (Google/AdMob), dated. The HOW that complements the market file's WHO-leads-where. |

`GROWTH_ETHOS.md` is the doctrine and is read FIRST, every time. This pack does **not** restate its
principles (hook-first, curate-don't-inventory, caption-band contrast, genuine imagery, best pick +
2 alternatives) — it grounds them in sources and completes them with mechanics.
Optional: the `kpi-dashboard` skill publishes the positioning + UA verdict (with Civi's economy read) as one shareable claude.ai page — a snapshot, never a gate.

**Never memorize char limits or pixel dimensions from this file.** They are read live from
`.playdreams/store-specs/{play,apple}.json` at author/validate time. This pack's job is to *ground
and cross-check* those specs against official docs, not to replace them. The tags every claim below
carries (**[STABLE]** / **[VOLATILE]** / **[HYPOTHESIS]**), the source hierarchy and the provenance
rules are defined once in `_growth-research.md` §§1–3. Access dates are 2026-07-24 unless noted.

---

## 1. Platform rules & policy [STABLE]

A rule is enforced by the store; a heuristic is a testable bet. This section is rules only.

**Apple — App Review Guidelines §2.3 Accurate Metadata**
([source](https://developer.apple.com/app-store/review/guidelines/))

- **2.3** — description, screenshots and previews must "accurately reflect the app's core
  experience" and stay current with new versions. **[STABLE]**
- **2.3.1** — no hidden, dormant or undocumented features; promoting content the app doesn't offer,
  a false price, or misleading promotion (in or outside the App Store) is grounds for removal or
  developer-account termination. **[STABLE]**
- **2.3.2** — with IAP present, the description/screenshots/previews must clearly indicate which
  featured items, levels or subscriptions need an additional purchase. **[STABLE]**
- **2.3.3** — screenshots must show the app **in use**: not title art, a login page, or a splash
  screen. Text/image overlays for input mechanisms (an animated touch point) are allowed. This is
  the official grounding under the ethos's "first slide can't be a bare title screen" automatic
  failure. **[STABLE]**
- **2.3.4** — preview videos may use only real screen captures of the app; narration and video/text
  overlays are fine, staged or non-app footage is not. **[STABLE]**
- **2.3.7** — don't pack name/subtitle/keywords with trademarked terms, popular app names, pricing,
  or irrelevant phrases; app name capped at 30 characters; the subtitle must not reference other
  apps or make unverifiable claims. Apple may unilaterally modify abusive keywords. **[STABLE]**
- **2.3.8** — all metadata (icons, screenshots, previews) must read as 4+-rated regardless of the
  app's own age rating; "For Kids"/"For Children" is reserved for the Kids category. **[STABLE]**
- **§3 (Business)** — manipulating chart rankings via paid, incentivized, filtered or fake reviews,
  or hiring a third party to do so, risks expulsion from the Apple Developer Program. **[STABLE]**

**Google Play — Metadata policy**
([source](https://support.google.com/googleplay/android-developer/answer/9898842))

- No misleading, improperly-formatted, non-descriptive, irrelevant, excessive or inappropriate
  metadata; no repetitive or unrelated keywords, no special characters used to game rank. **[STABLE]**
- **No store-performance or ranking claims** — "#1", "App of the Year", "Best of Play", award icons,
  "Popular"/"Editor's Choice" labels; no discount or limited-time-price language; no unauthorized
  celebrity names or brand logos; **no competitor comparisons**. **[STABLE]**

**Google Play — Store listing best practices**
([source](https://support.google.com/googleplay/android-developer/answer/13393723))

- Title ≤30 chars, must accurately describe functionality; no emoji, excessive caps, or misleading
  symbols (e.g. a fake notification dot). **[STABLE]**
- Short description ≤80 chars, leads with the biggest benefit. Full description ≤4000 chars, should
  **not** repeat the short description, and must avoid keyword stuffing and word-list padding.
  **[STABLE]**

**Spec cross-check — resolved.** Play title 30 / short 80 / full 4000 / release notes 500 and Apple
name 30 / subtitle 30 / keywords 100 / promotional text 170 / description 4000 / whatsNew 4000 all
match official guidance. The Play 500-char What's New cap is confirmed
([source](https://support.google.com/googleplay/android-developer/answer/9859348)); Apple's
name/subtitle/keywords are confirmed on Apple's own App Store Search page (§2), the rest corroborated
unanimously across independent App Store Connect references. **Still read them live from
`store-specs`.** **[STABLE]**

**Screenshot sizes — CONFLICT RESOLVED (re-verified 2026-07-25).** Apple's screenshot-specifications
page ([source](https://developer.apple.com/help/app-store-connect/reference/screenshot-specifications/))
does **not** publish one required size per device class — it publishes a **set of accepted sizes** per
class, any of which the store takes:

| Class | Required? | Accepted (portrait; landscape = transposed) | Harness capture target |
|---|---|---|---|
| iPhone 6.9" | **required** if the app runs on iPhone | 1320×2868 · 1290×2796 · 1260×2736 | **1320×2868** |
| iPhone 6.5" | required **only** if 6.9" isn't provided | 1284×2778 · 1242×2688 | 1284×2778 |
| iPad 13" | **required** if the app runs on iPad | 2064×2752 · 2048×2732 | 2064×2752 |

Every entry in `.playdreams/store-specs/apple.json` is a currently-accepted size — none are dead. The
smaller iPhone classes (6.3"/6.1"/5.5") and the smaller iPad classes (12.9" at 2048×2732, 11") are
**separate optional** classes that fall back to the required class; the harness deliberately does not
model them. **[STABLE]**

**The bug this replaces.** The previous note claimed Apple lists one required size per class, that only
the first-listed array entry matched it, and that "capture tooling targets the first-listed size, so
nothing is broken today." All three were wrong. `sizes` is an unordered **accepted set**, and
`iphone69`'s first entry was 1290×2796 — so Dani's captures for Apple's mandatory primary class came
out at 1290×2796 (accepted, but the older 6.7"-era resolution, upscaled and soft on a 6.9" flagship)
instead of 1320×2868. Fixed 2026-07-25: every multi-size slot now declares an explicit **`captureSize`**
and `resolveSlotDims` reads that field — array order is no longer load-bearing anywhere.
`store-spec.test.mjs` pins each `captureSize` to Apple's published number and asserts it is the largest
accepted size, so the next Apple change fails the suite loudly. **[STABLE]**

---

## 2. ASO discoverability mechanics — what each store actually indexes

**Apple — App Store Search** ([source](https://developer.apple.com/app-store/search/)) — the single
most load-bearing citation in this pack; Apple's own statement of what its index does.

- Direct quote: *"Search results are based on a number of factors, including text relevance (matches
  for your app's title, subtitle, keywords, and primary category), as well as user behavior
  (downloads, ratings and reviews, and more)."* **[STABLE]**
- **Keyword field:** 100 characters, comma-separated (spaces only inside a phrase). Avoid plurals,
  generic terms ("app", "game"), filler words, special characters; never unauthorized trademarks,
  unrelated terms, or competitor names. The limit is officially **characters, not bytes** —
  multi-byte characters (emoji, CJK, accents) count as one each. **[STABLE]**
- Direct quote: *"promotional text doesn't affect your app's search ranking so it should not be used
  to display keywords."* Promotional text is the only field editable without a new build — it buys
  pitch, not discovery. **[STABLE]**
- Secondary category is indexed alongside the primary; an irrelevant category is grounds for
  rejection. **[STABLE]**
- The **relative weight** of title vs subtitle vs keyword field, and the "keyword combination
  algorithm" (comma-separated terms recombining with title/subtitle words to match multi-word
  searches — `buy,hat,red` plus a title containing "Shop" matching "buy hat"), are decade-old
  ASO-practitioner consensus **stated on no Apple page found**. **[HYPOTHESIS]** (non-official,
  industry consensus). Use it to *shape* a keyword bet; never state it as a rule.

**Google Play — Get discovered on Play search**
([source](https://support.google.com/googleplay/android-developer/answer/4448378))

- Play indexes the **full description** for search — "Use SEO best practices in your Description."
  There is **no separate hidden keyword field**: the description is simultaneously sales copy and the
  primary keyword surface. This is the structural reason Play and Apple copy are authored
  independently, not translated from each other. **[STABLE]**
- Title guidance: "unique and accessible, avoid common terms, and reinforce what your app is about" —
  titles carry search weight. **[STABLE]**
- Stated ranking signals: "ratings, reviews, downloads, and other factors"; the weighting is
  explicitly proprietary and undisclosed. **Treat any specific numeric weighting claim as folklore.**
  **[STABLE, explicitly opaque]**

**Unresolved.** The claim that Apple began OCR-indexing screenshot caption text as a ranking factor
(~June 2025) traces only to ASO trade-press reverse-engineering — no Apple-official confirmation.
**[HYPOTHESIS]** — dated, unconfirmed, not a rule. A caption worth writing is worth writing for
humans anyway.

---

## 3. Listing conversion craft [STABLE]

New material only — narrative order, thumbnail test, curate-don't-inventory and caption contrast are
ethos Principles 2/7/8/9 and are not repeated.

**What each surface actually shows.** A **search-result row** surfaces icon + title +
subtitle/short-description + a strip of the first few screenshot thumbnails. Only the **product
page** shows the full screenshot set, the full description, and (Apple) preview autoplay. Front-
loading the strongest 2–3 screenshots is therefore a **mechanical truncation response**, not a
stylistic preference. **[STABLE-observed]** — directly observable in both store apps, no single
citable URL; re-check the live UI, since surface layouts get redesigned.

**Apple — Product Page Optimization**
([source](https://developer.apple.com/app-store/product-page-optimization/)) — the only Apple-native
A/B mechanism. Can test **icon, screenshots, preview videos**; **cannot test any text metadata**
(name, subtitle, description, keywords). Up to 3 treatments, one test at a time, ≤90 days, traffic
split evenly within the allocated percentage; target ≥90% statistical confidence before concluding.
New icon variants must ship inside a published binary and clear review first; screenshot/preview
tests ship independent of a new version. **[STABLE]**

**Counts and slots** (cross-check against `store-specs`; see the §1 conflict). Apple: 1–10
screenshots per localization, no alpha; required classes are the 6.9" iPhone (or 6.5" fallback) and
the 13" iPad where supported; app preview 15–30s, ≤500MB, ≤30fps, up to 3 per localization, real
in-app footage only (2.3.4). Play: 2–8 phone screenshots (no alpha), a 512×512 32-bit icon (alpha
allowed — Play applies its own rounded mask), a 1024×500 feature graphic (no alpha)
([source](https://support.google.com/googleplay/android-developer/answer/9866151)). **[STABLE]**

**Icon legibility.** One element capturing the app's essence, a limited palette (~2–3 colours), no
embedded text or wordmarks, no photographs or literal screenshots. Must read at the smallest
badge/notification size **and** at 1024×1024. **[STABLE, secondary-sourced]** — corroborated across
independent design references; Apple's HIG "App Icons" page is JS-rendered and could not be read
verbatim, so re-verify at
`developer.apple.com/design/human-interface-guidelines/app-icons` when possible.

**Reading a new title's store funnel — find the stage below its benchmark.** Universal (mobile).
Compare each stage (impression → visitor → install → first open) with its own benchmark and act only on
the stage that is clearly below it.
- **A new listing's usual leak is the install decision, and the usual cause is ratings cold-start, not
  reach or creative.** Below ~100 ratings, rating *count* outweighs the average; a 5-star listing with
  1–2 reviews barely converts. So **wire the in-app review prompt before any listing-copy tweak or paid
  test** — it is the first compounding conversion lever. **[HYPOTHESIS]** — one title's read, consistent
  with practitioner sources; test it on yours. *Example (Play, 28 d, 2026-09-14):* impression→visitor
  9.3% against a ~9.4% casual-Android benchmark (fine), visitor→install ~9% against an ~18–25%
  casual/puzzle band (half), with near-zero ratings; even the upper 95% CI (14.5%) sat below the band.
  Benchmarks are **[VOLATILE]** — re-source them with `asOf` (`_growth-research.md` §5).
- **Don't act on tiny stages.** Report the number with its CI; refuse to act while the CI is wider than
  ±20 points (*example:* click→install 45%, n=20, CI 23–67% — lag or attribution, not a leak).
- **Store funnel = the store console's device metrics, never GA4.** GA4 `first_open` counts reinstalls,
  test tracks, sideloads and team devices (*example:* ~3–4× the console's figure), which hides the leak.
  GA4 is for behaviour and retention (D1/D7), not store installs.
- **Free before paid.** Buying traffic into a listing converting at half benchmark buys churn: fix
  screenshots → wire in-app review → publish ASO → read D1/D7 → only then a paid test.

---

## 4. Copywriting & positioning — METHODS, never uplift promises

Every framework here is a way to *structure* a decision. **None of them carries an expected
conversion lift, and none may be presented with one.** An uncited "+X%" is the failure mode this
whole pack exists to prevent.

- **AIDA (Attention → Interest → Desire → Action).** Attributed to E. St. Elmo Lewis, 1898
  (established canon, historical attribution — no primary text online). As a listing method:
  **Attention** = first screenshot + first description line; **Interest** = the next 2–3 slides
  building curiosity around the core mechanic; **Desire** = making the payoff feel personally wanted,
  not merely described; **Action** = implicit — the store's own Get/Install button is the CTA, so the
  copy's job is removing hesitation before the tap, not writing a CTA line. **[STABLE]** method.
- **PAS (Problem → Agitate → Solve).** Established direct-response craft, no single canonical
  inventor. Better suited to cold, pain-aware audiences than to a store visitor who already searched
  or browsed with intent — **AIDA is the closer default here.** **[STABLE]** method.
- **JTBD (Jobs to be Done)** — Clayton Christensen. A "job" is the progress a customer seeks *in a
  circumstance*, not a demographic. Job story: *"When [circumstance], I want to [motivation], so I
  can [expected outcome]."*
  ([source](https://www.christenseninstitute.org/theory/jobs-to-be-done/)). For a game listing this
  moves the hook off feature-listing ("100 levels!") and onto the circumstance the player is in when
  they open the store (bored commute; a low-stakes puzzle before bed). **[STABLE]** method.
- **Positioning — April Dunford, *Obviously Awesome*.** Five components worked in order, each
  depending on the last: competitive alternatives (what the player would do instead) → unique
  attributes → the value those unlock → the customer characteristics that care most about that value
  → the market category / frame of reference that makes the value obvious; an optional sixth layers
  on a relevant trend. For a listing this resolves to: *which comparison is the player actually
  making, and what wins that specific comparison?* Cite the book/concept, never a summarizer blog.
  **[STABLE]** method. This is the direct input to `positioning.differentiators` — and **every
  differentiator needs `evidence`**; the validator hard-errors without it.
- **Messaging hierarchy for a listing** — hook line → core benefit → proof/differentiator → feature
  detail → social proof — maps onto the field order both stores expose (title/subtitle → short
  description → full description → screenshots/reviews). **[STABLE, internal synthesis]** — this is
  our own application of the frameworks above to store-field order, not an externally-branded
  framework; invent no citation for it.

**Claims discipline — two failures that survive a copy edit.**

- **Retiring a claim from COPY is not retiring it from STRATEGY. [STABLE, internal synthesis]** A
  claim deleted from a store description survived in `growth-model.json` as a
  `positioning.differentiators` entry *and* in `positioning.approvedClaims`, ready to be reused the
  next time anyone wrote copy. **Retire it at the model, not only at the artifact:** drop the
  differentiator, drop the approved claim, and add it to `positioning.prohibitedClaims` (an existing
  field of `growth-model-schema.json`, described as *"claims the listing must never make"*) so it
  cannot return. The listing is downstream of the model — editing only the listing schedules the
  claim's comeback. `source`: harness growth-practice insight, `asOf`: 2026-08-04.
- **A quantitative claim below the category norm is a liability, not a neutral fact. [STABLE,
  internal synthesis]** A level, board or content count that trails the category leaders tells a
  shopper the game is short: a true fact that argues against you is not a selling point. Before
  promoting any quantitative claim, check it against the numbers the competitive set states in its
  own listings (recorded per `_growth-research.md` §2). If we look bad on the metric it is **absent
  from copy entirely** — not softened, not contextualised — and never inflated to close the gap
  (Apple 2.3.1 / Play metadata policy, §1). `source`: harness growth-practice insight,
  `asOf`: 2026-08-04.

---

## 5. Featuring & editorial [STABLE]

**Apple — Getting Featured** ([source](https://developer.apple.com/app-store/getting-featured/)).
Stated factors: user experience (cohesive, efficient, valuable), UI design, innovation, uniqueness
(a fresh take on a familiar category or a new genre), accessibility, localization quality, and
product-page quality (screenshots/previews/description plus ratings/reviews). **For games Apple adds:**
gameplay design, art and animation, controls, story/characters, replayability, sound design/music,
technical performance, overall value. **[STABLE]**

**Lead time.** Apple's two current pages differ slightly: *Getting Featured* states a **2-week
minimum** with **up to 3 months recommended**; the *Nominate your app for featuring* help page states
a **3-week minimum** (*"we recommend submitting plans as early as possible, with a minimum lead time
of 3 weeks"*). **Plan on 3 months; treat 2–3 weeks as a hard floor, not a target.** **[VOLATILE]**
`source`: both Apple pages; `asOf`: 2026-07-24. (This supersedes the "~6–8 weeks" figure circulating
in third-party ASO blogs — that number is not Apple's.)

**Nomination mechanics.** Submit via Featuring Nominations in App Store Connect (Account Holder /
Admin / App Manager / Marketing role); pick one nomination type — new content, app enhancement, or
app launch — and note that the type and related apps **cannot be changed after submission**
([source](https://developer.apple.com/help/app-store-connect/manage-featuring-nominations/nominate-your-app-for-featuring/)).
**[STABLE]**

**Google Play — Getting featured** ([source](https://play.google.com/console/about/guides/featuring/)).
Four quality pillars: **core value** (useful/fun, solves a real problem in an original way), **user
experience** (intuitive, engaging onboarding, localization + accessibility), **technical quality**
(works across supported devices including foldables/watches), **privacy & security** (permission,
location and data minimization). Apps exceeding Play's "bad behavior" (crash/ANR) threshold on
specific devices are **excluded from promotion on those devices** — the threshold percentages are not
published. A compelling store listing is explicitly named as part of what *earns* featuring, not a
side effect of it. **[STABLE, threshold value undisclosed]**

---

## 6. Visual & colour — PRINCIPLE ONLY

- **WCAG 2.1 SC 1.4.3 (Level AA):** normal text needs **≥4.5:1** contrast against its background;
  large text (≥18pt, or ≥14pt bold, or the CJK equivalent) needs **≥3:1**
  ([source](https://www.w3.org/WAI/WCAG21/Understanding/contrast-minimum.html)). This is the only
  numeric contrast rule in this pack with primary-standard authority — use it as the bar for
  caption-band and marketing-label legibility (ethos Principle 7), instead of a subjective "does it
  pop" call. **[STABLE]**
- **REJECTED folklore.** Universal colour→emotion→conversion mappings — "blue = trust", "red =
  urgency", "90% of snap judgments are based on colour alone" — are unsupported as stated: **no
  primary source exists** for the 90% figure or for any fixed colour-meaning table. The famous "red
  button beat green +21%" (HubSpot) is a same-page **contrast** effect, a red button popping against
  a mostly-green page — not evidence that red outperforms other colours anywhere else. Documented
  here only to ground the rejection: [Help Scout](https://www.helpscout.com/blog/psychology-of-color/)
  (non-official), [CXL](https://cxl.com/blog/which-color-converts-the-best/) (non-official).
  **[HYPOTHESIS — explicitly REJECTED; never encode as a rule.]**
- **What to actually encode:** contrast against the surrounding store-grid background; legibility at
  thumbnail scale (search-result size, not full-screen); category-appropriate differentiation (stand
  out from what the category already looks like) — then **A/B-test via Apple PPO or a Play listing
  experiment rather than assume**. Never state a colour choice's expected conversion delta as fact.
  **[STABLE, principle-only]** — a synthesis of the WCAG rule and the PPO mechanics in §3.

