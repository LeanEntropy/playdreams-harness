// tool-install-pick — the read side of `tool-currency.mjs install` (lib/tool-install.mjs): which
// tools the project needs, which of them an EXISTING install already satisfies (resolve first),
// which the project record says to restore, which are new, and the version a new one gets — the
// newest stable release past the release age (registry packument, else the tool-latest cache when
// offline). The project record is `.playdreams/mcp-external/resolved.json` (+ the active lock).
// No spawn; the only network is the packument fetch.
import nodeFs from "node:fs";
import nodePath from "node:path";
import { assess, loadPolicy, newestEligible } from "../tool-compat.mjs";
import { detectTools, projectContext } from "../tool-detect.mjs";
import { LATEST_CACHE, versionsFromPackument } from "../tool-refresh-jobs.mjs";
import { projectUses, TOOLS } from "../tool-registry.mjs";
import { activeTree, EXTERNAL_DIR, lockIntegrity, resolveInstalled } from "./local-pkg.mjs";
import { readJson, writeJson } from "./mcp-external.mjs";
import { toolHealth } from "./tool-health.mjs";
import { fetchDoc, pinFor } from "./tool-plan.mjs";
import { belowFloor } from "./tool-release.mjs";

export const RESOLVED_FILE = `${EXTERNAL_DIR}/resolved.json`;
// resolveInstalled's sources, named as the record names them.
const FROM = {
  "mcp-external": "local",
  legacy: "legacy",
  global: "global",
  path: "path",
};

/** The npm-installed tools this project uses (registry `uses` × engine and targets). */
export function neededTools(root, { fs = nodeFs } = {}) {
  const ctx = projectContext(root, { fs });
  return Object.keys(TOOLS).filter(
    (id) => TOOLS[id].tree === EXTERNAL_DIR && !TOOLS[id].hidden && projectUses(TOOLS[id], ctx),
  );
}

export const readRecord = (root, fs = nodeFs) =>
  readJson(fs, nodePath.join(root, RESOLVED_FILE)) ?? {};

/** Write resolved.json only when an entry changed. Returns true when it wrote. */
export function writeRecord(root, next, fs = nodeFs) {
  const prev = readRecord(root, fs);
  if (JSON.stringify(prev) === JSON.stringify(next)) return false;
  writeJson(fs, nodePath.join(root, RESOLVED_FILE), next);
  return true;
}

/**
 * Resolve first. Each needed tool lands in one bucket:
 *   found    any existing HEALTHY install (local, legacy, global, path) — used as-is, never touched
 *   restore  nothing usable installed, but the active lock or the record holds a version for it
 *   new      nothing usable installed, nothing recorded
 * A broken or unsafe install (lib/tool-health.mjs) is not found: it is listed in `repair` and goes
 * to restore, or to a fresh install when below the security floor — a global one is never
 * "satisfied elsewhere", so a healthy local copy is added (the resolver prefers the project tree).
 */
export function classify(root, ids, { env = process.env, fs = nodeFs } = {}) {
  const tree = activeTree(root, { fs });
  const lock = readJson(fs, nodePath.join(tree, "package-lock.json"));
  const rec = readRecord(root, fs);
  const out = { found: [], restore: [], new: [], rejected: [], repair: [] };
  for (const id of ids) {
    const t = TOOLS[id];
    const { hit, rejected } = resolveInstalled(t.pkg, t.bin, { root, env, fs });
    out.rejected.push(...rejected.map((r) => `${id}: ${r}`));
    const health = hit && toolHealth(t, hit, { fs });
    if (health && (health.status === "broken" || health.status === "unsafe"))
      out.repair.push({ id, pkg: t.pkg, from: FROM[hit.from], ...health });
    else if (hit) {
      const local = hit.from === "mcp-external";
      // The lock's integrity only describes the installed copy when the versions agree; a global
      // install's comes from npm's hidden lockfile when it left one (a read, never a fetch).
      const integrity =
        local && lock?.packages?.[`node_modules/${t.pkg}`]?.version === hit.version
          ? lockIntegrity(tree, t.pkg, { fs })
          : hit.from === "global"
            ? hit.identity?.integrity
            : null;
      out.found.push({
        id,
        from: FROM[hit.from],
        version: hit.version,
        ...(integrity ? { integrity } : {}),
      });
      continue;
    }
    // The active lock is what `apply` last changed; the record also covers a tool a global install
    // satisfied on another machine (installed locally, at the same version, where it is missing).
    // Below the security floor is never restored: it installs fresh (newest past the floor).
    const l0 = lock?.packages?.[`node_modules/${t.pkg}`];
    const l = belowFloor(t, l0?.version) ? null : l0;
    const r = belowFloor(t, rec[id]?.version) ? null : rec[id];
    if (l?.version) out.restore.push({ id, version: l.version, integrity: l.integrity ?? null });
    else if (r?.version)
      out.restore.push({ id, version: r.version, integrity: r.integrity ?? null, from: r.from });
    else out.new.push({ id });
  }
  return out;
}

