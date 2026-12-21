// Where used (plan 2026-11-20 §4.5): a per-checkout reference index built from the text files under
// the game dir, so the Gallery and delete can say which files name an asset (file:line).
//
//   Godot  .tscn .tres .gd .gdshader .cfg .json — `res://<rel>` strings and `uid://<uid>`; a .gd
//          `preload/load("<relative>")` resolves against the script's directory.
//   Unity  `guid: <hex>` in .unity .prefab .asset .mat .anim .controller .spriteatlas.
//   Web    string literals and css url() in src/** and index.html (.js .ts .jsx .tsx .html .css
//          .json), matched by the asset's basename.
//
// The engine is read from the game dir (`project.godot` → godot, `Assets/` or `ProjectSettings/` →
// unity, else web), with the CANONICAL location context of the home, as the census does.
// Resumable and budgeted like art-checkout-scan: a generation walks directories from a saved queue,
// then parses each pending text file; a file whose size + mtime match the cache is never re-read.
// Every call makes progress (one unit at least). Writes ONLY
// `<home>/.playdreams/var/art/registry/checkouts/<checkoutId>.usages.json`, published under the
// index lock with a zero wait; a busy lock writes nothing and the next call publishes.
import * as nodeFs from "node:fs";
import { join, posix } from "node:path";
import { publish, readJson } from "./art-checkout-git-io.mjs";
import { pathKey, REGISTRY_REL } from "./art-registry.mjs";
import { locationContext } from "./art-registry-media.mjs";
import { loadPathsIn } from "./gdscript-symbols.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

