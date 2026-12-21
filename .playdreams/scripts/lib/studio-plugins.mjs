// Studio plugins: OPTIONAL add-ons only a harness dev checkout carries, loaded by the studio host
// worker and the playdreams MCP server. Nothing here is a plugin; with no plugin loaded every export
// below answers as if this module did not exist (the core action list, no page scripts, no
// extensions), so a game project and the public tree behave exactly as before.
//
// A plugin loads only when ALL of these hold (checked before any plugin code is imported):
//   1. the root is a real dev checkout: lib/private-overlay.mjs finds its private overlay;
//   2. the local opt-in: PD_STUDIO_PLUGINS=1 in the environment, or the untracked marker file
//      `.studio-plugins-enabled` in the dev dir. A clone carries neither;
//   3. containment: the overlay, the plugin dir and every declared file resolve (realpath) inside
//      the overlay, so no link can point a plugin outside it;
//   4. its plugin.json is valid: id, action names (no core collision), declared assets that exist.
// Then plugin.mjs is imported; its exported action names must equal the declared ones. A plugin that
// fails any check is dropped with one stderr line and the studio still starts. Plugin code is trusted
// dev code: these checks stop accidental activation and misconfiguration; they are not a sandbox.
//
//   loadStudioPlugins(root, { env, fsLike, coreNames, importFn, log }) -> Promise<plugin[]>
//   withPlugins(actions) -> actions plus every loaded plugin's actions (actions itself when none)
//   pluginScriptTags(prefix) -> "" or "\n<script type=module …>" per declared entry script
//   pluginExtensions() -> [{ id, summary, cli }] (empty when none)
import nodeFs from "node:fs";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { registerAssetMap } from "../sprite-studio-shell-assets.mjs";
import { DEV_MARKER, findPrivateOverlay, OVERLAY_DIR } from "./private-overlay.mjs";

const PLUGIN_DIR = [".playdreams", "scripts", "studio-plugins"];
const OPT_IN_FILE = ".studio-plugins-enabled";
const ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
const ACTION_RE = /^(studio|art|char)_[a-z_]+$/;
const LEAF_RE =
  /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*\.(js|css|png|json)$/;

let loaded = Object.freeze([]);
const unregisters = [];

const inside = (dir, p) => p === dir || p.startsWith(dir + nodePath.sep);

/** The local opt-in: the environment flag, else the untracked marker in the dev dir. */
export function optedIn(root, { env = process.env, fsLike = nodeFs } = {}) {
  if (env.PD_STUDIO_PLUGINS === "1") return true;
  if (env.PD_STUDIO_PLUGINS === "0") return false;
  try {
    return fsLike.existsSync(nodePath.join(root, DEV_MARKER[0], OPT_IN_FILE));
  } catch {
    return false;
  }
}

function validManifest(m, dirName, coreNames) {
  if (!m || typeof m !== "object") return "plugin.json is not an object";
  if (!ID_RE.test(String(m.id)) || m.id !== dirName) return "id must match its directory";
  if (!Array.isArray(m.actions) || !m.actions.every((a) => ACTION_RE.test(String(a))))
    return "actions must be studio_/art_/char_ names";
  const clash = m.actions.find((a) => coreNames.has(a));
  if (clash) return `action ${clash} collides with a core action`;
  for (const k of ["assets", "entryScripts"])
    if (m[k] !== undefined && !(Array.isArray(m[k]) && m[k].every((x) => LEAF_RE.test(String(x)))))
      return `${k} must be plugin-relative file names`;
  if ((m.entryScripts ?? []).some((s) => !(m.assets ?? []).includes(s)))
    return "every entry script must be a declared asset";
  return null;
}

