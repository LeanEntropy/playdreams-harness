<!-- on-demand: Civi's economy/monetization doctrine. Read before authoring or reviewing economy-model.json (the economy-model-generation skill). Genre NUMBERS stay in the genre guides (pd-game-design-knowledge MCP) — this pack is doctrine + an index into them. -->
# Economy & Monetization Design (Civi)

The economy artifact is `.playdreams/var/state/economy-model.json` (Civi single-writes it; schema
`.playdreams/ui-schemas/economy-model-schema.json`). The loop: author the model → `node
.playdreams/scripts/economy-review.mjs --export` (validate → simulate → CSV bundle + Companion page) → tune.
The verdicts are ADVISORY — findings, never a gate.
Optional: the `kpi-dashboard` skill publishes this verdict (with Dani's growth read) as one shareable claude.ai page — a snapshot, never a gate.

## The organizing lens: economy & balancing = incentive design

Every feature exists to incentivize a target behaviour — design the "why" first, then the mechanics.

- **Two framings:** **gain** ("do X to get more Y") and **loss** ("do / don't do X to avoid losing
  Y" — loss-aversion).
- **Two strengths:** **soft** (raises the *statistical* chance of the behaviour without forcing it
  or making the player feel bad — a nudge) and **hard** (no alternative — you MUST watch the ad to
  revive).
- **Two KPIs:** nearly every F2P feature and its balancing ladders up to **Retention (primary)**
  and **Monetization** (convert non-payers to payers, raise purchase frequency, raise total spend).

State a feature's incentive (behaviour + framing + strength + KPI) before its numbers. The KB makes
this first-class (`intent` on every feature entry), and the composer's report audits the composed
model's incentive mix — retention/monetization lever balance, gain vs loss, soft vs hard,
design-gap flags — not just its solvency.

### Composing from the KB

When genre + features are known, don't author from zero — compose:
`node .playdreams/scripts/economy-compose.mjs compose --genre <taxonomy-genre-id> --features <ids>`
builds an incentive-audited model from the economy KB (`.playdreams/economy-kb/`). The genre presets
(step 0 of the worked example below) are GENERATED from that same KB — edit the KB, never the
presets. When a game grows a new feature mid-flight, `add-feature` proposes the incremental delta
instead of recomposing.

**Market context.** `.playdreams/economy-kb/market-context-2026.json` (advisory, not loaded by the
composer) carries the 2026 ad-vs-IAP split by market, genre ad economics and revenue-mix archetypes —
read it when picking `channelLean` and target markets. It is a dated baseline: for current figures
call `civcharts_get` first, then search the web; cite what you fetched (source + date).

## F2P economy design

- **Dual currency doctrine.** Soft currency (earned, abundant, inflates) + hard currency (scarce,
  bought, stable). One currency doing both jobs can't price both progress and monetization.
- **Faucet/drain taxonomy.** Faucets: win rewards, daily/session bonuses, rewarded ads, pity drops,
  IAP grants. Drains: consumables/boosters, retries, progression gates, upgrades, cosmetics, energy.
  Every faucet and drain subscribes to ONE event (`day`, `session_start`, `minute_active`,
  `level_attempt`, `level_complete`, `level_fail`, `tier_advance`) — genre-agnostic, never game nouns.
- **Source/sink balance.** Target modest soft-currency surplus early (learning + generosity), near
  parity mid-game, slight deficit at the spend-pressure tiers. A currency whose end-of-horizon
  balance dwarfs its biggest price has meaningless sinks — the sim flags it `inflationary`.
- **Every currency needs a terminal sink** — a repeatable, never-exhausted drain (retries,
  consumables, cosmetics). Without one, late-game balances explode and prices stop mattering.
- Energy systems = a currency with a `day`/`session_start` regen faucet; gacha = a drain plus a
  probabilistic faucet; idle accrual coarsely via `day`.
- **Cap-relief curve.** Energy/lives caps step up per progression rank (illustrative: a small starting
  cap growing roughly tenfold over the rank ladder); time-to-first-cap-bind (illustratively on the
  order of an hour in mid-core) is a DESIGNED number — the moment monetization
  pressure begins. Pick it, don't discover it.
- **Gacha-table doctrine.** Reward tables are rank-gated — the same box pays from a better table as
  rank rises, so EV rises with progression. A pity timer bounds the geometric tail (worst case is
  the pity, not the EV); the hard-currency box skips the low tiers (pay-to-skip); disclose the odds.

## Progression pacing

- Model tiers as difficulty bands: `upTo`, `winRate`, `minutesPerAttempt`. Harder tiers mean more
  retries, which means more drain pressure — difficulty IS an economic lever.
- Grind walls: expected active minutes to the next tier beyond `grindWallMinutes` fires `grind-wall`.
  Some grind is retention; a wall the player can see past is a session goal, one they can't is churn.
- A required gate (`tier_advance` drain, `optional: false`) a no-IAP segment can never afford from
  faucet income fires `paywall` — a design smell, not a strategy (see bands below).

## Monetization surfaces

- **IAP catalog anchoring:** starter (~$2.99, high value-per-dollar, converts), value (~$9.99, the
  default), mega (~$49.99, the anchor that makes value look cheap). Grant hard currency, price soft
  progress in it.
- **Rewarded ads** are a faucet with `rewardedAd: true`, a `capPerDay`, and per-segment `adoption` —
  F2P adopts most (it IS their monetization), payers least. eCPM bands live in the genre guides.
- **Offer timing:** the sim's spend-pressure points (an optional drain skipped because unaffordable)
  are exactly where a contextual offer belongs. Read `results/spend-pressure.csv`.
- **One-time packs** (`oneTime: true` — a full-game unlock, a remove-ads SKU) are bought at most
  once per payer; the sim spreads the purchase over the conversion curve propensityPerDay implies
  (cumulative 1-(1-p)^d), never re-buys on a gate. A one-time pack with empty `grants` is a content
  unlock: the channel audit counts it as a real IAP spine, so a premium game is not a mismatch.
- **Remove Ads removes the interruptions, not the opt-in.** Default scope (universal, ads + IAP):
  the SKU suppresses interstitials (and banners, if any); **rewarded video stays available to the
  buyer**. Rewarded is opt-in recovery when boosters or revives run out — removing it takes a path
  away from the customer who paid and leaves the non-payer with more ways to keep playing. Enforce it
  structurally: two predicates (`interstitialsEnabled` reads the entitlement, `rewardedEnabled` never
  does), never one shared "ads enabled" flag, plus a test pinning both halves. Store copy says the
  same scope ("removes the ads between levels"). Consent still gates both ad types.
- **Revive without a currency** (casual puzzle; calm/premium-tone or direct-IAP games with no
  wallet). Revive is a **counted assist**, not a price: a small free token grant (*example:* 3) spends
  one token for an instant, ad-free revive; at 0 the button falls back to an **opt-in rewarded ad**; a
  second option trades banked assists (*example:* 4 hints, disabled until the player holds 4). The
  revive IAP **tops up the token counter**, like a booster bundle. The first defeats cost nothing,
  the ad arrives only after the grace, and banking hints becomes a skill lever. Contrast: the
  IAP-first near-win "sell more moves" pattern below needs a currency; pick by channel.
- Sessions-to-first-purchase ≈ sessionsPerDay ÷ propensityPerDay — sanity-check it against the
  genre's conversion window (days, not minutes).
- **Off-store D2C is the blind spot: `iapCatalog` and `monetization.ltvBasis` describe STORE IAP
  ONLY.** Mature casual economies increasingly bank a large share of real spend in a direct-to-
  consumer web shop — Dice Dreams has run **>50% of US revenue through D2C since early 2026**, with
  MONOPOLY GO! and Coin Master showing the same shift behind declining store IAP (AppMagic *Casual
  Games Report H1 2026*, accessed 2026-07-27). Two consequences: treating IAP as total spend
  **understates** a mature economy's revenue and its payer depth, and store-scraped competitive
  revenue **undercounts the leaders** in those genres — so a benchmark taken off a store estimate is
  a floor, not a level. A D2C shop is its own channel (own pricing, own margin, own funnel); model it
  as one, or say the model is store-only. This is a dated POINTER for the research pass, not a
  constant — the share is per-title and moving; stamp whatever you find with `source` + `asOf`.

## Ads vs IAP: two audiences, forked design

- **Ads and IAP monetize DIFFERENT, largely non-overlapping audiences.** Ad-watchers tolerate ads
  and rarely convert to IAP; payers dislike ads. **Rewarded ads are opt-in — like IAP — so they
  bridge both audiences**: the one ad format payers also accept (the per-segment `adoption` curve
  above IS this split, in data). One design can't optimize both channels, so casual/puzzle **forks
  level + economy design by target channel** — declare the channel in the GDD; the level-design
  side lives in the genre guides (match-3 guide, Monetization Framework).
- **Ads-first:** easy, short levels → players pass fast → more levels/minute → more
  interstitials/minute → more ad revenue. Simple strategy; the economy stays shallow —
  `interstitialPerSession` and eCPM carry the model.
- **IAP-first:** sequence easy→medium levels into a HARD **near-win** level tuned so the player
  runs out of moves only a few short of winning, then sell **more moves** (commonly 5 moves for
  soft currency OR 3 moves for a rewarded ad; numbers vary) — sunk cost + loss aversion exactly
  where they bite hardest (the `retry` KB feature's intent). **~70-80% of an IAP-first puzzle
  game's revenue comes from these hard near-win levels.**
- **Habituate then starve.** Tune soft currency so buying "more moves" feels normal and fun early
  (generous faucets), then let it accrue slowly and run out — the starve funnels the player to IAP
  for currency. This is the source/sink doctrine with a monetization arrow on it: surplus early,
  deficit exactly at the spend-pressure tiers. Like the cap-relief curve's time-to-first-cap-bind,
  the first near-win wall and the starve point are DESIGNED numbers — pick them, don't discover
  them.
- **The balance IS the hard part** — level sequence, more-moves counts, soft-currency faucet/drain
  are found by reading analytics + constant A/B testing, never authored once. Balancing differently
  per player segment is fine as long as players can't tell (industry standard is pre-tested seed
  selection, never live RNG rigging — match-3 difficulty guide).

### Modeling the fork (turning the machinery on)

The fork above is MODELED, not just prose — three declarations engage it, all fail-closed
(undeclared = off, never guessed from genre):

- **`progression.levelModel`** — `"moves"` turns on the near-win continue modeling in the day
  loop; absent means every moves-specific mechanic contributes nothing. Compose resolves it via
  `--level-model` or the genre map (match-3 IS moves-limited).
- **`monetization.channel`** — `"ads-first" | "iap-first" | "hybrid"`: the GDD channel fork as
  data (`--channel` at compose; always a project choice, never a KB default). Read by the audit
  only; the day loop ignores it.
- **`progression.tiers[i].nearWinRate`** — the designed near-win wall, per tier: the share of that
  tier's fails landing at the near-win moment. Place it on the spike tiers (onboarding 0, spike
  0.3–0.6) — the continue offer only fires where it's > 0.

### `monetization.ltvBasis` — what the modeled LTV already has taken out of it

The one field in this model Dani's growth layer reads. It declares **whether the LTV this model
produces still contains the storefront's cut**:

| Value | Meaning | `netRevenueShare` haircut |
|---|---|---|
| `gross` | pre-store-cut — the ~30% is still in the number | **applied** |
| `netOfStore` | the store cut is already removed | **not applied** |
| `contributionMargin` | store cut AND variable costs already removed | **not applied** |

Pick by asking one question: *are the `iapCatalog` prices what the player pays, or what we bank?*
An `iapCatalog` priced at store prices ($2.99 / $9.99 / $49.99) is **`gross`** — the ordinary case,
and the right default. Only a model whose prices were already net-adjusted is `netOfStore` /
`contributionMargin`.

Getting it wrong is not cosmetic: `growth-review.mjs` applies the growth model's `netRevenueShare`
haircut **only** to `gross`. Labelling an already-net model `gross` **double-discounts the LTV by the
store cut (~30%)** and reports a UA verdict worse than the truth; labelling a gross model net skips
the cut and overstates ROAS. The field is **OPTIONAL and fail-closed** — absent (or outside the enum)
means the growth verdict stays `unmeasured` with its reason, which is correct behaviour, not a bug.
Declare it when a UA read is wanted; Dani asks for it via `nextSteps` and never writes this model.

Read the results in three places: per-segment **`firstPressureDay`** (the MODELED starve point —
compare it to the designed one; a mismatch means the faucet curve is wrong, not the doctrine);
**`capLossPerDay`** (faucet income discarded at a currency's `max` — generosity the player never
feels; tune the cap-relief curve, not the faucet); and the **channel audit** in the compose report
(genre-aware: it flags forced interstitials on an iap-first economy or a declared channel the
model contradicts, but never a genre's inherent lean — rewarded-only ads are a legitimate
ads-first spine).

## Retention levers

- Daily loops (daily bonus on `day`), streaks, comeback hooks; energy paces sessions.
- Declared D1/D7/D30 baseline (classic shape ~40/20/10) interpolates to daily survival; friction
  days (grind ×0.97, starved ×0.90 — editable) depress it. Output is ALWAYS "assumption-modeled
  retention" — never a forecast; use it to compare tunings, not to promise numbers.

## Segment curves

- Default split: F2P ~95%, minnow ~3%, dolphin ~1.5%, whale ~0.5% — tune per genre (casino/mid-core
  skew heavier-spending). Whales play more sessions, longer, with higher propensity; revenue is
  whale-concentrated, so model all four even when F2P dominates the count.
- LTV output is "modeled relative LTV under declared assumptions" — the SHAPE across segments is
  the signal (is the whale lane even worth its content?), never an absolute dollar claim.

## Genre benchmark index (numbers live in the guides — pull, don't invent)

Query the `pd-game-design-knowledge` MCP (`search_genres` → `get_game_design_guide`) and stamp what you
take as `genre-guide`:

- **Hyper-casual guide:** CPI $0.10–0.50 · D1 35–45% · ARPDAU $0.05–0.15 · LTV $0.30–1.50 (ad-led).
- **Slots/casino guides:** RTP 95–97% · hit rate 25–35% · session cadence + payer curves.
- **Match-3 / puzzle guides:** booster pricing, lives/energy pacing, difficulty-ramp economics,
  the ads-first vs IAP-first channel fork (level-design side).
- **Card/board guides:** collection pacing, pity timers, gacha odds shapes.

Report the MCP match (Direct/Partial/None) per the MCP rules; a None means you are inventing the
number — label it `assumption`.

## Provenance discipline (the epistemology layer)

- Every benchmark-class number (cadence, shares, winRates, adoption, propensity, eCPMs, churn
  baseline) carries `source`: `genre-guide` when pulled from a guide, `assumption` when invented,
  `direct` ONLY for measured data (phase-2 probes). Bare numbers default to `assumption` and warn.
- Prefer sourced numbers. **A high `assumption` count in the verdict's provenance summary is itself
  a review finding** — flag it on the Companion page, don't bury it.

## Threshold tuning by genre (the advisory knobs)

Defaults: `starvedDays 2` · `inflationMultiple 20` · `grindWallMinutes 240`. Suggested ranges:

| Genre family | starvedDays | inflationMultiple | grindWallMinutes |
|---|---|---|---|
| Hyper-casual / arcade | 1 | 10–15 | 60–120 |
| Casual puzzle (match-3, mahjong) | 2 | 15–25 | 180–300 |
| Casino / slots | 1–2 | 30–50 (big-win variance) | n/a-ish (raise high) |
| Mid-core / RPG-lite | 2–3 | 20–30 | 300–600 |
| Idle / incremental | 3+ | 50+ (growth is the genre) | 600+ |

Knobs are advisory and per-project — set them in the model (`thresholds`, `churn.grindWallMinutes`),
note WHY in the GDD when you deviate.

## Healthy vs predatory (the sim reports, this doctrine judges)

- `paywall` on an F2P segment = design smell. F2P must have a complete (slower) path; payers buy
  TIME, not access.
- Gacha/loot odds: disclose them (many stores require it); pity timers cap worst-case spend.
- Spend pressure should INVITE, never extort: a skippable booster is pressure; an unwinnable level
  that sells the win is not.
- Kid-facing audience: no dark-pattern timers, no social-pressure spend, tighten caps hard.
- Watch blended spend-per-day vs the genre's ARPDAU band — far above it with starved/paywall
  findings means the model monetizes frustration.

## How to fill economy-model.json from a GDD (worked example)

0. **Start from a genre preset when one fits** — `node .playdreams/scripts/economy-preset.mjs list`
   → `apply --genre <id>` seeds a complete, solvent, genre-guide-sourced baseline
   (hyper-casual / casual-puzzle / casino-slots / midcore-rpg / idle-incremental) to tune with the
   steps below instead of authoring from zero. **`premium-demo`** is a business model, not a genre
   (free demo + one-time full-game unlock): apply it by bare id; every number in it is `assumption`
   — source them before trusting the read.

**The bridge from `docs/balancing.csv` (one owner per value, no duplication).** The GDD holds systems,
not values, so a game's tuned numbers land first in the committed `docs/balancing.csv` — including the
`system=economy` rows (currencies, prices, faucet/drain amounts) that the GDD names before an economy
model exists. When you build the economy model, **read the `system=economy` rows of `balancing.csv` as
seed** for currencies/faucets/drains, then author `economy-model.json`. **From that point on
`economy-model.json` (edited via its CSV bundle) owns the economy numbers** — the sheet's economy rows
have handed off. Retire them: leave a single pointer row (e.g.
`economy,_owned_by,economy-model.json,,string,economy values now live in economy-model.json`) rather
than a competing copy that would drift. `balancing.csv` stays the permanent home for every **non-economy**
parameter; it never becomes a parallel economy sim. This keeps exactly one owner per value at every
stage. **ADVISORY, never a gate.**
1. **Currencies** from the GDD's resource nouns → soft/hard + starting balances.
2. **Faucets** from every "player earns X when Y" → map Y onto the event algebra.
3. **Drains** from every price in the GDD (boosters, retries, gates) → `optional` true unless
   progression-required.
4. **Progression** from the difficulty curve → tiers with `upTo`/`winRate`/`minutesPerAttempt`
   (winRates from the guide → `genre-guide`).
5. **Segments + monetization** from the guide's genre defaults; catalog anchored small/mid/large.
6. **Churn + thresholds** from the guide's retention bands + the table above.
7. Run `economy-review.mjs --export`, read verdict + sensitivity + provenance, tune, publish the Companion
   page (`design-economy`), stamp.

**Monte-Carlo distribution.** `economy-review.mjs` runs one deterministic pass by default. Add
`--runs N --seed S` on `node .playdreams/scripts/solvency-sim.mjs` to get a distribution instead of a
single trajectory — use it when a verdict sits near a threshold and you need to know how often it
flips, not just where the mean lands.

**Google Sheets round-trip.** The CSV bundle in `docs/economy/csv/` is the interchange format; the
**`economy-sheets-sync` skill** over `economy-sheets.mjs` pushes it to Drive as native Sheets, lets
the designer edit there, and pulls the edits back through the keyed importer (`--dry-run` preview,
`--apply` to land). **MAIN SESSION ONLY** — it drives the claude.ai Google Drive MCP, which
subagents and scripts never have. The JSON stays canonical.

Example: a match-3 GDD says "win pays 50 coins, booster costs 80, gate every 20 levels at 600" →
faucet `win-reward` (50/`level_complete`), drain `booster` (80/`level_attempt`, p≈0.35, optional),
drain `gate` (600/`tier_advance`, required), tiers at the difficulty ramp, segments/eCPMs from the
match-3 guide — then let the sim tell you which segment starves on day 9.
