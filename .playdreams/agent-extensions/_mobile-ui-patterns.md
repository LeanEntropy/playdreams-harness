<!-- on-demand: Jen's F2P mobile screen patterns — lobby layout, gameplay HUD, results/revive, shop and IAP, offer popups, the popup queue, daily rewards, season pass, events, badges, FTUE, settings, rewarded/interstitial ads, and the store-policy rules that bind offer and ad UI. Read when designing or auditing any of those screens. Foundations (sizes, safe areas, aspects) are in _mobile-ui.md. -->
# Mobile Game UI (Jen) — F2P screen patterns

Second file of the mobile pack (index: `_mobile-ui.md`). Sizes in this file are **pt** (convert to
canvas units with `_mobile-ui.md` §1). Tags as in the index: **[RULE]** names its source;
**[HEURISTIC]** is a portfolio convention — standardise it inside one game, then validate it
against play data. Economy and offer *content* (what to sell, prices, near-win offers) is Civi's
(`_economy-design.md`); this file is how it **looks and behaves**.

**Global rules for every screen**

- **One primary action per screen**, the largest and highest-contrast element; everything else is
  visibly secondary.
- Android back (button or edge swipe) closes the top modal, then goes back one screen; on the lobby
  it asks to quit. Never swallow it. Same on iOS: the left-edge swipe-back stays alive, so no
  gesture, drawer or overlay claims that edge outside active gameplay.
- No web-shaped controls: no hover-only affordances, no website-style nav bars or buttons, no
  reinvented switches, pickers or dialogs where the platform's own fit. A fluent platform user
  shouldn't pause anywhere ("would they trust this app?"); depart from platform behaviour only for
  a reason they'd thank you for. *Adapted from ehmo/platform-design-skills (MIT) via pbakaus/impeccable.*
- Every number the player earns or spends is visible before and after the change (count-up, fly-to
  the currency bar). Nothing is granted off-screen.
- Run `mobile-ui-check.mjs spec` on the resolved spec; check board-vs-UI overlap with
  `ui-zone-check.mjs zones`.

## 1. Lobby / home (portrait)

[HEURISTIC] Regions, measured on the **safe-area height**:

| Region | Band | Holds |
|---|---|---|
| Header | top 0–10% | Profile, currency bar, settings |
| Feature | 10–30% | Logo or event banner, progression headline |
| Content | 30–68% | World, map, character, collection — the identity of the game |
| Primary CTA | 70–85% | Level number + **Play / Continue** |
| Bottom nav | bottom ~12% | Shop, collection, quests, events, (home) |

```
┌──────────── unsafe (status / island) ────────────┐
│ [avatar]   [coin 1,250 +] [gem 40 +]         [⚙] │
│               EVENT BANNER / TITLE               │
│ [daily]                                 [offer]  │
│ [event]          world / map art        [sale]   │
│ [tasks]                                          │
│                   Level 24                       │
│               [      PLAY      ]                 │
│  [shop]  [cards]  [home]  [events]  [rewards]    │
└──────────── unsafe (gesture / home bar) ─────────┘
```

| Element | Place | Behaviour |
|---|---|---|
| Currency balances | header, right of the profile | Persistent across lobby screens; a "+" on each opens the matching shop section |
| Settings | top corner, subdued | Rare action — the hardest-to-reach spot is fine |
| Play / Continue | lower centre | Largest button on screen; level number on or just above it |
| Daily reward, events, quests | side rail (engagement side) | Timer under the icon when time-limited; badge when claimable |
| Offers, sale | opposite rail or the feature banner | Never covers Play; never the largest thing on screen |
| Shop | bottom nav | Also reachable from every "+" |

- Rails are overlays on the content band and never shrink it. **3–4 icons per rail** at 9:19.5; at
  9:16 the optional ones collapse into a "more" icon first (`_mobile-ui.md` §4 order).
- Engagement on the left, monetisation on the right is a common convention, **not a standard** —
  pick one per game and keep every entry point in a fixed slot.
- Tablet: keep the CTA column centred and capped in width; rails move inward to stay near the content.

