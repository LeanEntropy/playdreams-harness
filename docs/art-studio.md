# Art Studio and the art CLI

**The Art Studio is a local web page where Jen makes art and you review it. Most people never touch a command: you open the studio and talk to Jen in its chat.** The same jobs also run headless from the terminal, with the studio closed, and they are recorded the same way.

It makes 2D art: images, sprite sheets and frame sequences. It does not generate or edit meshes, and there are no rigs. It does show 3D models you already have, in the [3D tab](#3d-models). For 3D to sprites, Jen uses the `blender-assets` skill (Blender is optional).

Jen can also work in her own terminal window with live chat push: [Dedicated Jen session](jen-studio-session.md).

## Open it

**Your first two steps in Claude Code:**

1. **Add your keys:** run `/playdreams-keys` to open the Keys page (or edit `.env` directly).
2. **Open the Art Studio alongside your session:** tell Claude "run art studio". It opens in your browser and runs in parallel with Claude Code, chat docked on the right.

- **In a Claude Code session:** tell Jen "open the art studio". She calls `studio_open`, and the browser opens with chat docked on the right.
- **Without a session:** `node .playdreams/scripts/studio.mjs open [--route gallery|images|models|sprites|settings]`. You can browse, but chat messages wait until a session connects.
- **One studio per repository.** All git worktrees share it. A second launch opens the running one.

Pages: **Gallery** (every art file in the project, with origin, model, prompt, cost), **Images** (every generation run, with lineage), **3D** (models, view-only), **Sprites** (characters, animation takes, frame picker), **Characters** (rigged 3D characters: [3D Character Studio](art-studio-characters.md)) and **Settings** (the gear: spend limits, per-model budgets, keys).

## Where art comes from

Jen asks you once, per game, where art should come from. It is your choice, never guessed:

1. **CC0 Assets Library:** CC0 packs, free and consistent. Needs your PD key. Each file is CC0 from its creator; the hosted library is a PlayDreams service, not part of the open-source licence ([what the licence covers](../README.md#what-the-licence-covers)).
2. **Web CC0:** CC0 or CC-BY art from a page you point at. `jen-fetch-web.mjs` downloads it, checks the licence and records credits in `art/CREDITS.md`. Anything more restrictive than CC-BY is skipped.
3. **GenAI:** generated images. This costs money and is cost-gated.

Your pick is saved in `.playdreams/var/jen/art-source.json`. If you skip the question, GenAI is the default, and the cost gate still applies.

## Drive it by chat

Chat is the main control. Every button on the pages has a matching tool, so anything you click, Jen can do for you, and the reverse. Typical asks:

- "Make a red dragon, idle pose, transparent background."
- "Same image, but at night." (An edit, so it becomes a child of the original.)
- "Show me what this cost." / "Clear out the trash."

Jen answers with `chat_reply`, and asks you multiple-choice questions with `chat_ask`. Cards in chat show each result with a **Work on this** button. Every image has its own thread, so you can keep iterating on one image without losing the rest.

## Generate, approve, clean, export

1. **Quote.** Every job is priced before it runs. A job under your approval threshold runs at once. Above it, a card appears in the studio and nothing is spent until you press **Approve**.
2. **Generate.** The run is recorded first (prompt, model, size, refs, art direction, price), then the image. Open the studio later and every run is on the Images page with its prompt, cost and lineage.
3. **Test.** Measured checks give pass, fail or unverifiable: seams, alpha, size, overlay and play (`art_test_seam`, `art_test_alpha`, `art_test_size`, `art_test_overlay`, `art_test_play`).
4. **Approve.** You approve the image. Approved art is frozen at pixel level: the only allowed operations are scale and placement. If a platform cannot show it unchanged, Jen stops and asks.
5. **Export.** Art is written into your game project. `art_export` sends a sprite sheet to Godot, Unity or Phaser under a folder in the game directory. It overwrites engine files, so it asks you to confirm.

Models you can pick (`--model`): `gpt-image-2.5-flare` (default, real transparency), `gpt-image-2.5-sunburst`, `gpt-image-2.6-flare` and `-sunburst`, `gpt-image-2`, several Gemini image models, FLUX through RunComfy, and `local` (ComfyUI). Video for sprites uses Wan 2.2 or Veo. Prices and tips: `.playdreams/agent-extensions/_art-studio.md`.

## Sprite sheets

A sprite is a record, `art/sprites/<id>/<id>.sprite.json`, plus cleaned frames. The record is the source of truth. Exports never write back into it.

- **Make one:** generate an animation take from a start frame (video), or drop a clip, or adopt an existing sheet.
- **Open from gallery:** the Sprites page can open art you already have. It detects the grid from `.sheet.json`, Aseprite JSON, Godot SpriteFrames and `.tscn` frames, Unity `.meta`, atlas JSON or numbered PNGs. If it can only guess from pixels, it says **guessed**: check it.
- **Edit:** keep or drop frames, reorder, set per-frame durations, then **Save as new sheet**. The original is never written.
- **Take workflow:** approve a take (`art_approve_take`), re-clean its frames (`art_reclean`), approve the clean result, build the sheet (`art_build_sheet`).
- **Exports from the record:** Godot, Phaser and Aseprite JSON. Unity export from the record is not built yet.
- **Layered scenes:** one job can produce a composite, a background plate and each element on its own transparent canvas, with a `<stem>.layers.json` manifest for idle animation.

## 3D models

The **3D** tab sits between Images and Sprites (`/art-studio/3d`; the route name is `models`). It lists the 3D models in your project and opens them in a viewer. It is a viewer, not an editor: nothing is written to your model files.

**Formats:** `.glb`, `.gltf` and FBX. A `.gltf` loads its sidecar files (`.bin`, textures) from next to it. FBX is **view-only**: no triangle counts before it loads, and a lower size limit.

**The viewer:**

- **Rotate** freely with the mouse.
- **T** turns textures off (grey clay), to judge the shape.
- **W** toggles wireframe.
- **F** resets the view to frame the model. **Full screen** is a button (Esc leaves it).
- **Space** plays or pauses the model's animation.
- **Set thumbnail from this view** saves the current angle as the card's thumbnail.

**The viewer runtime is downloaded once.** It is three.js, fetched on first use from a pinned list, hash-checked, and cached in the project (`.playdreams/var/cache/viewer/`). Until then the studio says "fetched on first use" and shows the size. It needs internet that once. A Gallery with no models never downloads it. **Settings > 3D viewer** shows the state and has a **Download now** button for a machine that will be offline later.

**Thumbnails** are rendered by your browser, not the server. A card shows a neutral cube until it has one. Open the model, or use **Set thumbnail from this view**, to make it. **Settings > 3D viewer** also has a switch to make thumbnails automatically while the Gallery is open. It is **off by default** and is remembered per browser. It never starts the download itself, and it skips models over the automatic size budget (1M triangles, 32 textures, 256 MB; a manual open allows 10M, 128, 1 GB).

**What is refused:** a model that asks for files outside itself (outside URLs, or sidecars not next to it) is not previewed, so a model cannot make the viewer fetch from the network. Invalid files, files needing extensions the viewer does not support, and files over the size budget say why on the card.

**By chat:** "show the 3D models" opens the tab. Jen uses `studio_navigate` for the tab and `studio_set_view` for the view.

Code: `.playdreams/scripts/sprite-studio-assets/model-viewer*.js` and `gallery-model*.js`.

## Image analysis (art_extract)

Jen can pull a layer out of one existing image with Nano Banana 3. **It costs money**, so it goes through the same quote and approval path as generation. Three modes:

- **Cutout (mask):** by text ("the goblin"), or by box or point on the object you mean. Output is the source's own pixels with the mask as alpha.
- **Surface (normal) map:** for lit 2D sprites and backgrounds.
- **Depth map:** for parallax, depth fog or layer splits.

Every output matches the source in size and position. Results are saved as **children of the source image**, so the lineage shows output, map, source. Jen offers a cutout only when the free background cleanup fails its check, and never runs it unasked. Cost: about $0.054 for a mask, about $0.11 for normals or depth. The quote also shows a worst case (about $0.52).

There is no studio button yet. Ask in chat ("cut out the goblin from i-012"), or from the terminal:

```
node .playdreams/scripts/art-gen.mjs quote    --perceive mask --from-image i-012 --target "the goblin"
node .playdreams/scripts/art-gen.mjs generate --perceive normals --source art/rock.png --out art/rock.png
```

A mask takes a target text OR boxes/points, never both. A weak result (empty mask, low overlap, thin normals) is marked **partial** with the reason, and is still billed. Read the reason before retrying.

Details, flags and engine setup for the maps: `.playdreams/agent-extensions/_art-perception.md`. Tool: `art_extract` (`.playdreams/scripts/playdreams-mcp/actions-art-extract.mjs`). The Google Gemini cookbook notice (Apache 2.0) is in `LICENSES/google-gemini-cookbook.txt`.

## Cost and approvals

Defaults (in `.playdreams/config.json`, `costLedger`): monthly budget $10, approval above $0.50, $5 per run, $25 per day, $3 per model per month. You raise limits on the Settings page or by approving a request; Settings also lets you decline or delete a request and shows the budget history. Each request says who asked (you, or an agent on its own) and who filed it; asking is never approving. Agents can lower limits, never raise them, and cannot approve their own spend. Details: `docs/costs-and-budget.md`.

## Star your favourites

Click the star on any card, or in its detail panel, to star an image. Click again to unstar. Starred images get their own **Starred** group beside In Game, Marketing and In Progress, with a count. A starred image stays in its other groups too.

From chat: "star this", "unstar the dragon", "show me my starred images". Jen uses `art_star` and `studio_filter` with the `starred` group.

- Stars are saved per project in `.playdreams/var/art/stars.json`. They survive a restart.
- A star follows the image when its file changes.
- A trashed image leaves Starred. Restore it and it comes back starred.
- Art that exists only in another worktree has no star until it lands in the project.

## Record where an image came from

Every image has a **Source** row in its detail panel. Generated and edited images fill it in themselves. For the rest it says **No source recorded**, and the card carries a small dashed-circle badge. The **No source** group lists them all, with a count.

Click **Set source** (or **Change**) and pick one:

- **Screenshot from a build**
- **Cut out or cropped from another image.** Pick the original: click **Pick in gallery**, then click its card, or type its name. The two images are then linked as parent and child, both ways.
- **Imported file**, **Hand-made**, **Generated**
- **Other**, with a note saying where it came from.

From chat: "this is a screenshot from the web build", "the coin is cut out of coins-sheet.png", "which images have no source?". Jen uses `art_set_source`.

- The source is saved in the art registry, with the rest of the image's history. A rescan never overwrites what you set.
- If the file changes in place, the new version shows the old source as "from the previous version" until you set a new one.
- When Jen cuts out a background with `jen-remove-bg`, the cutout records its original as the source automatically.

## Delete and trash

Delete moves a file, its `.import` or `.meta`, and its sheet sidecars to `.playdreams/var/art/trash/`. If the art is in the build, the panel lists where it is used and asks again. The trash never shrinks on its own. Restore or empty it from the Gallery, or:

```
node .playdreams/scripts/art-studio.mjs trash list
node .playdreams/scripts/art-studio.mjs trash restore <id>
node .playdreams/scripts/art-studio.mjs trash empty --yes
```

Emptying from chat is two steps: Jen posts a Yes/No question, you answer, and only then does it empty.

## Headless and CLI

With the studio closed, `art-gen.mjs` does the same recorded work in process:

```
node .playdreams/scripts/art-gen.mjs quote    --prompt "a red dragon, idle" --model gpt-image-2.5-flare
node .playdreams/scripts/art-gen.mjs generate --prompt "a red dragon, idle" --model gpt-image-2.5-flare --out art/dragon.png
node .playdreams/scripts/art-gen.mjs images --subject dragon
node .playdreams/scripts/art-gen.mjs image --id i-012
```

Also:

- `generate --batch roster.json` runs a roster as one job with one quote.
- `--ref role:path` adds reference images. `--from-image i-012` edits a stored image.
- `--character hero` regenerates from an approved character baseline, and is refused without one.
- `--dry-run` quotes and validates, spending nothing.
- Over the threshold with the studio closed, the run stops with `APPROVAL_REQUIRED` (exit 5). Open the studio for the card and retry with `--approval-request <id>`, or run the command yourself in your own terminal with `--approve-usd <quote>`.
- Hand-made or external art: `art-studio.mjs register --file <p> --origin <o>`. Also `scan`, `list`, `show <artId|path>` and `verify`.

Jen cannot call the underlying generator directly. The hook denies it and prints the `art-gen` command to use instead.

## Where things live

- Studio data: `.playdreams/var/jen/sprite-studio/` (plans, jobs, budget ledger, images).
- Art registry: records for every art file. Browse it in the Gallery or with `art-studio.mjs list`.
- Sprite records: `art/sprites/`. Trash: `.playdreams/var/art/trash/`. Stars: `.playdreams/var/art/stars.json`.

## Takeaways

- **Chat first.** The page and the tools do the same things.
- **Nothing spends silently.** Every job is quoted, and big ones wait for you.
- **Everything is recorded.** Prompt, refs, model, cost and lineage, with or without the studio open.
