// GODOT-ONLY. Every store below is Godot's (config engineVersions.godot, engine-maps/godot.json,
// scope-state, project.godot).
// Write a CHOSEN engine version into every per-project store. Only $upgrade-engine calls it, on the
// user's word: a session start never does (lib/engine-mismatch.mjs tells the user instead).
// Idempotent: each function returns only what actually changed (empty ⇒ already aligned).
// Never touches version-stamped provenance or the MCP fallback default.
// ALL STORES OR NONE: every store is read and its new content computed before the first write, and a
// failed write restores the ones already written. It never lowers ANY store unless the caller asks
// (allowDowngrade — only $upgrade-engine --downgrade does) — no PIN, that is: the config file and the
// engine map are MIRRORS (install seeds the one, the harness ships the other with no version, null)
// and follow the pins; only project.godot and a RESOLVED scope-state record are the project's own
// truth.
import "./lib/script-run.mjs";
import nodeFs from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import { isNewGameSeed } from "./engine-detect.mjs";
import { resolveGameRoot } from "./game-dir.mjs";
import {
  classifyVersion,
  compareEngineVersions,
  invalidVersionMessage,
  isProjectVerified,
  parseEngineVersion,
  setEngineVersion as setConfigVersion,
  untestedNote,
} from "./lib/engine-version.mjs";
import { exportTemplatesDir } from "./preflight.mjs";
import { setEngineVersion } from "./scope-state.mjs";

const CONFIG = ".playdreams/config.json";
const ENGINE_MAP = ".playdreams/engine-maps/godot.json";
const SCOPE_STATE = ".playdreams/var/state/scope-state.json";
const FEATURES_RE = /^(config\/features=PackedStringArray\()([^)\r\n]*)(\))/m;
const VERSION_TOKEN = /^\d+\.\d+(?:\.\d+)?$/;

// Swap ONLY the version element of config/features — wherever it sits in the list ("C#" first is
// common) — preserving the render backend and every other feature. found:false ⇔ a features line
// with no version token (or no features line at all: hasLine false).
export function rewriteProjectFeatures(text, majorMinor) {
  const m = FEATURES_RE.exec(text);
  if (!m) return { text, changed: false, found: false, hasLine: false };
  let found = false;
  let changed = false;
  const list = m[2].replace(/"([^"]*)"/g, (q, v) => {
    if (found || !VERSION_TOKEN.test(v)) return q;
    found = true;
    if (v !== majorMinor) changed = true;
    return `"${majorMinor}"`;
  });
  const out = `${text.slice(0, m.index)}${m[1]}${list}${m[3]}${text.slice(m.index + m[0].length)}`;
  return { text: out, changed, found, hasLine: true };
}

// The version token of project.godot's config/features (anywhere in the list), or null.
function featuresVersion(text) {
  const m = FEATURES_RE.exec(text);
  const tok = m && [...m[2].matchAll(/"([^"]*)"/g)].find((t) => VERSION_TOKEN.test(t[1]));
  return tok ? tok[1] : null;
}

// The version in the GAME's own file: project.godot config/features (major.minor of its version token;
// the empty starter project does not count), or null.
export function gameFileVersion(root, fsLike = nodeFs) {
  const pg = join(resolveGameRoot(root), "project.godot");
  if (!fsLike.existsSync(pg)) return null;
  const text = String(fsLike.readFileSync(pg, "utf8"));
  const v = isNewGameSeed(text) ? null : featuresVersion(text);
  return v ? v.split(".").slice(0, 2).join(".") : null;
}

// The version the PROJECT declares: the game's own file first, else config.json's godot entry. null
// when neither says.
export function projectGodotVersion(root, fsLike = nodeFs) {
  const own = gameFileVersion(root, fsLike);
  if (own) return own;
  const p = join(root, CONFIG);
  if (!fsLike.existsSync(p)) return null;
  try {
    const cfg = JSON.parse(fsLike.readFileSync(p, "utf8"));
    const v = cfg.engineVersions?.godot ?? cfg.engineVersion;
    return typeof v === "string" && v !== "" ? v : null;
  } catch {
    return null;
  }
}

// Read every present store and compute its content at majorMinor. Throws `<rel>: <why>` for a store
// that cannot be read or rewritten (malformed JSON, a features line with no version token), so the
// caller writes nothing. → [{ rel, path, text, version, next, pin }] (next === text ⇒ aligned; pin ⇒
// a project-owned version that sets the high-water mark).
function planStores(root, majorMinor, fsLike) {
  const stores = [];
  const json = (rel, path, versionOf, nextOf, pinOf = () => false) => {
    if (!fsLike.existsSync(path)) return;
    const text = String(fsLike.readFileSync(path, "utf8"));
    let obj;
    try {
      obj = JSON.parse(text);
    } catch (e) {
      throw new Error(`${rel}: unreadable JSON (${e.message})`);
    }
    const version = versionOf(obj);
    const next = version === majorMinor ? text : `${JSON.stringify(nextOf(obj), null, 2)}\n`;
    stores.push({ rel, path, text, version, next, pin: pinOf(obj) });
  };
  json(
    CONFIG,
    join(root, CONFIG),
    (c) => c.engineVersions?.godot ?? c.engineVersion,
    (c) => setConfigVersion(c, "godot", majorMinor, { root, fsLike }),
  );
  json(
    ENGINE_MAP,
    join(root, ENGINE_MAP),
    (m) => m.engineVersion,
    (m) => ({ ...m, engineVersion: majorMinor }),
  );
  json(
    SCOPE_STATE,
    join(root, SCOPE_STATE),
    (s) => s.engine?.engineVersion,
    (s) => setEngineVersion(s, majorMinor),
    // The intake seed (engineGate "pending") is the harness default, not a project decision.
    (s) => s.engine?.engineGate === "resolved",
  );
  const pg = join(resolveGameRoot(root), "project.godot");
  if (fsLike.existsSync(pg)) {
    const text = String(fsLike.readFileSync(pg, "utf8"));
    const r = rewriteProjectFeatures(text, majorMinor);
    if (r.hasLine && !r.found)
      throw new Error("project.godot: config/features carries no version token to reconcile");
    if (r.hasLine)
      stores.push({
        rel: "project.godot",
        path: pg,
        text,
        version: featuresVersion(text),
        next: r.text,
        pin: true,
      });
  }
  return stores;
}