## 2. Gameplay HUD

- Board or play-field gets the largest uninterrupted area (Godot FILL rule). HUD never overlaps the
  playable area or its touch zones.
- Top: level, goal, moves/timer, score. Bottom: boosters and power-ups (the frequent actions, in
  reach), each with count badge and a disabled state at 0 that opens the buy flow.
- Pause / settings: one top-corner button, visually quiet, full 44 pt hit area.
- Feedback lands where the action was (score pops at the match, not in the corner); the counter
  then updates.
- No popups mid-move. Offers and tutorials wait for a turn boundary or level end.

## 3. Results, revive, defeat

- **Victory:** heading and rewards centred; stars/score animate in; rewards count up and fly to
  the currency bar. **Continue** is the primary CTA in the lower band. A reward multiplier via
  rewarded ad is secondary, labelled with an ad icon and the exact reward; it never hides what was
  already earned or makes Continue ambiguous.
- **Out of moves / defeat:** show how close the player was (goal remaining) before any offer. The
  "extra moves" offer shows price or ad, the moves granted, and a clearly visible **give up** —
  same size class as a secondary button, never grey micro-text.
- **Revive** limits (once per level, rising price) are stated on the button, not discovered.

## 4. Shop and IAP

- Currency bar stays visible on top; close/back sits in the safe area, top corner.
- Sections, scrollable: featured / limited offers → currency packs (ascending price, one "best
  value" tag) → boosters / items → remove-ads / subscriptions. Pack size grows visually with price.
- Each item shows contents (icon + count), the **store-localised price string** on the buy button,
  and any bonus as "+N%" or "×N" badge. [RULE] Play: in-app prices must match the Play billing UI.
- [RULE] Apple 3.1.1: in-game currency bought via IAP may not expire; provide a **restore** mechanism
  for restorable purchases (a Restore Purchases button in settings or the shop).
- [RULE] Apple 3.1.1 and Google Play: randomised paid items (loot boxes, gacha) **disclose the odds
  of each item type before purchase**, close to the buy button (an "odds" link on the pack).
- [RULE] Apple 3.1.2(c): before a subscription, describe clearly what the player gets for the price.
- Purchase states: idle → pending (spinner, buttons locked) → success (grant animation) / failed
  (plain message, no charge implied). Never double-grant on a re-tap.

## 5. Offer popups

- Layout top to bottom: title → hero art → contents (icons + counts) → value badge → price CTA.
  Close (X) top-right of the card, ≥ 44 pt, visible on the first frame.
- A timer only when the offer genuinely expires; the strike-through "was" price only when it was
  really sold at that price ([RULE] Apple 2.3.1(a): no false price; 3.1.2: bait-and-switch is removed).
- The real price is the most legible text on the card — no hierarchy that hides it.
- Uses the CARD rule: ~85–92% of the safe width on phones, capped (~420–480 pt) on tablets
  [HEURISTIC]; scrim behind it.

## 6. The popup queue

- One modal at a time. Queue the rest with a priority: **earned rewards > progression / unlocks >
  events > offers**.
- [HEURISTIC] At most one unsolicited offer on lobby entry per session; none after a defeat streak.
- Tap outside closes non-critical popups; reward popups need an explicit Claim.
- Scrim 50–70% black; the card enters with a short scale/fade (≤ 250 ms) and respects reduce motion.

## 7. Daily rewards and login calendar

- 7-day grid or track; day 7 visibly bigger. States: **claimed** (tick + dimmed), **claimable**
  (glow + badge), **locked** (future, lock icon), **missed** (cross) — icon and text, not tint alone.
- **Claim** sits next to, or on, the current day. The streak-reset rule is written on the screen.
- Auto-open once per day on first lobby entry, through the popup queue.

## 8. Season / battle pass

- Two parallel reward tracks (free, premium) along a scrollable tier axis — horizontal in landscape,
  vertical in portrait; the current tier is auto-scrolled into view.
- Header: season name, time left, tier and XP bar, the premium purchase CTA. Premium rewards on an
  un-bought pass show a lock but stay readable (the preview is the sell).
- "Claim all" once more than one reward is pending. Tier-skip purchases show the exact tiers gained.

## 9. Events and LiveOps

- Entry point on a rail: event icon + timer + badge when there is something to do.
- Event screen: goal, progress track with milestone rewards, time left in the player's locale, the
  rules behind an "i". Ended events show results and claimable leftovers, never vanish with unclaimed
  rewards.

## 10. Notification badges

- Red dot = something actionable waiting; number badge = a count ("9+" cap). Badge the entry point,
  then the tab, then the item, and clear each level when its content is seen or claimed.
- Do not badge offers to bait taps [HEURISTIC]; a badge that never clears trains players to ignore all.

## 11. FTUE / onboarding

- Play first: the first level starts within seconds; teach by doing, one instruction at a time,
  with a hand pointer and a spotlight mask that blocks everything except the taught target.
- Progressive disclosure: shop, events, rails and currencies appear when progression unlocks them,
  each with a one-time spotlight. A new player's lobby is mostly Play.
- Text minimal and readable at the 14 pt floor; tutorial copy is translated text, never baked art.
- Returning players and reinstalls can skip.

**First launch with legal acceptance + ad consent — order and mechanics** (universal, any game with
ads; from one publisher's house clickwrap, the ordering decided on one shipped title).
- [RULE] Google Play requires a privacy-policy link in the listing **and** in the app. It does not
  require a Terms of Service or a first-launch acceptance screen; a blocking clickwrap is a
  publisher business/legal call. Without one, put the legal links in Settings and add no interrupt.
- [HEURISTIC] With a clickwrap, first launch runs: **game welcome/clickwrap → consent form (UMP) →
  lobby → Play.** The player meets the game before any SDK dialog. Consent starts only on Continue;
  ads and analytics initialise only inside the consent callback, never before or during the popup.
  Later launches: consent at startup, no popup.
- The popup blocks: no close, no X, no decline; Android Back does nothing. The lobby stays behind a
  blocking scrim until consent finishes (or errors, or was not needed), with a timeout so a hung SDK
  never strands the player.
- Record acceptance **only on Continue** — a versioned key plus a UTC timestamp. A link tap,
  backgrounding or a kill records nothing. Bump the key version on a material terms change. An
  implicit "by playing you accept" line is not acceptance: drop it, don't migrate it.
- Gate on a **sticky "consent flow finished" flag**, set in the consent callback whether or not it
  errored. "Ads initialised" is the wrong signal: it never fires when consent denies ads or the SDK
  fails.

## 12. Settings

- Large toggles: music, sound, haptics; language; notifications; text/UI scale and reduce motion
  (`_mobile-ui.md` §7); privacy and consent (ATT on iOS, the consent form where required); support;
  **Restore Purchases**; account / cloud save; credits — required whenever a CC BY asset ships
  (`_mobile-ui-resources.md`).
- Privacy Policy (and Terms, if any) stay reachable after the first launch. A **Privacy options** row
  shows only while the consent SDK reports it is required, re-checked every time Settings opens —
  **including after a Remove Ads purchase** (removing ads does not remove the consent requirement).
  Hide it only when no ad SDK is present. Never a dead button.

## 13. Ads UI

- Rewarded ads are opt-in buttons that show the ad icon and the exact reward ("▶ +50 coins").
- [RULE] Apple 2.5.18: interstitials and other blocking ads must say they are ads, must not trick
  users into tapping, and need a visible close/skip button large enough to hit.
- [RULE] Google Play Ads policy: no interstitials that appear unexpectedly or at the start of a
  level; full-screen interstitials must be closeable after 15 seconds; ads must not imitate the app's
  own UI. Rewarded ads the player opts into are exempt from the interruption rules.
- Place interstitials at natural breaks (after the results screen), never between Play and the level.

## 14. Loading, connection and empty states

- Loading over 1 s shows progress and a tip; over ~5 s, a cancel or retry. Offline: say what still
  works; never show a shop that silently fails.
- Empty states (no friends, no mail) say what fills them and offer the action.
