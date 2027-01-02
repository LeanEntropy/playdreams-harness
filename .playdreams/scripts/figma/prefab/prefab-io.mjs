/**
 * prefab-io — the disk-scan / asset-index / shell-skeleton helpers for the
 * jen-prefab-to-figma entry. Split out of the entry so the thin I/O shell stays
 * small; these are the impure (filesystem) pieces the pure golden-tested modules
 * under this dir deliberately keep out of their scope.
 */
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import { pngSize } from "./png-size.mjs";

// The default Figma page for the Layer Lab "GUI Pro — SuperCasual" pack. Any pack
// targets its own page via --page; this is only the fallback.
export const DEFAULT_PAGE = "GUI Pro — SuperCasual";

export const HELP = `jen-prefab-to-figma — Unity UI prefabs -> Figma (deterministic, CLI-driven, minimal-LLM)

Usage:
  node .playdreams/scripts/jen-prefab-to-figma.mjs <prefab-dir...> --emit-figma [--reorg] [options]

Options:
  --emit-figma         write <out>/figma-build/ (build_*.js + upload-manifest.json + upload.sh)
  --reorg              also write <out>/figma-build/reorg_*.js (arrange into titled sections)
  --file <key>         target Figma file key (stamped into the manifest)
  --page <name>        target page name (default: "${DEFAULT_PAGE}")
  --only <a,b,...>     only these component names (basenames), e.g. the 6 zero-dim set
  --only-file <txt>    same, one component name per line
  --pack <dir>         pack root for the sprite/font index (default: auto-detect)
  --out <dir>          output dir (default: ./prefab-figma-out)
  --no-composite       skip the Python/Pillow pixel stage (spec + plan + scripts only)
  --bundle             ALSO emit base64 bundle.json (for the optional file-picker plugin)
  --max-row-width <n>  Figma grid wrap width in px (default: 4000)
  --help

Then forward each out/figma-build/build_*.js VERBATIM to one use_figma call, and fill the
backgrounds via upload_assets(nodeId) URLs + node .playdreams/scripts/jen-prefab-to-figma-upload.mjs.

Outputs (under --out):
  spec.json          rich per-component spec (layers, rects, 9-slice, tints)
  sprites/           referenced source sprite PNGs (compositor inputs)
  render/<name>.png  one flat BACKGROUND per component (text NOT baked)
  plan.json          the Figma build-plan (frames grid + live text layers)
  figma-build/build_1..N.js   self-contained use_figma scripts — forward each VERBATIM;
                              each returns { page, built:[{name,compId,bgRectId}] }
  figma-build/upload-manifest.json  { fileKey, page, renderDir, entries:[{name, bg}] }
  figma-build/upload.sh             curl skeleton (reads name->url JSON on stdin)
  figma-build/reorg_1..M.js         (with --reorg) section-arrangement scripts
  bundle.json        (with --bundle) self-contained { plan, images } fallback`;

