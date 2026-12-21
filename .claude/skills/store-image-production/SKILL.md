---
name: store-image-production
description: Dani produces the store images herself — engine screenshots at exact store dimensions plus a generated app icon and feature graphic — into the fastlane tree the store pipeline validates. Run after (or alongside) store-listing-authoring, or when validate blocks on missing images.
globs: ["fastlane/**", "art/marketing/**", ".playdreams/var/dani/shot-list.json"]
---
<!-- GENERATED from .playdreams/skills/store-image-production/SKILL.md -- do not edit here; run `node .playdreams/scripts/projection-build.mjs` after editing the canonical. -->


# Store Image Production (Dani)

Produce the **store images** a mobile release needs — real engine screenshots at the exact store
pixel dimensions, a generated app icon and Play feature graphic — normalized (no-alpha, exact dims)
and placed into the fastlane tree the store pipeline validates. **Read `GROWTH_ETHOS.md` first** —
genuine imagery, hook first. A **NON-BLOCKING offer**: the pipeline's `validate` is the only hard
check; this pass makes it green on the image side. Runs after or alongside `store-listing-authoring`.

## Flow

1. **Preconditions.** Engine is **Godot** (the P1 capture backend) — otherwise decline and name the
   manual path (device/simulator captures dropped into the fastlane tree by hand). `fastlane/` is
   scaffolded (`store-listing-authoring` step 3, or `store-deploy.mjs init`).
2. **Shot list — curate the CONTENT, not just the count.** Author `.playdreams/var/dani/shot-list.json`
   — 2–8 shots, each `scene` + `label` + `afterFrames` + one `benefit`, **ordered hook-first**
   (GROWTH_ETHOS: the first slide carries the strongest install reason; no debug UI;
   deliberately-constructed states). Pick **visually varied, interesting** game states — different board
   silhouettes/layouts, a clear win/combo moment, plus the **hero/title screen**. **AVOID** tutorial,
   options/settings, and theme/sub-panel screens — they show no gameplay and read as filler. Internal
   artifact — Dani's own capture plan, not a Jen handoff.
3. **Screenshots — real renders only.** `node .playdreams/scripts/marketing-shots.mjs plan --store
   <s>` → review the resolved dims → `capture --store <s>` (drives `run-capture.mjs --width/--height
   --store-dims`; a clamped, canvas-pinned or mis-sized render **fails loudly** as `wrong-size`). No synthetic frames, no scaling —
   Apple's genuine-capture rule; the runner's pixel floor + dim check enforce the honesty. A **tasteful,
   representative colour-lift** (a touch more saturation/contrast so the shot pops in the store grid) is
   fine — but only to **enhance appeal, never to misrepresent**: the shot must still be what the player
   sees in-game.
4. **Marketing band (optional, high-impact).** Composite a bold, screen-wide caption band onto the
   captures — dependency-free, via a discovered headless Chrome/Edge/Chromium (`bake`). The band is
   **marketing ART that CONTRASTS with the game** (a bold band colour + typically gold gradient text) —
   **never palette-match** the game; contrast is what makes it pop. Procedure:
   - **Bake 1–2 bold SAMPLES first, get approval, THEN the set.** `marketing-shots.mjs bake --sample
     --store <s> [--text "HEADLINE"]` emits **option A** and **option B** (two contrasting presets) to
     `…/dani/marketing/samples/` **without touching the set** — show both, let the human pick.
   - **Then the full set:** `bake --store <s>` bands every raw capture, caption per shot from the
     shot-list `benefit` (or a `--manifest labels.json` mapping shot id → text). Band inputs (bold
     defaults, all optional): `--band-color #hex --band-color2 #hex --text-color #hex --text-color2 #hex
     --position top|bottom --wave --font path.ttf`.
   - Bakes write a **parallel** `…/dani/marketing/<store>/<slot>/` tree — the **raw captures are never
     overwritten**; `place` then prefers a baked frame over its raw source. If no headless browser is
     found the command fails with an actionable hint (install Chrome/Edge, `npx playwright install
     chromium`, or set `HARNESS_CHROME_BIN` in the root `.env`).
   - **Exact text beyond the band** (a price, a legal line, a localized CTA card): render it with
     the `text-overlay` skill at the slot's exact size and composite it; never ask an image model
     to paint text that must read verbatim.
   - **Preserve-first prompts.** When a generated composite is built around a real screenshot, the
     logo or exact wording, the prompt lists what must NOT change FIRST (screenshot content, logo,
     exact text), then what may change (background, lighting, framing). Exact wording is never
     painted by the model — it goes through `text-overlay`. Reject any output where a preserved
     element drifted (altered gameplay, redrawn logo, changed letters); don't ship it retouched.
