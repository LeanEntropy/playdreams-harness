<!-- on-demand: Fetch CC0/CC-BY art from the web (URL or category page) -> import + license capture. -->
# Web Art Sourcing

One of the three art sources Jen offers (asset-bank · **web CC0** · GenAI). Use it when the user
points at art on the web — e.g. SVG mahjong tiles from a Wikimedia Commons category.

**Division of labour:** *you* (Jen, via `WebFetch`) do the judgment — read the page, extract the
direct file URLs, confirm the license. The script `jen-fetch-web.mjs` does the deterministic half —
download, validate it's a real image, write it, emit the Godot `.import` sidecar, record provenance.

## Workflow

1. **Read the page.** `WebFetch` the gallery/category URL the user gave. Extract the **direct file
   URLs** and the **license** stated on the page. (Commons category pages link each file's page;
   the stable direct URL is `https://commons.wikimedia.org/wiki/Special:FilePath/<FileName>` — it
   redirects to the hashed `upload.wikimedia.org` path. Both are fine.)
2. **License gate.** Bundle only **CC0 / public-domain / CC-BY**. Skip anything more restrictive
   (CC-BY-SA share-alike, CC-NC, all-rights-reserved) and tell the user why. CC-BY requires
   attribution — it's recorded for you (see below).
3. **Write a manifest** (one global source choice → consistent layer):
   ```json
   {
     "sourcePage": "https://commons.wikimedia.org/wiki/Category:SVG_Planar_illustrations_of_Mahjong_tiles",
     "license": "CC0",
     "attribution": "",
     "files": [
       { "url": "https://commons.wikimedia.org/wiki/Special:FilePath/MJt1-.svg", "out": "art/tiles/bamboo_1.svg", "label": "Bamboo 1" }
     ]
   }
   ```
4. **Fetch + import.** Dry-run first, then live:
   ```bash
   node .playdreams/scripts/jen-fetch-web.mjs --manifest manifest.json --dry-run
   node .playdreams/scripts/jen-fetch-web.mjs --manifest manifest.json
   ```
   Single file: `--url <fileUrl> --out art/tiles/x.svg [--source-page <u>] [--license CC0] [--attribution "..."]`.

The script writes each asset, its `<asset>.import` sidecar, appends provenance to
`.playdreams/var/jen/asset-sources.json`, and regenerates `art/CREDITS.md` (grouped by license).

## What the script enforces

- **HTTPS only**; rejects loopback / private / link-local hosts (SSRF guard).
- **Real images only** — sniffs magic bytes (PNG/JPEG/GIF/WebP) or detects SVG; an HTML error/login
  page is rejected, not written to disk. The first non-image aborts that file (not the batch).
- **Size/count caps** (25 MB/file, 300 files/manifest).
- A **license warning** when `license` isn't clearly CC0/PD/CC-BY (you already gated it; this is a net).

## Gotcha — 2D vector tiles vs the importer's `tiles/` rule

`jen-import-presets.mjs` maps the `tiles/` directory to a **3D PBR** preset (`pbr_albedo_tileable`:
DXT compression + mipmaps), which is right for raster 3D textures but **wrong for 2D vector tiles**
(an SVG mahjong face wants a crisp `2d_sprite_smooth` import). After fetching 2D vector art into a
`tiles/` path, **verify the generated `.import`** — for 2D, prefer a non-`tiles/` folder (e.g.
`art/tile_faces/`) or rewrite the sidecar to `2d_sprite_smooth`. The boot-smoke + capture gate
catches gross filtering errors. (Tracked as a harness insight for a proper SVG-aware fix.)

## After import

These are sourced assets, not generated — `--art-direction` doesn't apply. Single-source-per-layer
still holds: don't mix web-sourced and asset-bank/GenAI art in the same visual category. Record the
choice in `.playdreams/var/jen/art-source.json` (`source: "web"`, with `web.sourcePages`/`license`). See
`_art-direction.md` → Art Source Selection.
