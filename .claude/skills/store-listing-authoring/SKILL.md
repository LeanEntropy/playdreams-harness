---
name: store-listing-authoring
description: Dani authors the per-locale store listing metadata a mobile release needs in the fastlane tree, straight from the GDD and pillars, validated against the store specs. Run before publishing or updating a Play/App Store listing ("write the store listing", "prep the Play listing"), or when publish-to-mobile-store finds no authored metadata.
globs: ["docs/GDD.md", "docs/features/**", ".playdreams/var/state/game-pillars.json", "fastlane/metadata/**", ".playdreams/var/dani/listing-notes.md"]
---
<!-- GENERATED from .playdreams/skills/store-listing-authoring/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Store Listing Authoring (Dani)

Author the **listing text** a mobile release needs — the fastlane per-store metadata tree (Play +
Apple, en-US in P1) — straight from the GDD and pillars, every claim traced, every field within its
store budget. **Read `GROWTH_ETHOS.md` first** — truth is the moat, hook first, per-store fit. A
**NON-BLOCKING offer**: the store pipeline's `validate` is the only hard gate; this is the pass that
makes it green on the text side.

## Flow

1. **Preconditions.** `docs/GDD.md` exists (the copy's source of truth). `scope-state.targets`
   includes `android` and/or `ios` — a web-only project has no store listing to author, so **decline**
   (listing is mobile-only by construction).
2. **Phase 1 — competitor scan (proactive, P1).** Before writing copy, study the **top-of-category
   MOBILE app listings** — the mobile store page, NOT the PC / "Play Games on PC" page. Learn the
   title/short/full-description structure, the ASO keyword cluster, the screenshot storyboard, and the
   icon conventions the category rewards, then feed all four into the copy and the storyboard.
   Structure and convention only — never a copied claim, never a competitor named in the listing
   (GROWTH_ETHOS Automatic Failures).
3. **Inline positioning (lightweight — R1).** Read `docs/GDD.md` + `game-pillars.json` +
   `docs/features/*.md`; write `.playdreams/var/dani/listing-notes.md` — the audience, the one-line
   hook, the approved claims **each with its trace** (GDD §/feature file/shipped), and the prohibited
   claims. Working notes, Dani-only, no schema — but every row under `## Approved claims` cites
   `GDD §<section>`, `docs/features/<file>.md`, `feature: <ID>` or a decision id (`D-<n>`), and
   `growth-validate` warns on an uncited row. Optionally pull a genre id via the
   `pd-game-design-knowledge` MCP for category wording (report Direct/Partial/None per the MCP rules if
   invoked).
4. **Scaffold if needed.** `node .playdreams/scripts/store-deploy.mjs init --store play|apple` when no
   `fastlane/` exists (runs at the **repo root** — `--project` defaults to cwd, never under
   `gameDir`).
5. **Author en-US text** into the per-store trees — **they differ; never copy between stores**:
   - **Play:** `fastlane/metadata/android/en-US/{title,short_description,full_description}.txt` +
     `changelogs/<versionCode>.txt`.
   - **Apple:** `fastlane/metadata/en-US/{name,subtitle,description,keywords,promotional_text,
     release_notes,support_url,marketing_url,privacy_url}.txt`.

   Live char budgets from `.playdreams/store-specs/*.json` — never memorized numbers. What's-new is
   drawn from `.playdreams/var/tracking/milestones.jsonl` + `docs/features/*.md`, filtered to
   player-facing changes; git history is supporting evidence only.
6. **Validate.** `node .playdreams/scripts/store-deploy.mjs validate --store <s> --release
   <new|update>` — the **text items must be green**, `storeClaims` included. Image slots may still be
   missing → that is `store-image-production`'s pass, not a failure here.
   **Claims are code-checked** (`store-claims.mjs`): write features as bullet lines in the long
   description, each naming a GDD feature in the GDD's own words. An unmatched bullet blocks with its
   `file:line`; fix it one way — the game ships it under another name → ask Civi (via `nextSteps`) for
   an `**Aliases:** <phrase>` line in that feature doc; the phrase is generic marketing → add it to
   `.playdreams/var/dani/claim-allowlist.txt`; otherwise → remove the claim. Never reword a claim just
   to slip past the matcher.
7. **Review — the Listing Scorecard (GROWTH_ETHOS).** Present the scorecard read (hook clarity, claim
   truthfulness, char budgets, screenshot order, keyword sanity, per-store fit) conversationally;
   revise on feedback. STOP for the director's read — an OFFER, never a block.
   **Publish companion page `growth-listing`** (Dani owns `growth-*`, `author: "dani"`; **no
   `--notify`** — it lands quietly in "Needs your attention"): the Listing Scorecard verdict scored
   category by category (hook clarity 0–3, claim truthfulness pass/fail, char budgets pass/fail,
   screenshot narrative order, keyword sanity, per-store fit) with the exact next revision when it
   fails, the authored per-store fields (each with its char count against the live spec budget), and
   the `store-deploy.mjs validate` result — text items green, image slots noted as
   `store-image-production`'s pass. Author with `companion-page.mjs writePage`, then build the site
   with `node .playdreams/scripts/render-companion-site.mjs`. NON-BLOCKING — an offer;
   `store-deploy.mjs validate` stays the only blocking check.

## Guardrails

- **Truth is the moat.** Every claim traces to `listing-notes.md`'s approved list; an untraceable
  claim fails the whole listing (GROWTH_ETHOS Automatic Failures).
- **Monetization declarations trace too.** Contains-ads / IAP / Data-Safety declarations are public
  claims — they must trace to Civi's GDD and the monetization design decisions (`economy-model.json` /
  the GDD monetization section), exactly like any other claim. Never declare a monetization surface the
  design doesn't include.
- **Single-writer.** `fastlane/**` is Dani's; never touch game code or Jen's `art/` outside
  `art/marketing/`. Cross-track changes go out as `nextSteps`.
- **The existing pipeline is unchanged.** The `bundle`/`upload` tiers and the first-submission
  STOP-and-ask (`_store-deployment.md`) stay exactly as they are — this skill only authors the text.