5. **Icon + feature graphic.** Make the masters with `node .playdreams/scripts/art-gen.mjs generate
   --subject icon --prompt "…" --size 1024x1024 --background opaque --out art/marketing/icon-master.png`
   (use `1536x1024` for the feature graphic; the art direction is pinned automatically), or use
   existing game art. The run is recorded and the studio page is optional. A job above the approval
   threshold answers `APPROVAL_REQUIRED`: ask the human (`_art-studio.md` § Cost and approvals).
   **Generate the ICON on `--backend openai` (gpt-image), NOT google/gemini** — gemini bakes a
   rounded "sticker" mask (transparent corners) + lossy JPG, which fails the store's full-bleed no-alpha
   requirement; gpt-image yields a clean edge-to-edge PNG (jen-generate warns on the wrong pairing).
   Respect the **art-source choice**; you never approve the spend yourself.
   `marketing-shots.mjs derive` produces the exact store files (icon → 512×512; feature graphic →
   1024×500, flattened to no-alpha RGB) and **rejects a non-full-bleed icon** (`icon_not_full_bleed` —
   transparent/rounded corners) at the door: the store applies its own rounding, so the source must be a
   **square, edge-to-edge** image.
6. **Android launcher icon — a DIFFERENT geometry from the store icon.** The Play 512, the legacy
   pre-adaptive launcher icon and the entire iOS set stay **full-bleed**. The two adaptive slots do
   **not**: Android composites only the inner **72 dp of a 108 dp canvas**, so a full-bleed master in
   `adaptive_foreground` is cropped to its central 66.67% and scaled ~1.5× on device — which the Tier 0
   manifest gate and Tier 0.5 package audit cannot see (correct PNGs, correctly packaged). Build the
   layers rather than hand-placing them, and verify through the real pipeline:
   ```bash
   node .playdreams/scripts/marketing-shots.mjs adaptive build --icon art/marketing/icon-master.png
   node .playdreams/scripts/marketing-shots.mjs adaptive check --foreground <fg> --background <bg> \
     [--monochrome <mono>] --icon art/marketing/icon-master.png
   ```
   `build` scales the approved master to exactly fill the viewport (288×288 on 432×432) and fills the
   background with **one flat solid colour** sampled from the artwork's ground (`--bg-color #hex` to
   override) — never bled edge pixels, which smear on device. `check` exits 1 on the byte-identical
   foreground/background signature, a viewport overflow or underfill, a non-flat background, a
   coloured monochrome layer, or a foreground that is not the approved master merely scaled. Geometry,
   sources and the slot matrix: `_art-direction.md` "Android adaptive icons".
7. **Tablet slots (optional).** Add the `--tablets` flag to `plan`/`capture`/`place`/`check` to produce
   the tablet screenshot slots the specs define (Play 7"/10", Apple iPad). A portrait phone capture (no
   fixed Play tablet size) **qualifies** for the Play tablet slots, so they **reuse the phone frames**
   (genuine renders, no re-render); Apple's iPad slot has fixed dims and is captured on its own. `place
   --tablets` fills `images/{sevenInch,tenInch}Screenshots/` (and reuses any baked bands).
8. **Place + prove.** `marketing-shots.mjs check --store <s> [--tablets]` (dims/alpha/count +
   full-bleed-icon before placement) → `place --store <s> [--tablets]` (normalizes RGBA→RGB for the
   no-alpha Play slots, prefers baked bands, and copies into the exact tree the pipeline reads) → `node
   .playdreams/scripts/store-deploy.mjs validate --store <s> --release <flow>` exit 0 → `bundle`
   produces `store-bundle/<store>-<flow>/` with `ready: true`.
   `validate` also lists `shotProvenance`: a gameplay slot holding a render, concept, motion
   reference, an unrecorded file or bytes changed after `place` is WARNED (never blocked) with the
   fix (re-capture + place); the owner may accept a file as-is with
   `store-shot-provenance.mjs accept <file> --reason "<why>"`.
9. **Jen consult (NON-BLOCKING).** Offer Jen the produced set (screenshots, bands, icon) for a brand-fit
   read against `.playdreams/var/jen/art-direction.json`; apply her feedback as revisions to Dani's own
   files. An OFFER, never a gate — `validate` is the only blocking check.
10. **Apple note (surfaced, not silenced).** Desktop Godot renders at exact device dims satisfy the
   dimension spec, and `validate`/`bundle` pass them; App Review's genuine-imagery expectation is
   repeated in the bundle's `IMAGES-README.md` — final Apple submissions should prefer
   simulator/device captures where available. P1 flags this as a manual reminder, exactly as the
   existing bundle text does.