// The highest version any PIN holds (its major.minor key), or null when none parses.
function highestPin(stores) {
  let best = null;
  for (const s of stores.filter((x) => x.pin)) {
    const p = parseEngineVersion("godot", s.version);
    if (p && !p.legacy && (!best || compareEngineVersions("godot", p.key, best) > 0)) best = p.key;
  }
  return best;
}

// Reconcile the per-project ACTIVE-version pins to majorMinor: ALL stores or NONE. Returns
// { changed } (relative paths); { changed: [], refused } for an invalid / below-floor version;
// { changed: [], older: { binary, project } } when majorMinor is below the HIGHEST pin (project =
// that pin's version) — no store is lowered below a pin unless the caller passes allowDowngrade; or
// { changed: [], failed } when a store cannot be read or written (every written store restored).
// dryRun: the same checks, no write — { changed: [], pending } names what a real run would change.
export function reconcileVersionStores({
  root = ".",
  majorMinor,
  fsLike = nodeFs,
  allowDowngrade = false,
  dryRun = false,
} = {}) {
  const cls = classifyVersion("godot", majorMinor, { root, fsLike });
  if (cls === "invalid" || cls === "below-floor")
    return { changed: [], refused: invalidVersionMessage("godot", majorMinor) };
  let stores;
  try {
    stores = planStores(root, majorMinor, fsLike);
  } catch (e) {
    return { changed: [], failed: `${e.message} — no store changed` };
  }
  const highest = highestPin(stores);
  if (!allowDowngrade && highest && compareEngineVersions("godot", majorMinor, highest) < 0)
    return { changed: [], older: { binary: majorMinor, project: highest } };
  const writes = stores.filter((s) => s.next !== s.text);
  if (dryRun) return { changed: [], pending: writes.map((w) => w.rel) };
  const touched = [];
  try {
    for (const w of writes) {
      touched.push(w);
      fsLike.writeFileSync(w.path, w.next);
    }
  } catch (e) {
    const at = touched.at(-1).rel;
    const lost = [];
    for (const w of [...touched].reverse()) {
      try {
        fsLike.writeFileSync(w.path, w.text);
      } catch {
        lost.push(w.rel);
      }
    }
    const tail = lost.length ? `; could NOT restore ${lost.join(", ")}` : " — every store restored";
    return { changed: [], failed: `${at}: ${e.message}${tail}` };
  }
  return { changed: writes.map((w) => w.rel) };
}

// Are the export templates for the TARGET version installed? (footgun #5 — Godot loads ONLY the dir
// whose name matches the running build, e.g. 4.7.stable.)
export function checkTargetTemplates({ env = process.env, full, fsLike = nodeFs } = {}) {
  const dir = exportTemplatesDir(env, process.platform, fsLike.existsSync);
  return { ok: !!(dir && fsLike.existsSync(join(dir, full))), dir, expected: full };
}

// RETIRED: it wrote the stock validation-rules.json, which turned a shipped file non-stock. Any
// version ≥ the floor is accepted now, and a project promotes one with $upgrade-engine's
// engine-verified record (lib/engine-version.mjs recordVerified). Kept as a no-op export so an older
// copy of upgrade-engine.mjs still links.
export function expandSupportedSet() {
  return { changed: [] };
}

// The SessionStart notice for an engine version newer than the harness tested. The line repeats every
// session until $upgrade-engine records a passing verification; the telemetry event fires ONCE per
// (project, engine, version), remembered in UNTESTED_SEEN_REL. A throwing emit never blocks a session.
export const UNTESTED_SEEN_REL = ".playdreams/var/state/engine-untested-seen.json";
export function untestedEngineNotice({
  root,
  engine = "godot",
  version,
  fsLike = nodeFs,
  emit = () => {},
}) {
  const note = untestedNote(engine, version, { root, fsLike });
  if (!note || isProjectVerified(root, engine, version, { fsLike })) return "";
  const file = join(root, UNTESTED_SEEN_REL);
  let seen = {};
  try {
    const v = JSON.parse(fsLike.readFileSync(file, "utf8"));
    if (v && typeof v === "object" && !Array.isArray(v)) seen = v;
  } catch {
    /* absent or unparseable → {} */
  }
  const key = `${engine}@${version}`;
  if (!(key in seen)) {
    seen[key] = new Date().toISOString();
    fsLike.mkdirSync(dirname(file), { recursive: true });
    fsLike.writeFileSync(file, `${JSON.stringify(seen, null, 2)}\n`);
    try {
      emit({ engine, version, versionClass: "untested-forward" });
    } catch {
      /* telemetry never blocks a session */
    }
  }
  return `[engine] ${note}`;
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  console.error("engine-reconcile.mjs is a library; use $upgrade-engine.");
  process.exit(2);
}
