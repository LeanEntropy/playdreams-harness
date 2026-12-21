// mobile-ui-context — what mobile-ui-check needs to know about the PROJECT, derived from its files so
// nobody has to remember a flag:
//
//   mobileContext   is this a mobile game? `targets` (scope-state, via scope-state.mjs) holds android
//                   or ios -> "mobile"; a declared list without either -> "not-applicable"; an
//                   absent or unreadable ledger, or `targets` never set -> "unverifiable". Never a
//                   guess in either direction. The engine comes from config/scope-state (game-dir).
//   safeAreaRoot    does this screen sit under runtime safe-area code? Per engine:
//                     web    the emit-web fragment <slug>.html carries a `.pd-safe` box -> rooted by
//                            construction (emit-web mounts every non-bleed element in it).
//                     godot  the screen's scene <slug>.tscn — its scripts, a scene that instances it,
//                            or a script that loads it — calls DisplayServer.get_display_safe_area()
//                            (the inset pattern of _godot-responsive-layout.md).
//                     unity  the UGUI prefab <Cls>.prefab, or a prefab/scene nesting it, carries the
//                            SafeAreaFitter component (scenario-unity-mobile), matched by the GUID in
//                            SafeAreaFitter.cs.meta. UI Toolkit has no harness safe-area code to find.
//                   Not found -> the band check runs (raw canvas coordinates); the reason says why.
//                   `--safe-area-root` stays as an explicit OVERRIDE for what files cannot show
//                   (insets applied by an autoload or a parent the scan does not reach).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { sanitizeClassName, sanitizeNodeName } from "./figma/figma-sanitize.mjs";
import { projectEngine, readConfig, resolveGameRoot, SCOPE_STATE_PATH } from "./game-dir.mjs";
import { loadStateStrict, TARGETS } from "./scope-state.mjs";

export const MOBILE_TARGETS = ["android", "ios"];
const SKIP_DIRS = new Set([
  ".git",
  ".godot",
  ".import",
  "node_modules",
  "Library",
  "Temp",
  "Logs",
  "obj",
  "Build",
  "Builds",
  ".playdreams",
  ".claude",
]);
const MAX_DEPTH = 10;
const MAX_FILES = 50000;
const GODOT_SAFE = /\bget_display_safe_area\s*\(/;

/** Project root -> { status: mobile|not-applicable|unverifiable, targets, engine, why }. */
export function mobileContext(root = ".") {
  const statePath = join(root, SCOPE_STATE_PATH);
  let state;
  try {
    state = loadStateStrict(statePath);
  } catch (e) {
    return { status: "unverifiable", targets: null, engine: null, why: e.message };
  }
  const engine = projectEngine(readConfig(root), state);
  if (!state)
    return {
      status: "unverifiable",
      targets: null,
      engine,
      why: `no scope ledger at ${statePath} — cannot tell whether this is a mobile game`,
    };
  const targets = state.targets;
  if (!Array.isArray(targets))
    return {
      status: "unverifiable",
      targets: null,
      engine,
      why: "scope-state has no `targets` — the platforms were never chosen (set them: scope-state setTargets)",
    };
  const unknown = targets.filter((t) => !TARGETS.includes(t));
  if (unknown.length)
    return {
      status: "unverifiable",
      targets,
      engine,
      why: `scope-state targets holds unknown platform(s): ${unknown.join(", ")}`,
    };
  const mobile = targets.filter((t) => MOBILE_TARGETS.includes(t));
  return mobile.length
    ? { status: "mobile", targets, engine, why: `targets ${targets.join(", ")}` }
    : {
        status: "not-applicable",
        targets,
        engine,
        why: `targets ${targets.join(", ") || "none"} — no android or ios target`,
      };
}

/** Files under `dir` whose name passes `want` (bounded walk, build/cache dirs skipped). */
export function findFiles(dir, want) {
  const out = [];
  let seen = 0;
  const walk = (d, depth) => {
    if (depth > MAX_DEPTH || seen > MAX_FILES) return;
    let entries;
    try {
      entries = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      seen++;
      if (e.isDirectory()) {
        if (!SKIP_DIRS.has(e.name)) walk(join(d, e.name), depth + 1);
      } else if (want(e.name)) out.push(join(d, e.name));
    }
  };
  walk(dir, 0);
  return out.sort();
}

const read = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};
const rel = (root, p) => relative(root, p).replace(/\\/g, "/");
const rooted = (source) => ({ rooted: true, source });
const notRooted = (why) => ({ rooted: false, source: null, why });

