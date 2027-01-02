# jen-prefab-to-figma

Import Unity UI **prefabs** into Figma as **fully-layered components** — an image
background layer + **editable text layers** on top, nothing baked into a flat
image — driven **entirely from the command line** with **minimal LLM** (one
structure-only `use_figma` passthrough per chunk) and **image bytes that never
touch the model**. This is Jen's **token-cheap** path for bringing an existing
Unity prefab UI/art pack (e.g. a Layer Lab GUI Pro set) into Figma, instead of the
model reconstructing each prefab through hundreds of Figma-MCP calls.

Figma's REST API is **read-only for canvas nodes** (render/read only; no
create). Node creation is Plugin-API-only, so the CLI emits machine-authored
`use_figma` scripts the agent forwards verbatim; image bytes go straight to Figma
via `upload_assets` (which returns a one-time upload URL for a node id) + `curl`.

```
Unity .prefab (+ sprites/.meta)
        │  node .playdreams/scripts/jen-prefab-to-figma.mjs --emit-figma   (deterministic, no LLM)
        ▼
  spec.json ─ Pillow compositor ─ render/<name>.png (bg only, text NOT baked)
        │
        ▼
  figma-build/
    build_1..N.js      use_figma scripts: components + empty "bg" rect + live text
                       → return { page, built:[{name,compId,bgRectId}] }
    upload-manifest.json  { fileKey, page, renderDir, entries:[{name, bg}] }
    upload.sh          curl skeleton for the image bytes (out of the LLM)
    reorg_1..M.js      (--reorg) arrange existing components into titled sections
```

## Where it lives in the harness

- Entry (Jen convention): `.playdreams/scripts/jen-prefab-to-figma.mjs`
- Byte-upload finisher: `.playdreams/scripts/jen-prefab-to-figma-upload.mjs`
- Pure, golden-tested modules + compositor + optional plugin: `.playdreams/scripts/figma/prefab/`

No Figma token is used by the tool itself — it drives the Figma MCP (`use_figma` +
`upload_assets`), which owns Figma auth. The only extra prereq is Python 3 + Pillow
for the compositor (`--no-composite` skips it).

## The command sequence

**1. Generate (deterministic, zero LLM):**
```bash
node .playdreams/scripts/jen-prefab-to-figma.mjs <Buttons dir> <Popups dir> \
  --emit-figma --file <figmaKey> --page "GUI Pro — SuperCasual" --out ./out
```

**2. Create nodes (one structure-only passthrough per chunk):** the agent forwards
each `out/figma-build/build_*.js` **verbatim** to one `use_figma` call. Each
returns `{ page, built:[{name, compId, bgRectId}] }`; merge the `built` arrays into
a `name → bgRectId` map. No image bytes.

**3. Fill backgrounds (image bytes, NO LLM authoring):** for each entry in
`upload-manifest.json`, call `upload_assets({fileKey, nodeId:<bgRectId>, count:1})`
→ get a one-time upload URL → write a `name → url` JSON. Then either:
```bash
cat name-to-url.json | ./out/figma-build/upload.sh          # bash (needs jq, curl)
# or, cross-platform, no curl/jq:
node .playdreams/scripts/jen-prefab-to-figma-upload.mjs ./out/figma-build/upload-manifest.json --urls name-to-url.json
```
Both POST each `render/<bg>.png` to its URL, setting the component's bg fill.

**LLM cost for a full ~101-component set:** `build_1.js` = one `use_figma` call
(27.7 KB < the 50 KB cap) + N `upload_assets` calls that return URLs (no bytes) +
a deterministic curl step. **Flat in image size**; scales only with component
*count* as cheap nodeId→URL metadata.

## Subset (add a few without touching the rest)

Rebuilding a component clears its bg (forcing a re-upload), so build only what you
need:
```bash
node .playdreams/scripts/jen-prefab-to-figma.mjs <Buttons dir> <Popups dir> --emit-figma \
  --only Menu_BottomBtn,Menu_MiddleBtn,Popup_FullWidth_Dark,Popup_FullWidth_White,Popup_List_VerticalLayout_Dark,Popup_List_VerticalLayout_White \
  --file <key> --page "GUI Pro — SuperCasual" --out ./out6
```
(`--only-file names.txt` for one name per line.) The 6 layout-driven components get
documented fixed sizes (`DEFAULT_FIXED_SIZES` in `unity-prefab-parse.mjs`).

## Organize the page (`--reorg`)

Emits `figma-build/reorg_*.js` that **move the existing components by name** (never
recreate) into native titled Figma **SECTIONS** — top-level Buttons / Popups,
sub-grouped by family prefix (`Button01_*`, `Button_Circle74_*`, `Popup01_Basic_*`,
`Popup_Chat_*`, …) mirroring the Layer Lab catalog — with per-family text headers,
in tidy non-overlapping rows. Forward each `reorg_*.js` verbatim to one `use_figma`
call. No image uploads.

## Optional fallback (fully zero-LLM, needs a user click)

`--bundle` also emits `bundle.json` (plan + base64 backgrounds). `figma-plugin/`
(manifest + code.js + ui.html) installs once and builds everything from that file
via its picker, with **no LLM and no MCP** — a documented fallback, not the primary.

## Prerequisites

Node ≥ 18; Python 3 + Pillow for the compositor (`--no-composite` to skip). The
Figma file needs **Sen** + **Cairo** fonts (Google Fonts / shipped with Figma);
scripts fall back to Inter. The create/upload steps use the Figma MCP.

## Note on "full layers"

Each Figma component = one **image `bg` layer** (the component's composited
9-slice/tint sprite art) + **LIVE, editable text layers**. Text is never baked;
the whole screen is never a single flat PNG. Sprite sub-layers within one component
are composited into that single `bg` image (raster sprite art has no vector form) —
so it is one Figma node per prefab, not one per sprite. To bring a pack back OUT to
an engine after editing in Figma, use `figma-screen-sync` (Godot) or
`figma-export-unity.mjs` (Unity).

## Layout / tests

- `*.mjs` — pure, golden-tested: `unity-yaml`, `rect-resolve`, `unity-prefab-parse`,
  `prefab-figma-plan`, `build-emit`, `section-layout`, `reorg-emit`, `png-size`,
  plus `prefab-io` (the entry's disk-scan helpers).
- `../../jen-prefab-to-figma.mjs` (generate + emit),
  `../../jen-prefab-to-figma-upload.mjs` (Node upload finisher), `compositor/composite.py`.

```bash
node --test .playdreams/scripts/figma/prefab/*.test.mjs .playdreams/scripts/jen-prefab-to-figma.test.mjs
```
