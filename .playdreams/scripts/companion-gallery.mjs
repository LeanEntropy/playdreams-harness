import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { renderBlocks } from "./companion-blocks.mjs";
import { gameDirRel, readConfig } from "./game-dir.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { ASSET_SOURCES, COST_LEDGER, TASTE_APPROVED } from "./paths.mjs";
import { esc } from "./render-options-html.mjs";

// The Companion "Gallery" — a newest-first browse of every image the AI made or
// used, so a human sees the whole art surface in one place. Enumeration is pure
// and testable; the Companion already owns the RENDERER (bGallery) + path
// prefixing (assetUrl) + a server that serves the project root, so this module
// adds only: (1) which dirs hold images, (2) their order + captions, (3) the
// page body. Nothing here writes or moves an art file — it is read-only over the
// art roots.
//
// RECENT-FIRST + CAPTIONS come for free from Jen's ledgers: cost-ledger.jsonl
// PASS rows (payloadRef = the real image path, ts = when it was generated), the
// taste/approved.jsonl favorites (human-approved, prompt-bearing), and
// asset-sources.json (web-fetch provenance w/ ts). On-disk images with no ledger
// entry fall back to file mtime + filename. CAP: the newest GALLERY_CAP images.

export const GALLERY_CAP = 200;
const MAX_DEPTH = 8; // guard against pathological art trees
const IMG_RE = /\.(png|jpe?g|gif|webp|svg)$/i;
const DEFAULT_FS = { existsSync, readFileSync, readdirSync, statSync };
const DEFAULT_ROOTS = "art,screenshots,.playdreams/var/screenshots/web";

const str = (env, k, d) => (env[k] !== undefined && env[k] !== "" ? env[k] : d);