async function loadOne(dir, name, { fsLike, coreNames, importFn }) {
  const real = fsLike.realpathSync(nodePath.join(dir, name));
  if (!inside(dir, real) || real === dir) throw new Error("resolves outside the plugin dir");
  const manifest = JSON.parse(fsLike.readFileSync(nodePath.join(real, "plugin.json"), "utf8"));
  const bad = validManifest(manifest, name, coreNames);
  if (bad) throw new Error(bad);
  for (const leaf of [...(manifest.assets ?? []), "plugin.mjs"]) {
    const abs = fsLike.realpathSync(nodePath.join(real, ...leaf.split("/")));
    if (!inside(real, abs)) throw new Error(`${leaf} resolves outside the plugin`);
  }
  const mod = await importFn(pathToFileURL(nodePath.join(real, "plugin.mjs")).href);
  const actions = Array.isArray(mod.actions) ? mod.actions : [];
  const names = actions.map((a) => a?.name).sort();
  if (JSON.stringify(names) !== JSON.stringify([...manifest.actions].sort()))
    throw new Error("exported actions differ from plugin.json");
  return Object.freeze({
    id: manifest.id,
    dir: real,
    manifest,
    actions: Object.freeze([...actions]),
    extension: mod.extension && typeof mod.extension === "object" ? mod.extension : null,
  });
}

/** Discover, check and import the plugins under `root`'s private overlay. Replaces any earlier load. */
export async function loadStudioPlugins(root, o = {}) {
  const { env = process.env, fsLike = nodeFs, importFn = (u) => import(u) } = o;
  const log = o.log ?? ((m) => process.stderr.write(`[studio-plugins] ${m}\n`));
  resetStudioPlugins();
  let realRoot;
  try {
    realRoot = fsLike.realpathSync(root);
  } catch {
    return loaded;
  }
  const overlay = findPrivateOverlay(realRoot, { fsLike });
  if (!overlay || !optedIn(realRoot, { env, fsLike })) return loaded;
  let dir;
  try {
    if (fsLike.realpathSync(overlay) !== nodePath.join(realRoot, ...OVERLAY_DIR)) return loaded;
    dir = fsLike.realpathSync(nodePath.join(overlay, ...PLUGIN_DIR));
    if (!inside(nodePath.join(realRoot, ...OVERLAY_DIR), dir)) return loaded;
  } catch {
    return loaded;
  }
  // Lazy: the action registry imports this module, so its list is read only once a plugin may load.
  const coreNames =
    o.coreNames ??
    (await import("../playdreams-mcp/action-registry.mjs")).ACTIONS.map((a) => a.name);
  const names = new Set(coreNames);
  const out = [];
  for (const name of fsLike.readdirSync(dir).sort()) {
    if (!ID_RE.test(name)) continue;
    try {
      const p = await loadOne(dir, name, { fsLike, coreNames: names, importFn });
      if (p.actions.some((a) => names.has(a.name))) throw new Error("action name taken");
      for (const a of p.actions) names.add(a.name);
      out.push(p);
    } catch (e) {
      log(`${name} not loaded: ${String(e?.message ?? e).slice(0, 200)}`);
    }
  }
  for (const p of out) registerAssets(p, log);
  loaded = Object.freeze(out);
  return loaded;
}

/** The asset-map prefix a plugin's files are served under (`<ASSET_PREFIX><prefix>/<leaf>`). */
export const assetPrefixOf = (id) => `plugin-${id}`;

function registerAssets(p, log) {
  const files = {};
  for (const leaf of p.manifest.assets ?? []) files[leaf] = true;
  if (!Object.keys(files).length) return;
  try {
    unregisters.push(registerAssetMap(assetPrefixOf(p.id), { files, root: () => p.dir }));
  } catch (e) {
    log(`${p.id} assets not served: ${e.message}`);
  }
}

/** Drop every loaded plugin (tests; a reload). */
export function resetStudioPlugins() {
  while (unregisters.length) unregisters.pop()();
  loaded = Object.freeze([]);
}

export const studioPlugins = () => loaded;

export function withPlugins(actions) {
  if (!loaded.length) return actions;
  return [...actions, ...loaded.flatMap((p) => p.actions)];
}

export function pluginScriptTags(assetPrefix) {
  let s = "";
  for (const p of loaded)
    for (const leaf of p.manifest.entryScripts ?? [])
      s += `\n<script type="module" src="${assetPrefix}${assetPrefixOf(p.id)}/${leaf}"></script>`;
  return s;
}

export function pluginExtensions() {
  return loaded
    .filter((p) => p.extension)
    .map((p) => ({
      id: p.id,
      summary: String(p.extension.summary ?? "").slice(0, 400),
      cli: String(p.extension.cli ?? "").slice(0, 400),
    }));
}