/**
 * The upstream versions of tool `id` and an exact pin for one of them: the registry packument
 * (a plain fetch, never `npm view`), else (offline, or the fetch failed) the project's
 * tool-latest cache. → { list, pin(version), source: "registry" | "cache" } or { error }.
 */
export async function candidates(root, id, { fetchFn = globalThis.fetch, offline, fs = nodeFs }) {
  const tool = TOOLS[id];
  let why = "offline";
  if (!offline)
    try {
      const doc = await fetchDoc(tool, { fetchFn });
      return {
        list: versionsFromPackument(doc, tool.parser),
        pin: (v) => pinFor(tool, doc, v, { fetchFn }),
        source: "registry",
      };
    } catch (e) {
      why = `registry unreachable (${e?.message ?? e})`;
    }
  const cached = readJson(fs, nodePath.join(root, LATEST_CACHE))?.tools?.[id]?.versions;
  if (!Array.isArray(cached) || !cached.length)
    return { error: `${why} and nothing cached`, offline: true };
  return {
    list: cached,
    pin: (v) => {
      const c = cached.find((x) => x.version === v);
      return c ? { version: v, integrity: c.integrity ?? null, publishedAt: c.publishedAt } : null;
    },
    source: "cache",
  };
}

// The Unity pair (D4): the CLI is the registry's project-local npm-cli; the plugin is user-installed
// in Packages/manifest.json and only READ here (tool-detect: packages-lock, else the manifest).
const CLI_ID = Object.keys(TOOLS).find(
  (id) => TOOLS[id].class === "npm-cli" && TOOLS[id].tree === EXTERNAL_DIR,
);
const major = (v) => {
  const m = /^(\d+)\./.exec(String(v ?? ""));
  return m ? Number(m[1]) : null;
};

/** The installed Unity plugin's version, or null (no plugin, or a Git/file: reference). */
export function pluginVersion(root, { fs = nodeFs } = {}) {
  const r = detectTools(root, { fs, env: {} }).readings.find((x) => x.id === "unity-plugin");
  return r?.version ?? null;
}

/**
 * The Unity pair at install is INFO ONLY — never a cap: a new unity-mcp-cli is the newest release
 * past the release age like every other tool, and an existing one is never replaced. A CLI (found
 * or just installed) whose major differs from the plugin's gets one info line naming the joint
 * offer. → { info({ id, version }) → line | null }.
 */
export function unityPair(root, { fs = nodeFs } = {}) {
  const pv = pluginVersion(root, { fs });
  const pm = major(pv);
  return {
    plugin: pv,
    info: (f) =>
      f.id === CLI_ID && pm !== null && major(f.version) !== null && major(f.version) !== pm
        ? `${f.id} ${f.version} does not share a major with the Unity plugin ${pv}. It still runs; the joint update is offered by: tool-currency.mjs plan unity-plugin`
        : null,
  };
}

/** The release age for `id` (its own override, else the policy default). */
export function ageFor(policy, id) {
  return policy?.tools?.[id]?.minReleaseAgeDays ?? policy?.defaults?.minReleaseAgeDays;
}

/**
 * The version a NEW tool gets: newestEligible over `cands` — no cap of any kind.
 * → { version, integrity, publishedAt, info: [line] } or { error }.
 */
export async function pickNew(root, id, cands, { now = Date.now(), fs = nodeFs } = {}) {
  const tool = TOOLS[id];
  const policy = loadPolicy(root, { fs });
  const list = cands.list.filter((x) => !belowFloor(tool, x.version)); // a stale cache may list them
  const c = newestEligible(tool, list, { now, ageDays: ageFor(policy, id) });
  if (!c) return { error: "no stable version is past the release age yet" };
  let pin;
  try {
    pin = await cands.pin(c.version);
  } catch (e) {
    return { error: `cannot pin ${c.version}: ${e?.message ?? e}` };
  }
  if (!pin?.integrity) return { error: `no registry integrity for ${tool.pkg}@${c.version}` };
  // min / knownBad never filter the pick: a hit is one info line.
  const v = assess({ id, version: c.version }, { policy, now });
  const info = v.status === "unsupported" ? v.reasons.map((r) => `${c.version} is ${r}`) : [];
  return { version: c.version, integrity: pin.integrity, publishedAt: pin.publishedAt, info };
}