// Walk up from a dir to find the pack root (folder named "GUI Pro-SuperCasual",
// or any dir that has a "ResourcesData" or "Sprites" sibling tree).
export function findPackRoot(startDir) {
  let d = resolve(startDir);
  for (let i = 0; i < 12; i++) {
    if (basename(d).includes("GUI Pro") || existsSync(join(d, "ResourcesData"))) return d;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return resolve(startDir); // fall back; index scan just yields fewer sprites
}

export function listFilesRecursive(root, predicate) {
  const found = [];
  if (!existsSync(root)) return found;
  for (const rel of readdirSync(root, { recursive: true })) {
    const p = join(root, rel);
    try {
      if (statSync(p).isFile() && predicate(String(rel))) found.push(p);
    } catch {
      /* ignore */
    }
  }
  return found;
}

// guid -> { pngPath, nineSlice:{l,b,r,t}, ppu } from every *.png.meta in the pack.
export function buildSpriteIndex(packRoot) {
  const scanRoot = existsSync(join(packRoot, "ResourcesData"))
    ? join(packRoot, "ResourcesData")
    : packRoot;
  const metas = listFilesRecursive(scanRoot, (r) => r.toLowerCase().endsWith(".png.meta"));
  const index = new Map();
  for (const metaPath of metas) {
    const meta = readFileSync(metaPath, "utf8");
    const guid = (meta.match(/^guid: ([0-9a-fA-F]+)/m) || [])[1];
    if (!guid) continue;
    const bm = meta.match(
      /spriteBorder:\s*\{x:\s*([\d.-]+),\s*y:\s*([\d.-]+),\s*z:\s*([\d.-]+),\s*w:\s*([\d.-]+)\}/,
    );
    const ppu = Number((meta.match(/spritePixelsToUnits:\s*([\d.-]+)/) || [])[1] || 100);
    const nineSlice = bm
      ? { l: Number(bm[1]), b: Number(bm[2]), r: Number(bm[3]), t: Number(bm[4]) }
      : { l: 0, b: 0, r: 0, t: 0 };
    index.set(guid, { pngPath: metaPath.slice(0, -5), nineSlice, ppu }); // strip ".meta"
  }
  return index;
}

// guid -> font asset display name (advisory), from TMP *SDF*.asset.meta.
export function buildFontIndex(packRoot) {
  const metas = listFilesRecursive(
    packRoot,
    (r) => /sdf.*\.asset\.meta$/i.test(r) || (/\.asset\.meta$/i.test(r) && /font/i.test(r)),
  );
  const index = new Map();
  for (const metaPath of metas) {
    const guid = (readFileSync(metaPath, "utf8").match(/^guid: ([0-9a-fA-F]+)/m) || [])[1];
    if (guid) index.set(guid, basename(metaPath).replace(/\.asset\.meta$/i, ""));
  }
  return index;
}

export function usablePrefabs(dir) {
  return listFilesRecursive(dir, (r) => r.toLowerCase().endsWith(".prefab") && !r.includes(sep))
    .filter((p) => {
      const b = basename(p, ".prefab");
      return !b.startsWith("_") && !b.endsWith("-Group");
    })
    .sort();
}

// Build the sprite/font resolvers the pure parser injects. resolveSprite copies
// each referenced source PNG into `spritesDir` once (memoized, basename-clash
// guarded) and reads its native px; resolveFont is an advisory name lookup. Kept
// here (not in the entry) because it is filesystem I/O.
export function makeResolvers(spriteIndex, fontIndex, spritesDir) {
  const copiedByGuid = new Map(); // guid -> asset basename
  const copiedNames = new Map(); // basename -> pngPath (collision guard)
  const resolveSprite = (guid) => {
    const info = spriteIndex.get(guid);
    if (!info) return null;
    let assetName = copiedByGuid.get(guid);
    if (!assetName) {
      assetName = basename(info.pngPath);
      const prior = copiedNames.get(assetName);
      if (prior && prior !== info.pngPath) assetName = `${guid.slice(0, 8)}_${assetName}`; // disambiguate rare basename clash
      copyFileSync(info.pngPath, join(spritesDir, assetName));
      copiedByGuid.set(guid, assetName);
      copiedNames.set(assetName, info.pngPath);
    }
    let nativePx = null;
    try {
      nativePx = pngSize(readFileSync(info.pngPath));
    } catch {
      /* ignore */
    }
    return { asset: assetName, nativePx, nineSlice: info.nineSlice, ppu: info.ppu };
  };
  const resolveFont = (guid) => fontIndex.get(guid) || null;
  return { resolveSprite, resolveFont };
}

export function categoryFor(dir) {
  const b = basename(dir).toLowerCase();
  if (b.includes("button")) return "button"; // existing "GUI Pro — SuperCasual" page
  if (b.includes("popup")) return "popup"; // existing page
  if (b.includes("frame")) return "Frames";
  if (b.includes("label")) return "Labels";
  if (b.includes("slider")) return "Sliders";
  if (b.includes("ui_etc") || b.includes("ui-etc")) return "UI Elements";
  if (b.includes("background")) return "Backgrounds";
  if (b.includes("panel")) return "Screens";
  return b.replace(/^prefabs_(component_|demoscene_|demo_)?/, "") || "component";
}

// upload.sh — deterministic, zero-LLM image byte transfer. Reads a JSON object on
// stdin mapping component name -> the upload URL returned by
// upload_assets({fileKey, nodeId:<bgRectId>, count:1}), then curls each
// render/<bg>.png to its URL. Run from the figma-build/ dir (or set RENDER_DIR).
export const UPLOAD_SH = `#!/usr/bin/env bash
# Usage: cat name-to-url.json | ./upload.sh        (name -> uploadURL, from upload_assets)
# Requires: jq, curl. Reads upload-manifest.json in this dir for name -> bg png.
set -euo pipefail
DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
MANIFEST="$DIR/upload-manifest.json"
RENDER_DIR="\${RENDER_DIR:-$DIR/../render}"
URLS="$(cat)"   # {"Button01_l_BtnText_Blue":"https://…", …}
count=0
while IFS=$'\\t' read -r name bg; do
  url="$(printf '%s' "$URLS" | jq -r --arg n "$name" '.[$n] // empty')"
  if [ -z "$url" ]; then echo "skip (no url): $name" >&2; continue; fi
  png="$RENDER_DIR/$bg"
  if [ ! -f "$png" ]; then echo "skip (no png): $png" >&2; continue; fi
  curl -sS -X POST --data-binary "@$png" -H "Content-Type: image/png" "$url" >/dev/null
  count=$((count+1)); echo "uploaded $name" >&2
done < <(jq -r '.entries[] | [.name, .bg] | @tsv' "$MANIFEST")
echo "done: $count uploaded" >&2
`;
