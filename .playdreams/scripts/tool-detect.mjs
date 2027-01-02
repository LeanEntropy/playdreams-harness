// tool-detect — the read-only inventory of external tools THIS project uses (engine from
// config/scope-state, declared targets, installed at all). Every reading is labelled
//   resolved  what is actually installed (a package's own package.json, a source.properties)
//   declared  what a manifest asks for (UPM manifest, a lockfile/range, ProjectVersion.txt)
//   unknown   present but unreadable.
// A tool that is not installed yields no reading: missing tools are preflight's concern.
// BANNER-SAFE: file reads only — no spawn, no network. Godot comes from engine-version-cache.json
// (read only; never resolveEngineVersionCached, which can spawn), the global CLIs and guided tools
// from the cli-versions cache the refresh job writes.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { resolveSdk } from "./android-toolchain.mjs";
import { gameDirRel, projectEngine } from "./game-dir.mjs";
import { bridgeSettingOf } from "./lib/editor-bridge.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { EXTERNAL_DIR, resolveExternal, resolve as resolvePkg } from "./lib/local-pkg.mjs";
import { STATE_DIR } from "./paths.mjs";
import { projectUses, TOOLS } from "./tool-registry.mjs";
import { rangeFloor } from "./tool-versions.mjs";

export const ENGINE_CACHE = `${STATE_DIR}/engine-version-cache.json`;
export const CLI_CACHE = `${STATE_DIR}/tool-cli-versions.json`;
const WEB_DEPS = ["phaser", "three", "vite", "playwright", "biome", "typescript"];
const UPM_REF = /^(file:|git[+:@]|https?:|ssh:)|\.git(#|$)/i;

const rel = (root, p) => nodePath.relative(root, p).replaceAll("\\", "/") || ".";

function reader(fs) {
  const json = (p) => {
    try {
      return JSON.parse(fs.readFileSync(p, "utf8").replace(/^﻿/, ""));
    } catch {
      return null;
    }
  };
  const text = (p) => {
    try {
      return fs.readFileSync(p, "utf8");
    } catch {
      return null;
    }
  };
  const dirs = (p) => {
    try {
      return fs
        .readdirSync(p, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name);
    } catch {
      return [];
    }
  };
  return { json, text, dirs, exists: (p) => fs.existsSync(p) };
}

/** The project context: engine, targets, lane, game root, editor-bridge setting. */
export function projectContext(root, { fs = nodeFs } = {}) {
  const r = reader(fs);
  const cfg = r.json(nodePath.join(root, ".playdreams/config.json"));
  const state = r.json(nodePath.join(root, STATE_DIR, "scope-state.json"));
  const codex = r.text(nodePath.join(root, ".codex/config.toml"));
  return {
    engine: projectEngine(cfg, state),
    editorBridge: bridgeSettingOf(cfg),
    targets: Array.isArray(state?.targets) ? state.targets : null,
    mcpServers:
      typeof codex === "string"
        ? [...codex.matchAll(/^\s*\[mcp_servers\.([\w-]+)\]/gm)].map((m) => m[1])
        : null,
    lane: state?.lane ?? "production",
    gameRoot: nodePath.join(root, gameDirRel(cfg)),
    enabled: cfg?.toolCurrency?.enabled !== false,
  };
}

const reading = (id, version, label, source, extra = {}) => ({
  id,
  key: extra.where ? `${id}@${extra.where}` : id,
  name: TOOLS[id].name,
  version: version ?? null,
  label,
  source,
  ...extra,
});

// The project-owned mcp-external tools read the ACTIVE tree through the one resolver; while a
// project's migration is unfinished the old mcp-servers copy is read as a labelled fallback.
function npmTree(root, id, fs) {
  const t = TOOLS[id];
  const hit =
    t.tree === EXTERNAL_DIR
      ? resolveExternal(t.pkg, t.bin, { root, fs, legacy: true })
      : resolvePkg(t.pkg, t.bin, { tree: nodePath.join(root, t.tree), fs });
  if (!hit) return [];
  const note = hit.from === "legacy" ? { note: "old mcp-servers copy (migration unfinished)" } : {};
  return [
    reading(id, hit.version, "resolved", rel(root, hit.dir), { identity: hit.identity, ...note }),
  ];
}

function upm(root, ctx, r) {
  const t = TOOLS["unity-plugin"];
  const pk = nodePath.join(ctx.gameRoot, "Packages");
  const lock = r.json(nodePath.join(pk, "packages-lock.json"))?.dependencies?.[t.pkg];
  const decl = r.json(nodePath.join(pk, "manifest.json"))?.dependencies?.[t.pkg];
  if (!lock && !decl) return [];
  const src = rel(root, pk);
  const ref = (v) => ({
    ref: String(v),
    noOffer: true,
    note: "Git or file: reference — no version, no offer",
  });
  if (lock?.source && lock.source !== "registry")
    return [
      reading("unity-plugin", null, "declared", `${src}/packages-lock.json`, ref(lock.version)),
    ];
  if (lock?.version && !UPM_REF.test(lock.version))
    return [reading("unity-plugin", lock.version, "resolved", `${src}/packages-lock.json`)];
  if (typeof decl === "string" && UPM_REF.test(decl))
    return [reading("unity-plugin", null, "declared", `${src}/manifest.json`, ref(decl))];
  if (typeof decl === "string")
    return [reading("unity-plugin", decl, "declared", `${src}/manifest.json`)];
  return [reading("unity-plugin", null, "unknown", src)];
}

function unityEditor(root, ctx, r) {
  const p = nodePath.join(ctx.gameRoot, "ProjectSettings", "ProjectVersion.txt");
  const txt = r.text(p);
  if (txt == null) return [];
  const v = /^m_EditorVersion:\s*(\S+)/m.exec(txt)?.[1] ?? null;
  return [
    reading("unity-editor", v, v ? "declared" : "unknown", rel(root, p), {
      note: "project editor version — not necessarily the running editor",
    }),
  ];
}

function godot(root, r) {
  const c = r.json(nodePath.join(root, ENGINE_CACHE));
  const v = c?.version?.full ?? null;
  if (!c) return [];
  return [
    reading("godot", v, v ? "resolved" : "unknown", ENGINE_CACHE, {
      note: "cached binary version",
    }),
  ];
}

export function webDirs(root, ctx, r) {
  const out = new Set();
  if (r.exists(nodePath.join(ctx.gameRoot, "package.json"))) out.add(ctx.gameRoot);
  const protos = nodePath.join(root, "prototypes");
  for (const d of r.dirs(protos))
    if (r.exists(nodePath.join(protos, d, "package.json"))) out.add(nodePath.join(protos, d));
  return [...out];
}

function webDeps(root, ctx, r, fs) {
  const out = [];
  for (const dir of webDirs(root, ctx, r)) {
    const pj = r.json(nodePath.join(dir, "package.json")) ?? {};
    const declared = { ...pj.dependencies, ...pj.devDependencies };
    const lock = r.json(nodePath.join(dir, "package-lock.json"));
    const where = rel(root, dir);
    for (const id of WEB_DEPS) {
      const pkg = TOOLS[id].pkg;
      if (!(pkg in declared)) continue;
      const hit = resolvePkg(pkg, null, { tree: dir, fs });
      if (hit) {
        out.push(reading(id, hit.version, "resolved", `${where}/node_modules`, { where }));
        continue;
      }
      const locked = lock?.packages?.[`node_modules/${pkg}`]?.version;
      if (locked)
        out.push(reading(id, locked, "declared", `${where}/package-lock.json`, { where }));
      else {
        const floor = rangeFloor(declared[pkg]);
        out.push(
          reading(id, floor, floor ? "declared" : "unknown", `${where}/package.json`, {
            where,
            spec: declared[pkg],
          }),
        );
      }
    }
  }
  return out;
}

const prop = (txt, k) =>
  new RegExp(`^${k.replace(".", "\\.")}\\s*=\\s*(.+)$`, "m").exec(txt ?? "")?.[1]?.trim() ?? null;

/** Each installed Android SDK component as its own reading, from its source.properties. */
export function androidComponents(sdk, r) {
  if (!sdk) return [];
  const out = [];
  const one = (id, dir, where) => {
    const txt = r.text(nodePath.join(dir, "source.properties"));
    if (txt == null) return;
    const v = prop(txt, "Pkg.Revision");
    out.push(reading(id, v, v ? "resolved" : "unknown", `${where}/source.properties`, { where }));
  };
  const cl = nodePath.join(sdk, "cmdline-tools");
  for (const d of r.dirs(cl))
    one("android-cmdline-tools", nodePath.join(cl, d), `cmdline-tools/${d}`);
  one("android-platform-tools", nodePath.join(sdk, "platform-tools"), "platform-tools");
  const bt = nodePath.join(sdk, "build-tools");
  for (const d of r.dirs(bt)) one("android-build-tools", nodePath.join(bt, d), `build-tools/${d}`);
  const pf = nodePath.join(sdk, "platforms");
  for (const d of r.dirs(pf)) {
    const txt = r.text(nodePath.join(pf, d, "source.properties"));
    if (txt == null) continue;
    const api = prop(txt, "AndroidVersion.ApiLevel");
    out.push(
      reading(
        "android-platform",
        api,
        api ? "resolved" : "unknown",
        `platforms/${d}/source.properties`,
        { where: `platforms/${d}`, revision: prop(txt, "Pkg.Revision") },
      ),
    );
  }
  return out;
}

function cliCached(root, ctx, r, have = new Set()) {
  const cache = r.json(nodePath.join(root, CLI_CACHE))?.tools ?? {};
  const out = [];
  for (const [id, e] of Object.entries(cache)) {
    if (!Object.hasOwn(TOOLS, id) || !projectUses(TOOLS[id], ctx) || !e?.found) continue;
    if (have.has(id)) continue; // resolved from the project's own tree: the global copy is not used
    const note =
      e.from === "global"
        ? "global install (used as-is; cached by the refresh job)"
        : e.from === "path"
          ? "on PATH, version unreadable (used as-is)"
          : "cached by the refresh job";
    const source = e.from ? `${e.from} (cli-versions cache)` : "cli-versions cache";
    out.push(
      reading(id, e.version ?? null, e.version ? "resolved" : "unknown", source, {
        note,
        ...(e.from ? { from: e.from } : {}),
      }),
    );
  }
  return out;
}

/** Every reading for the project at `root`. Never throws; an unreadable source just yields nothing. */
export function detectTools(root, { fs = nodeFs, env = null } = {}) {
  const r = reader(fs);
  const ctx = projectContext(root, { fs });
  const out = [];
  const safe = (fn) => {
    try {
      out.push(...fn());
    } catch {
      /* one source failing never hides the others */
    }
  };
  // Every project-owned external tool (context7, the active editor bridge, figma, unity-mcp-cli).
  for (const id of Object.keys(TOOLS).filter((i) => TOOLS[i].tree === EXTERNAL_DIR))
    if (projectUses(TOOLS[id], ctx)) safe(() => npmTree(root, id, fs));
  if (ctx.engine === "unity") {
    safe(() => upm(root, ctx, r));
    safe(() => unityEditor(root, ctx, r));
  }
  if (ctx.engine === "godot") safe(() => godot(root, r));
  if (ctx.engine === "web") safe(() => webDeps(root, ctx, r, fs));
  if (ctx.targets?.includes("android"))
    safe(() => {
      const e = env ?? loadEnvInto(root, { ...process.env });
      return androidComponents(
        resolveSdk(e, (p) => fs.existsSync(p)),
        r,
      );
    });
  safe(() => cliCached(root, ctx, r, new Set(out.map((o) => o.id))));
  return { context: ctx, readings: out };
}
