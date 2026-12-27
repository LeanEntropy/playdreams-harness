# Art Studio and the art CLI

**Art Studio is a local web page where Jen, the art director, makes art and you review it.** You talk to her in its chat; every job also runs from the terminal with the studio closed, recorded the same way.

It generates 2D art: images, sprite sheets and frame sequences. It does not generate 3D meshes. It shows the 3D models you already have ([3D models](#3d-models)) and edits rigged characters ([3D Character Studio](art-studio-characters.md)). For 3D to sprites, Jen uses the `blender-assets` skill (Blender is optional).

## Open it

- **In Claude Code:** type `/art-studio`. The studio opens in your browser, chat docked on the right, and Jen's own session starts in a new terminal window to answer that chat (answer her permission prompts there). Or tell Claude "start the art studio": it calls the `studio_open` tool and asks whether to start Jen.
- **Keys page:** `/playdreams-keys` opens the studio on Keys ([Sign-in and keys](sign-in-and-keys.md)).
- **Without a session:** `node .playdreams/scripts/studio.mjs open [--route gallery|images|models|sprites|settings]`. You can browse; chat waits until a session connects.
- **A tab stays signed in** when you reload it or move between pages. After a browser restart, open the studio again. If sign-in fails, the page says why. If a tab says that its link was already used and you did not use it, close every session and terminal that runs the studio, then open it again.
- **One studio per repository,** shared by all git worktrees. A second launch opens the running one.
- **Jen in her own terminal**, with live chat: [Dedicated Jen session](jen-studio-session.md).

Pages:

- **Gallery:** every art file in the project, with origin, model, prompt and cost.
- **Images:** every generation run, with lineage.
- **3D:** your models, view-only.
- **Sprites:** characters, animation takes, frame picker.
- **Characters:** rigged 3D characters.
- **Settings** (the gear): spend limits, per-model budgets, keys.

**Find things:** Gallery, Images and Sprites have search, filters, From and To dates (with Today, Yesterday and This week) and sort. Or ask Jen: "show the dragon images from this week".

**Full screen:** click the preview of a selected image. The left and right arrow keys show the previous and next image in the grid; Esc closes it.

## Where art comes from

Jen asks once per game; she never guesses:

1. **CC0 Assets Library:** free, consistent CC0 packs. Needs your PlayDreams key. Each file is CC0 from its creator; the hosted library is not part of the open-source licence ([what the licence covers](../README.md#what-the-licence-covers)).
2. **Web CC0:** CC0 or CC-BY art from a page you point at. `jen-fetch-web.mjs` downloads it, checks the licence and records credits in `art/CREDITS.md`. Anything more restrictive is skipped.
3. **GenAI:** generated images. Costs money and is cost-gated.

The choice is saved in `.playdreams/var/jen/art-source.json`. Skip the question and GenAI is the default.

## Drive it by chat

Every button has a matching tool, so anything you click, Jen can do. Typical asks:

- "Make a red dragon, idle pose, transparent background."
- "Same image, but at night." (An edit: it becomes a child of the original.)
- "Show me what this cost." / "Clear out the trash."

Results arrive as cards with a **Work on this** button. Each image has its own thread, so you can iterate on one without losing the rest.

## Generate, approve, clean, export

1. **Quote.** Every job is priced first. Under your approval threshold it runs at once; above it, a card waits for your **Approve**.
2. **Generate.** The run is recorded first (prompt, model, size, refs, art direction, price), then the image.
3. **Test.** Measured checks return pass, fail or unverifiable: seams, alpha, size, overlay, play (`art_test_*`).
4. **Approve.** Approved art is frozen at pixel level: only scale and placement are allowed. If a platform cannot show it unchanged, Jen stops and asks.
5. **Export.** `art_export` writes a sprite sheet for Godot, Unity or Phaser into the game directory. It overwrites engine files, so it asks first.

Models (`--model`): `gpt-image-2.5-flare` (default, real transparency), `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare` and `-sunburst`, `gpt-image-2`, several Gemini image models, and FLUX through RunComfy. `gpt-image-2` can also run on RunComfy with `--backend runcomfy`. Sprite video uses Wan 2.2 (default) or Gemini Omni 1.2 Flash. Prices: `.playdreams/agent-extensions/_art-studio.md`.

## Sprite sheets

A sprite is a record, `art/sprites/<id>/<id>.sprite.json`, plus cleaned frames. The record is the source of truth; exports never write back into it.

- **Make one:** generate an animation take from a start frame (video), drop a clip, or adopt an existing sheet.
- **Open existing art:** the Sprites page detects the grid from `.sheet.json`, Aseprite JSON, Godot SpriteFrames and `.tscn` frames, Unity `.meta`, atlas JSON or numbered PNGs. A grid guessed from pixels is marked **guessed**: check it.
- **Edit:** keep or drop frames, reorder, set per-frame durations, then **Save as new sheet**. The original is never written.
- **Takes:** approve a take (`art_approve_take`), re-clean its frames (`art_reclean`), approve the clean result, build the sheet (`art_build_sheet`).
- **Export from the record:** Godot, Phaser and Aseprite JSON. Unity export from the record is not built yet.
- **Layered scenes:** one job can produce a composite, a background plate and each element on its own transparent canvas, with a `<stem>.layers.json` manifest for idle animation.

## 3D models

The **3D** tab (route `models`) lists the project's 3D models and opens them in a viewer. It never writes to your model files.

- **Formats:** `.glb`, `.gltf` (sidecars loaded from next to it) and FBX (view-only, no triangle count before load, lower size limit).
- **Viewer keys:** mouse rotates, **T** textures off (clay), **W** wireframe, **F** reframe, **Space** play/pause animation. **Full screen** is a button (Esc leaves). **Set thumbnail from this view** saves the angle as the card thumbnail.
- **Viewer runtime:** three.js, downloaded once on first use from a pinned, hash-checked list and cached in `.playdreams/var/cache/viewer/`. A Gallery with no models never downloads it. **Settings > 3D viewer** shows its state and has **Download now**, for a machine that will lack internet later.
- **Thumbnails** are rendered in your browser. A card shows a cube until it has one. An automatic-thumbnail switch in **Settings > 3D viewer** is off by default, remembered per browser, and skips models over the automatic budget (1M triangles, 32 textures, 256 MB; a manual open allows 10M, 128, 1 GB).
- **Refused:** a model that asks for files outside itself (URLs, sidecars elsewhere) is not previewed. Invalid files, unsupported extensions and oversize files say why on the card.
- **By chat:** "show the 3D models" opens the tab.

## Image analysis (art_extract)

Jen can pull a layer out of an existing image with Nano Banana 3. **It costs money** and goes through the same quote and approval:

- **Cutout (mask):** by text ("the goblin") or by box or point. The output is the source's own pixels with the mask as alpha.
- **Surface (normal) map:** for lit 2D sprites and backgrounds.
- **Depth map:** for parallax, depth fog or layer splits.

Outputs match the source in size and position and are saved as its children. Jen offers a cutout only when the free background cleanup fails its check, never unasked. Cost: about $0.054 for a mask, $0.11 for normals or depth (worst case about $0.52). There is no studio button yet; ask in chat or run:

```
node .playdreams/scripts/art-gen.mjs quote    --perceive mask --from-image i-012 --target "the goblin"
node .playdreams/scripts/art-gen.mjs generate --perceive normals --source art/rock.png --out art/rock.png
```

A mask takes a target text OR boxes/points, never both. A weak result is marked **partial** with the reason and is still billed. Details: `.playdreams/agent-extensions/_art-perception.md`. The Google Gemini cookbook notice (Apache 2.0) is in `LICENSES/google-gemini-cookbook.txt`.

## Cost and approvals

No paid job runs until you set a budget. Every job is quoted, big ones wait for you, and agents can lower limits but never raise them or approve their own spend. Limits, defaults and approvals: [Costs and budget](costs-and-budget.md).

## Star your favourites

Click the star on a card or its detail panel (again to unstar). Starred images get a **Starred** group and stay in their other groups too. From chat: "star this", "show me my starred images".

- Saved per project in `.playdreams/var/art/stars.json`; a star follows the image when its file changes.
- A trashed image leaves Starred and comes back starred if restored.
- Art that exists only in another worktree has no star until it lands in the project.

## Record where an image came from

Each image has a **Source** row. Generated and edited images fill it in; others say **No source recorded**, carry a dashed-circle badge and appear in the **No source** group. Click **Set source** (or **Change**) and pick:

- **Screenshot from a build**
- **Cut out or cropped from another image** (pick the original in the gallery; the two are linked as parent and child)
- **Imported file**, **Hand-made**, **Generated**
- **Other**, with a note

From chat: "the coin is cut out of coins-sheet.png", "which images have no source?". A rescan never overwrites what you set. A cutout made with `jen-remove-bg` records its original automatically.

## Delete and trash

Delete moves the file, its `.import` or `.meta` and its sheet sidecars to `.playdreams/var/art/trash/`. If the art is in the build, the panel lists where it is used and asks again. The trash never empties on its own:

```
node .playdreams/scripts/art-studio.mjs trash list
node .playdreams/scripts/art-studio.mjs trash restore <id>
node .playdreams/scripts/art-studio.mjs trash empty --yes
```

Emptying from chat takes your Yes to Jen's question.

## Headless and CLI

With the studio closed, `art-gen.mjs` does the same recorded work:

```
node .playdreams/scripts/art-gen.mjs quote    --prompt "a red dragon, idle" --model gpt-image-2.5-flare
node .playdreams/scripts/art-gen.mjs generate --prompt "a red dragon, idle" --model gpt-image-2.5-flare --out art/dragon.png
node .playdreams/scripts/art-gen.mjs images --subject dragon
node .playdreams/scripts/art-gen.mjs image --id i-012
```

- `generate --batch roster.json` runs a roster as one job with one quote.
- `--ref role:path` adds reference images; `--from-image i-012` edits a stored image.
- `--character hero` regenerates from an approved character baseline (refused without one).
- `--dry-run` quotes and validates, spending nothing.
- Over the threshold with the studio closed, the run stops with `APPROVAL_REQUIRED` (exit 5): approve the card in the studio and retry with `--approval-request <id>`, or run it in your own terminal with `--approve-usd <quote>`.
- Hand-made or external art: `art-studio.mjs register --file <p> --origin <o>`; also `scan`, `list`, `show <artId|path>`, `verify`.

Jen uses `art-gen` for every image. A hook stops the usual shortcuts and prints the `art-gen` command. If a call gets past it, the generator itself still checks your spending limits before anything is sent.

## Where things live

- Studio data: `.playdreams/var/jen/sprite-studio/` (plans, jobs, budget ledger, images).
- Art registry: a record per art file (Gallery, or `art-studio.mjs list`).
- Sprites: `art/sprites/`. Trash: `.playdreams/var/art/trash/`. Stars: `.playdreams/var/art/stars.json`.