function webRoot(game, spec) {
  const slug = sanitizeNodeName(spec.screen ?? "").toLowerCase() || "screen";
  const frags = findFiles(game, (n) => n === `${slug}.html`);
  const hit = frags.find((p) => /class="pd-safe"/.test(read(p)));
  if (hit) return rooted(`emit-web fragment ${rel(game, hit)} mounts the screen in .pd-safe`);
  return notRooted(
    frags.length
      ? `${frags.map((p) => rel(game, p)).join(", ")} has no .pd-safe box — not an emit-web fragment (re-emit it)`
      : `no emit-web fragment ${slug}.html under ${game} — emit the screen with emit-web.mjs`,
  );
}

function godotRoot(game, spec) {
  const slug = sanitizeNodeName(spec.screen ?? "").toLowerCase() || "screen";
  const scenes = findFiles(game, (n) => n === `${slug}.tscn`);
  if (!scenes.length) return notRooted(`no scene ${slug}.tscn under ${game}`);
  const resPath = (p) => `res://${rel(game, p)}`;
  const scriptsOf = (text) =>
    [...text.matchAll(/\[ext_resource[^\]]*type="Script"[^\]]*path="res:\/\/([^"]+)"/g)].map((m) =>
      join(game, m[1]),
    );
  const safeIn = (sceneFile) => {
    const text = read(sceneFile);
    if (GODOT_SAFE.test(text)) return sceneFile;
    return scriptsOf(text).find((s) => GODOT_SAFE.test(read(s))) ?? null;
  };
  const all = findFiles(game, (n) => n.endsWith(".tscn") || n.endsWith(".gd"));
  for (const scene of scenes) {
    const own = safeIn(scene);
    if (own) return rooted(`${rel(game, own)} calls get_display_safe_area() (screen's own scene)`);
    const ref = resPath(scene);
    for (const f of all) {
      if (f === scene || !read(f).includes(ref)) continue;
      const hit = f.endsWith(".gd") ? (GODOT_SAFE.test(read(f)) ? f : null) : safeIn(f);
      if (hit) return rooted(`${rel(game, hit)} calls get_display_safe_area() and hosts ${ref}`);
    }
  }
  return notRooted(
    `${scenes.map((p) => rel(game, p)).join(", ")}: no get_display_safe_area() in the scene, its scripts or a scene/script that hosts it`,
  );
}

function unityRoot(game, spec) {
  const cls = sanitizeClassName(spec.screen ?? "") || "Screen";
  const assets = join(game, "Assets");
  const prefabs = findFiles(assets, (n) => n === `${cls}.prefab`);
  if (!prefabs.length) {
    const uxml = findFiles(assets, (n) => n.toLowerCase() === `${cls.toLowerCase()}.uxml`);
    return notRooted(
      uxml.length
        ? `UI Toolkit screen ${rel(game, uxml[0])}: the harness has no UI Toolkit safe-area code to detect — pass --safe-area-root if your root applies Screen.safeArea`
        : `no UGUI prefab ${cls}.prefab under ${assets}`,
    );
  }
  const meta = findFiles(assets, (n) => n === "SafeAreaFitter.cs.meta")[0];
  const guid = meta && /^guid:\s*([0-9a-f]{32})/m.exec(read(meta))?.[1];
  if (!guid) return notRooted("no SafeAreaFitter.cs (scenario-unity-mobile) in Assets");
  const fitter = `guid: ${guid}`;
  for (const prefab of prefabs) {
    if (read(prefab).includes(fitter))
      return rooted(`${rel(game, prefab)} carries SafeAreaFitter (screen's own prefab)`);
    const pguid = /^guid:\s*([0-9a-f]{32})/m.exec(read(`${prefab}.meta`))?.[1];
    if (!pguid) continue;
    const hosts = findFiles(assets, (n) => n.endsWith(".prefab") || n.endsWith(".unity"));
    const host = hosts.find((h) => {
      const t = read(h);
      return h !== prefab && t.includes(`guid: ${pguid}`) && t.includes(fitter);
    });
    if (host) return rooted(`${rel(game, host)} nests ${cls}.prefab and carries SafeAreaFitter`);
  }
  return notRooted(
    `${prefabs.map((p) => rel(game, p)).join(", ")}: no SafeAreaFitter on the prefab or a prefab/scene nesting it`,
  );
}

/** A spec + project -> { rooted, source, why? }. `override` = the --safe-area-root flag. */
export function safeAreaRoot(spec, { root = ".", engine = null, override = false } = {}) {
  if (override) return rooted("--safe-area-root (declared by the caller)");
  const game = resolveGameRoot(root);
  if (!existsSync(game)) return notRooted(`game directory ${game} not found`);
  if (engine === "web") return webRoot(game, spec);
  if (engine === "godot") return godotRoot(game, spec);
  if (engine === "unity") return unityRoot(game, spec);
  return notRooted("engine unknown (config.json / scope-state) — cannot locate the screen");
}
