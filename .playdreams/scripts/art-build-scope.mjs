// Build scope of one checkout (plan 2026-11-20 §4.1, §10): is a repo-relative file compiled into the
// game? Godot decides it from the project's own export presets (art-build-scope-godot.mjs); web and
// Unity by served folder (web: public/ src/ assets/ per project root; Unity: Assets/ Packages/ —
// art-served-dirs.mjs), an unknown engine by the game-dir rule; both marked approximate.
//
// The memo (per checkout root) covers ONLY what is slow to parse and rarely changes: config, the
// scope-state targets, project.godot (autoloads) and export_presets.cfg, keyed by each file's
// size + mtime. Everything else that changes inclusion is read per query from current facts: the
// `.gdignore` set, each file's `<file>.import` importer, and the scenes/resources dependency closure
// from the usage index (art-usages.mjs). Scope signature = hash(memo key, census rev, usage rev), so
// a cached answer keyed by it can never outlive an edge or an importer change.
import { createHash } from "node:crypto";
import * as nodeFs from "node:fs";
import { join, posix } from "node:path";
import {
  godotIncluded,
  godotIncludedAny,
  parseExportPresets,
  selectPresets,
} from "./art-build-scope-godot.mjs";
import { pathKey } from "./art-registry.mjs";
import { classifyLocation } from "./art-registry-media.mjs";
import { hasServedDirs, servedDirOf } from "./art-served-dirs.mjs";
import { inHarnessDevRepo } from "./lib/dev-repo.mjs";
import {
  CONFIG_PATH,
  gameDirMode,
  gameDirRel,
  projectEngine,
  SCOPE_STATE_PATH,
} from "./lib/game-dir-config.mjs";
import { escapesDir } from "./lib/win-cmd.mjs";

const MEMO_MAX = 32;
const memo = new Map(); // checkoutRoot → { key, cfgStamp, cfg, parsed }
const ALL_RESOURCES = { name: "", exportFilter: "all_resources", include: [], exclude: [] };
const IMPORTER_RE = /^importer="([^"]*)"/m;
const AUTOLOAD_RE = /^\s*[\w.]+\s*=\s*"\*?res:\/\/([^"]+)"\s*$/gm;