// A canonical comparison key for a path: forward slashes, no leading "./",
// lowercased — so a scanned on-disk ref and a ledger payloadRef match.
function normKey(p) {
  return String(p ?? "")
    .replaceAll("\\", "/")
    .replace(/^\.?\//, "")
    .toLowerCase();
}

function basenameNoExt(rel) {
  const base = String(rel).replaceAll("\\", "/").split("/").pop() ?? "";
  return base.replace(/\.[^.]+$/, "");
}

// Resolve the configured gallery roots for a project. `art` is project-root
// relative; `screenshots` shifts with config.gameDir (so it tracks a Game/ subdir
// or a Unity project); the web-capture dir is a fixed var/ path; any custom token
// is treated project-relative. Reads JEN_GALLERY_ROOTS with LOCAL-.env-WINS
// (mirrors jen-config) over a COPY of `env`, so the global environment is never
// mutated. Each root is { abs (dir to scan), rel (project-root-relative prefix
// for the asset ref, POSIX) }.
export function resolveGalleryRoots(root = ".", env = process.env) {
  const e = loadEnvInto(root, { ...env });
  const gd = gameDirRel(readConfig(root));
  const tokens = str(e, "JEN_GALLERY_ROOTS", DEFAULT_ROOTS)
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return tokens.map((tok) => {
    const rel =
      tok === "screenshots" && gd !== "."
        ? `${gd}/screenshots`
        : tok.replaceAll("\\", "/").replace(/\/+$/, "");
    return { abs: join(root, rel), rel };
  });
}

function readJsonl(path, fsLike) {
  try {
    if (!fsLike.existsSync(path)) return [];
    return fsLike
      .readFileSync(path, "utf8")
      .split("\n")
      .filter(Boolean)
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  } catch {
    return [];
  }
}

function readJsonArray(path, fsLike) {
  try {
    if (!fsLike.existsSync(path)) return [];
    const v = JSON.parse(fsLike.readFileSync(path, "utf8"));
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

// Read the three Jen ledgers under a project root. Robust to any missing/malformed
// file (returns what exists). The pass-filter on cost rows is a downstream concern
// (buildLedgerIndex), so raw rows are returned here.
export function readGalleryLedgers(root = ".", fsLike = DEFAULT_FS) {
  return {
    cost: readJsonl(join(root, COST_LEDGER), fsLike),
    taste: readJsonl(join(root, TASTE_APPROVED), fsLike),
    assetSources: readJsonArray(join(root, ASSET_SOURCES), fsLike),
  };
}

function sourceCaption(r) {
  return r.attribution || r.label || r.sourcePage || "";
}

// path key -> { ts, caption } merged from the three ledgers. Order below IS the
// caption precedence (first non-empty wins): taste (human-approved prompt) >
// web-fetch provenance > cost-ledger PASS rows. `ts` is the MAX seen (the most
// recent mention of that asset across any ledger).
function buildLedgerIndex(ledgers = {}) {
  const idx = new Map();
  const put = (rawPath, ts, caption) => {
    if (!rawPath) return;
    const key = normKey(rawPath);
    const cur = idx.get(key) ?? { ts: "", caption: "" };
    const t = ts ? String(ts) : "";
    if (t && t > cur.ts) cur.ts = t;
    if (caption && !cur.caption) cur.caption = String(caption);
    idx.set(key, cur);
  };
  for (const r of ledgers.taste ?? []) put(r.payloadRef, r.ts, r.prompt || r.key);
  for (const r of ledgers.assetSources ?? []) put(r.file, r.ts, sourceCaption(r));
  for (const r of ledgers.cost ?? []) {
    if (r.outcome !== "pass") continue; // only art that actually passed
    put(r.payloadRef, r.ts, r.prompt || r.notes || r.assetKey);
  }
  return idx;
}

// Recursively collect image files under one root into `out` as
// { img (project-relative POSIX ref), mtime (ISO or "") }. A missing/unreadable
// dir is skipped silently (never throws).
function scanImages(root, fsLike, out) {
  const walk = (absDir, relBase, depth) => {
    let entries;
    try {
      entries = fsLike.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return; // missing root / not a directory
    }
    for (const ent of entries) {
      const name = ent.name;
      const abs = join(absDir, name);
      const rel = relBase ? `${relBase}/${name}` : name;
      if (ent.isDirectory()) {
        if (depth < MAX_DEPTH) walk(abs, rel, depth + 1);
      } else if (ent.isFile() && IMG_RE.test(name)) {
        let mtime = "";
        try {
          mtime = new Date(fsLike.statSync(abs).mtimeMs).toISOString();
        } catch {
          /* unstattable — leave mtime empty */
        }
        out.push({ img: `${root.rel}/${rel}`, mtime });
      }
    }
  };
  walk(root.abs, "", 0);
}

// Enumerate gallery items newest-first. Anchors on ON-DISK images (so a deleted
// file never shows a broken thumb) and enriches each with the ledgers: a logged
// image gets its ledger ts + caption; an unlogged one falls back to file mtime +
// filename. Dedupes by resolved path (first root wins). Caps at `cap`, newest
// first. Never throws on a missing root or ledger.
export function collectGalleryItems({
  roots = [],
  ledgers = {},
  fsLike = DEFAULT_FS,
  now = () => new Date().toISOString(),
  cap = GALLERY_CAP,
} = {}) {
  const ledgerIdx = buildLedgerIndex(ledgers);
  const byKey = new Map();
  for (const root of roots ?? []) {
    const found = [];
    scanImages(root, fsLike, found);
    for (const f of found) {
      const key = normKey(f.img);
      if (byKey.has(key)) continue; // dedupe by resolved path (first root wins)
      const led = ledgerIdx.get(key);
      const ts = led?.ts || f.mtime || now();
      const caption = led?.caption || basenameNoExt(f.img);
      byKey.set(key, { img: f.img, caption, ts });
    }
  }
  return [...byKey.values()]
    .sort(
      (a, b) =>
        String(b.ts).localeCompare(String(a.ts)) || String(a.img).localeCompare(String(b.img)),
    )
    .slice(0, cap);
}

// Convenience: resolve roots + read ledgers for a project root, then collect. This
// is the one call render-companion-site makes.
export function buildGalleryItems(
  root,
  {
    env = process.env,
    fsLike = DEFAULT_FS,
    now = () => new Date().toISOString(),
    cap = GALLERY_CAP,
  } = {},
) {
  const roots = resolveGalleryRoots(root, env);
  const ledgers = readGalleryLedgers(root, fsLike);
  return collectGalleryItems({ roots, ledgers, fsLike, now, cap });
}

// Pure: gallery items -> the page body (a single review-free bGallery block, or a
// friendly empty state). render-companion-site wraps this in the shared app shell.
export function renderGalleryBody(items = [], opts = {}) {
  const list = Array.isArray(items) ? items : [];
  const updated = (opts.now ? opts.now() : new Date().toISOString()).slice(0, 16).replace("T", " ");
  const head = `<header class="stage-head"><h1 class="stage-title">Gallery</h1><p class="sub">${list.length} image${list.length === 1 ? "" : "s"} · updated ${esc(updated)}</p></header>`;
  if (!list.length)
    return `${head}<p class="sub gallery-empty">No generated art yet — images the agents make or fetch will appear here, newest first.</p>`;
  const block = {
    type: "gallery",
    cols: 4,
    review: false, // a browse view, not a review round
    items: list.map((it) => ({ img: it.img, caption: it.caption, generatedAt: it.ts })),
  };
  return `${head}<main class="stage">${renderBlocks([block], "gallery")}</main>`;
}