export const USAGES_VERSION = 1;
export const MAX_TEXT_BYTES = 4 * 1024 * 1024; // a larger "text" file is data, not a reference
const ID_RE = /^w-(?:main|[0-9a-f]{12})$/;
const EXTS = {
  godot: new Set([".tscn", ".tres", ".gd", ".gdshader", ".cfg", ".json"]),
  unity: new Set([".unity", ".prefab", ".asset", ".mat", ".anim", ".controller", ".spriteatlas"]),
  web: new Set([".js", ".ts", ".jsx", ".tsx", ".html", ".css", ".json"]),
};
const SKIP_DIRS = new Set([".git", ".godot", ".playdreams", "node_modules", "Library", "Temp"]);
const RES_RE = /res:\/\/[^"'\s)\]]+/g;
const UID_RE = /uid:\/\/[0-9a-z]+/g;
const GUID_RE = /\bguid:\s*([0-9a-fA-F]{32})\b/g;
const LITERAL_RE = /(["'`])([^"'`\r\n]+?)\1/g;
const CSS_URL_RE = /url\(\s*([^)"'\s]+)\s*\)/g;
const IMPORT_UID_RE = /^uid="(uid:\/\/[0-9a-z]+)"/m;
const META_GUID_RE = /^guid:\s*([0-9a-fA-F]{32})\s*$/m;

const extOf = (rel) => {
  const base = rel.slice(rel.lastIndexOf("/") + 1);
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot).toLowerCase() : "";
};
const baseOf = (p) => String(p).split(/[?#]/)[0].split("/").pop();
const joinRel = (dir, name) => (dir === "." ? name : `${dir}/${name}`);
const under = (base, rel) => (base === "." ? rel : rel.slice(base.length + 1));

/** The cache file of one checkout. Throws on an id that is not `w-main` / `w-<12 hex>`. */
export function usagesCachePath(home, checkoutId) {
  if (!ID_RE.test(String(checkoutId ?? ""))) throw new Error(`invalid checkout id: ${checkoutId}`);
  return join(home, REGISTRY_REL, "checkouts", `${checkoutId}.usages.json`);
}

function engineOf(root, base, fsLike) {
  const has = (rel) => {
    try {
      return fsLike.existsSync(join(root, base, rel));
    } catch {
      return false;
    }
  };
  if (has("project.godot")) return "godot";
  if (has("Assets") || has("ProjectSettings")) return "unity";
  return "web";
}

/** Refs in one text file: [[target, line, kind]]. Pure. */
export function parseRefs(engine, resRel, text) {
  const out = [];
  const lines = String(text ?? "").split(/\r?\n/);
  const dir = posix.dirname(resRel);
  lines.forEach((raw, i) => {
    const line = i + 1;
    const seen = new Set();
    const add = (target, kind) => {
      if (seen.has(target)) return;
      seen.add(target);
      out.push([target, line, kind]);
    };
    if (engine === "godot") {
      for (const m of raw.matchAll(RES_RE)) add(`res:${pathKey(m[0].slice(6))}`, "res");
      if (resRel.endsWith(".gd"))
        for (const p of loadPathsIn(raw))
          if (!/^[a-z]+:\/\//.test(p))
            add(`res:${pathKey(posix.normalize(posix.join(dir, p)))}`, "res");
      if (!/^\[gd_(?:scene|resource)\b/.test(raw))
        for (const m of raw.matchAll(UID_RE)) add(`uid:${m[0]}`, "uid");
    } else if (engine === "unity") {
      for (const m of raw.matchAll(GUID_RE)) add(`guid:${m[1].toLowerCase()}`, "guid");
    } else {
      const lits = [...raw.matchAll(LITERAL_RE)].map((m) => m[2]);
      for (const m of raw.matchAll(CSS_URL_RE)) lits.push(m[1]);
      for (const lit of lits) {
        const b = baseOf(lit);
        if (b.includes(".")) add(`base:${pathKey(b)}`, "path");
      }
    }
  });
  return out;
}

function readState(path, ctxKey, fsLike) {
  const raw = readJson(path, fsLike);
  const ok = raw?.v === USAGES_VERSION && raw.ctx === ctxKey;
  const files = new Map();
  for (const [rel, f] of Object.entries((ok && raw.files) || {}))
    if (f && Number.isFinite(f.size) && Number.isFinite(f.mtimeMs) && Array.isArray(f.refs))
      files.set(rel, { size: f.size, mtimeMs: f.mtimeMs, g: f.g ?? 0, refs: f.refs });
  const list = (a) => (ok && Array.isArray(a) ? a.filter((x) => typeof x === "string") : []);
  return {
    ctx: ctxKey,
    g: ok && Number.isInteger(raw.g) ? raw.g : 0,
    running: ok && raw.running === true,
    queue: list(raw?.queue),
    pending: list(raw?.pending),
    files,
  };
}

function bodyOf(s, meta) {
  const files = {};
  for (const rel of [...s.files.keys()].sort()) files[rel] = s.files.get(rel);
  const { ctx, g, running, queue, pending } = s;
  return { v: USAGES_VERSION, ctx, ...meta, g, running, queue, pending, files };
}

export function usageIndex(home, checkout, opts = {}) {
  const { deadline = Infinity, fsLike = nodeFs, now = Date.now } = opts;
  const path = usagesCachePath(home, checkout?.id);
  const root = checkout.root;
  const ctx = opts.ctx ?? locationContext(home);
  const base = !ctx.gameDir || escapesDir(ctx.gameDir) ? "." : ctx.gameDir;
  const engine = engineOf(root, base, fsLike);
  const exts = EXTS[engine];
  const s = readState(path, JSON.stringify([base, engine]), fsLike);
  const before = JSON.stringify(bodyOf(s, { engine, base }));
  const lstat = fsLike.lstatSync ?? fsLike.statSync;
  const abs = (rel) => (rel === "." ? root : join(root, rel));
  const wanted = (rel) =>
    exts.has(extOf(rel)) &&
    (engine !== "web" || under(base, rel) === "index.html" || under(base, rel).startsWith("src/"));

  if (!s.running) {
    const top = engine === "web" ? [joinRel(base, "src")] : [base];
    Object.assign(s, { running: true, g: s.g + 1, queue: top, pending: [] });
    if (engine === "web") s.pending.push(joinRel(base, "index.html"));
  }
  let units = 0;
  const outOfTime = () => units > 0 && now() >= deadline;

  while (s.queue.length && !outOfTime()) {
    const dir = s.queue.shift();
    units++;
    let names = [];
    try {
      if (!lstat(abs(dir)).isDirectory()) continue;
      names = fsLike.readdirSync(abs(dir));
      if (
        dir !== base &&
        (names.includes(".git") || (engine === "godot" && names.includes(".gdignore")))
      )
        continue; // a nested checkout, or a directory Godot never imports
    } catch {
      continue;
    }
    for (const name of names) {
      const rel = joinRel(dir, name);
      let st;
      try {
        st = lstat(abs(rel));
      } catch {
        continue;
      }
      if (st.isDirectory() && !SKIP_DIRS.has(name)) s.queue.push(rel);
      else if (st.isFile() && wanted(rel)) s.pending.push(rel);
    }
  }
  while (!s.queue.length && s.pending.length && !outOfTime()) {
    const rel = s.pending.shift();
    let st;
    try {
      st = lstat(abs(rel));
    } catch {
      s.files.delete(rel);
      continue;
    }
    if (!st.isFile()) {
      s.files.delete(rel);
      continue;
    }
    const prev = s.files.get(rel);
    if (prev && prev.size === st.size && prev.mtimeMs === st.mtimeMs) {
      prev.g = s.g;
      continue;
    }
    units++;
    let refs = [];
    if (st.size <= MAX_TEXT_BYTES)
      try {
        refs = parseRefs(engine, under(base, rel), fsLike.readFileSync(abs(rel), "utf8"));
      } catch {
        continue; // unreadable now: keep the old entry, the next generation tries again
      }
    s.files.set(rel, { size: st.size, mtimeMs: st.mtimeMs, g: s.g, refs });
  }
  if (!s.queue.length && !s.pending.length) {
    for (const [rel, f] of [...s.files]) if (f.g !== s.g) s.files.delete(rel);
    s.running = false;
  }

  const body = bodyOf(s, { engine, base });
  if (JSON.stringify(body) !== before) publish(home, `${checkout.id}.usages.json`, () => body);
  const refs = new Map();
  for (const [file, f] of s.files)
    for (const [target, line, kind] of f.refs) {
      if (!refs.has(target)) refs.set(target, []);
      refs.get(target).push({ file, line, kind });
    }
  return { complete: !s.running, refs, engine, base };
}

function sidecarMatch(abs, re, fsLike) {
  try {
    return re.exec(String(fsLike.readFileSync(abs, "utf8")))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** Where `rel` (checkout-relative) is referenced: [{ file, line, kind }] sorted by file, line. */
export function usagesOf(index, checkoutRoot, rel, { fsLike = nodeFs } = {}) {
  const r = String(rel ?? "").replaceAll("\\", "/");
  const base = index?.base ?? ".";
  if (!r || escapesDir(r) || (base !== "." && !r.startsWith(`${base}/`))) return [];
  const keys = [];
  if (index.engine === "godot") {
    keys.push(`res:${pathKey(under(base, r))}`);
    const uid = sidecarMatch(join(checkoutRoot, `${r}.import`), IMPORT_UID_RE, fsLike);
    if (uid) keys.push(`uid:${uid}`);
  } else if (index.engine === "unity") {
    const guid = sidecarMatch(join(checkoutRoot, `${r}.meta`), META_GUID_RE, fsLike);
    if (guid) keys.push(`guid:${guid.toLowerCase()}`);
  } else keys.push(`base:${pathKey(baseOf(r))}`);
  const byLine = new Map();
  for (const key of keys)
    for (const u of index.refs?.get(key) ?? [])
      if (u.file !== r && !byLine.has(`${u.file}:${u.line}`)) byLine.set(`${u.file}:${u.line}`, u);
  return [...byLine.values()].sort((a, b) =>
    a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line,
  );
}