const norm = (p) =>
  String(p ?? "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
const sha = (v) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

function stamp(fsLike, abs) {
  try {
    const st = fsLike.statSync(abs);
    return `${st.size}:${st.mtimeMs}`;
  } catch {
    return "-";
  }
}

function readText(fsLike, abs) {
  try {
    return String(fsLike.readFileSync(abs, "utf8"));
  } catch {
    return null;
  }
}

function readJson(fsLike, abs) {
  try {
    return JSON.parse(readText(fsLike, abs) ?? "null");
  } catch {
    return null;
  }
}

function autoloadsOf(text) {
  const sec = /\[autoload\]([\s\S]*?)(?:\n\[|$)/.exec(String(text ?? ""));
  return sec ? [...sec[1].matchAll(AUTOLOAD_RE)].map((m) => pathKey(m[1])) : [];
}

function parse(root, ctx, base, targets, fsLike) {
  const resAbs = base === "." ? root : join(root, base);
  const projectText = readText(fsLike, join(resAbs, "project.godot"));
  if (projectText == null) return { engine: "game-dir", ctx, base };
  const presetsText = readText(fsLike, join(resAbs, "export_presets.cfg"));
  const all = presetsText == null ? [] : parseExportPresets(presetsText);
  const presets = selectPresets(all, targets).map((p) => ({
    ...p,
    files: p.files.map((f) => pathKey(f)),
  }));
  const listed = new Set(presets.flatMap((p) => p.files));
  return {
    engine: "godot",
    ctx,
    base,
    hasPresets: presetsText != null && all.length > 0,
    presets,
    listed,
    autoloads: autoloadsOf(projectText),
  };
}

function memoized(root, opts, fsLike) {
  const prev = memo.get(root);
  const cfgStamp = stamp(fsLike, join(root, CONFIG_PATH));
  const cfg =
    prev && prev.cfgStamp === cfgStamp ? prev.cfg : readJson(fsLike, join(root, CONFIG_PATH));
  const ctx = opts.ctx ?? {
    gameDir: gameDirRel(cfg),
    gameDirMode: gameDirMode(cfg),
    devRepo: inHarnessDevRepo(root),
    engine: projectEngine(cfg, readJson(fsLike, join(root, SCOPE_STATE_PATH))),
  };
  const dir = norm(ctx.gameDir ?? ".").replace(/\/+$/, "") || ".";
  const base = escapesDir(dir, posix) ? "." : dir;
  const resAbs = base === "." ? root : join(root, base);
  const stateStamp = stamp(fsLike, join(root, SCOPE_STATE_PATH));
  const key = JSON.stringify([
    cfgStamp,
    stateStamp,
    stamp(fsLike, join(resAbs, "project.godot")),
    stamp(fsLike, join(resAbs, "export_presets.cfg")),
    opts.targets ?? null,
    opts.ctx ?? null,
  ]);
  if (prev && prev.key === key) return { key, parsed: prev.parsed };
  const state = opts.targets ? null : readJson(fsLike, join(root, SCOPE_STATE_PATH));
  const targets = opts.targets ?? (Array.isArray(state?.targets) ? state.targets : null);
  const parsed = parse(root, ctx, base, targets, fsLike);
  memo.delete(root);
  memo.set(root, { key, cfgStamp, cfg, parsed });
  if (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value);
  return { key, parsed };
}

// Forward (file → targets) and reverse edges of a usage index, res-relative pathKeys. Cached per index.
const edgeCache = new WeakMap();
function edgesOf(usages) {
  const refs = usages?.refs;
  if (!(refs instanceof Map)) return null;
  const hit = edgeCache.get(refs);
  if (hit) return hit;
  const ubase = usages.base ?? ".";
  const fwd = new Map();
  const rev = new Map();
  const add = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v);
  const entries = [];
  for (const [target, list] of refs) {
    entries.push([target, list.map((u) => `${u.file}:${u.line}`)]);
    if (!target.startsWith("res:")) continue;
    const to = target.slice(4);
    for (const u of list) {
      const f = norm(u.file);
      const from = pathKey(ubase === "." ? f : f.slice(ubase.length + 1));
      add(fwd, from, to);
      add(rev, to, from);
    }
  }
  entries.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const out = { fwd, rev, rev_: sha([usages.complete === true, entries]) };
  edgeCache.set(refs, out);
  return out;
}

/** The build scope of one checkout. opts: { fsLike, targets, usages, census, ctx }. */
export function buildScope(checkoutRoot, opts = {}) {
  const fsLike = opts.fsLike ?? nodeFs;
  const { key, parsed } = memoized(checkoutRoot, opts, fsLike);
  const edges = parsed.engine === "godot" ? edgesOf(opts.usages) : null;
  const censusRev = opts.census?.rev ?? opts.census?.gen ?? null;
  return {
    ...parsed,
    root: checkoutRoot,
    fsLike,
    edges,
    signature: sha([key, censusRev, edges?.rev_ ?? null]),
  };
}

function gdignored(scope, resRel) {
  const segs = resRel.split("/").slice(0, -1);
  const resAbs = scope.base === "." ? scope.root : join(scope.root, scope.base);
  for (let i = 1; i <= segs.length; i++)
    try {
      if (scope.fsLike.existsSync(join(resAbs, ...segs.slice(0, i), ".gdignore"))) return true;
    } catch {}
  return false;
}

function factsOf(scope, rel, resRel) {
  const imp = readText(scope.fsLike, join(scope.root, `${rel}.import`));
  const { fwd, rev } = scope.edges ?? {};
  return {
    gdignored: gdignored(scope, resRel),
    importer: imp == null ? undefined : (IMPORTER_RE.exec(imp)?.[1] ?? undefined),
    // Godot packs autoloads in scenes/resources mode too: injected as dependencies of listed files.
    deps: (k) => [...(fwd?.get(k) ?? []), ...(scope.listed.has(k) ? scope.autoloads : [])],
    dependents: rev ? (k) => rev.get(k) ?? [] : undefined,
  };
}

const verdict = (inGame, basis, presets, reason) => ({
  inGame,
  approximate: basis === "game-dir",
  basis,
  presets,
  reason,
});

function notReason(reasons) {
  const distinct = [...new Set(Object.values(reasons))];
  if (distinct.length <= 1) return `Not in game: ${distinct[0] ?? "no export preset"}`;
  return `Not in game: ${Object.entries(reasons)
    .map(([n, r]) => `${n}: ${r}`)
    .join("; ")}`;
}

/** Is `rel` (checkout-relative) compiled into the game? */
export function inGame(scope, rel) {
  const r = norm(rel);
  if (!scope) return verdict(false, "game-dir", [], "Not in game (approximate): no build scope");
  if (scope.engine !== "godot" && hasServedDirs(scope.ctx?.engine)) {
    const c = scope.ctx;
    const dir = norm(c.gameDir ?? ".").replace(/\/+$/, "") || ".";
    const served = servedDirOf(r, dir, c.gameDirMode ?? "unset", c.engine);
    const b = served !== null && classifyLocation(r, c) === "build";
    const why = b
      ? `In game (approximate): under ${served}`
      : "Not in game (approximate): not a served folder";
    return verdict(b, "game-dir", [], why);
  }
  if (scope.engine !== "godot") {
    const b = classifyLocation(r, scope.ctx) === "build";
    return verdict(
      b,
      "game-dir",
      [],
      b
        ? "In game (approximate): under the game directory"
        : "Not in game (approximate): outside the game directory",
    );
  }
  const basis = scope.hasPresets ? "godot-presets" : "godot-no-presets";
  const inRes = scope.base === "." || r.startsWith(`${scope.base}/`);
  if (!inRes || escapesDir(r, posix) || r.split("/").includes(".."))
    return verdict(false, basis, [], "Not in game: outside res://");
  const resRel = scope.base === "." ? r : r.slice(scope.base.length + 1);
  const facts = factsOf(scope, r, resRel);
  const k = pathKey(resRel);
  if (!scope.hasPresets) {
    const v = godotIncluded(ALL_RESOURCES, k, facts);
    return v.included
      ? verdict(true, basis, [], "In game (no export presets; every importable file)")
      : verdict(false, basis, [], `Not in game: ${v.reason}`);
  }
  const v = godotIncludedAny(scope.presets, k, facts);
  const why = [...new Set(v.presets.map((n) => v.reasons[n]))].join("; ");
  return v.included
    ? verdict(true, basis, v.presets, `In game: ${v.presets.join(", ")} (${why})`)
    : verdict(false, basis, [], notReason(v.reasons));
}
