// tool-refresh-jobs — the network and spawn work of tool currency. Runs ONLY inside the detached
// refresh-scheduler child, never on the banner path:
//   tool-latest   upstream versions + publish dates for every tool the project uses — npm registry
//                 (`time` gives the release age), OpenUPM, GitHub releases (godotengine/godot)
//   cli-versions  global CLIs and guided tools, re-read only when their identity (realpath+mtime)
//                 changed: a package.json beside the npm shim, the JDK `release` file, else `--version`
// Fetches are time-boxed; a failure throws (scheduler retries in 1 h). Never npx / `npm view`
import nodeFs from "node:fs";
import nodePath from "node:path";
import { resolveJdk } from "./android-toolchain.mjs";
import { candidatePaths as blenderPaths, probe as blenderProbe } from "./blender-bin.mjs";
import { execFileSyncCmd } from "./lib/env-child.mjs";
import { loadEnvInto } from "./lib/env-layers.mjs";
import { EXTERNAL_DIR, insideRoot, realHop, shimPackage } from "./lib/local-pkg.mjs";
import { isRelease, RELEASE_HEADERS, releaseDoc, releasesUrl } from "./lib/tool-release.mjs";
import { resolvePosixCommand, resolveWinCommand } from "./lib/win-cmd.mjs";
import { STATE_DIR } from "./paths.mjs";
import { CLI_CACHE, detectTools, projectContext } from "./tool-detect.mjs";
import { projectUses, TOOLS, toolById } from "./tool-registry.mjs";
import { parseVersion } from "./tool-versions.mjs";

export const LATEST_CACHE = `${STATE_DIR}/tool-latest.json`;
export const FETCH_TIMEOUT_MS = 30_000;
const KEEP_VERSIONS = 60;
// The mcp-external tools (MCP servers, unity-mcp-cli) are read here only as a GLOBAL install: the
// version from the package.json behind the PATH shim, never `--version` (that would start a server).
// tool-detect prefers a project-local reading over this one.
const NPM_IDS = Object.keys(TOOLS).filter((id) => TOOLS[id].tree === EXTERNAL_DIR);
const CLI_IDS = ["codex", "blender", "jdk", "fastlane", ...NPM_IDS];

const readJson = (p) => {
  try {
    return JSON.parse(nodeFs.readFileSync(p, "utf8").replace(/^﻿/, ""));
  } catch {
    return null;
  }
};
export function writeJsonAtomic(p, data) {
  nodeFs.mkdirSync(nodePath.dirname(p), { recursive: true });
  const tmp = `${p}.${process.pid}.tmp`;
  nodeFs.writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`);
  nodeFs.renameSync(tmp, p);
}

export async function getJson(url, { fetchFn, timeoutMs = FETCH_TIMEOUT_MS, headers = {} }) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchFn(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": "playdreams-harness-tool-currency",
        ...headers,
      },
      signal: ctrl.signal,
    });
    if (!res?.ok) throw new Error(`HTTP ${res?.status} for ${url}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/**
 * npm-shaped packument (npm registry, OpenUPM) → newest-first [{version, publishedAt, integrity?}].
 * `integrity` (the registry's dist.integrity) lets an offline `tool-currency.mjs install` pin a
 * cached version exactly as an online one would.
 */
export function versionsFromPackument(doc, parser = "semver") {
  const time = doc?.time && typeof doc.time === "object" ? doc.time : {};
  const versions = Object.keys(doc?.versions ?? time).filter((v) => parseVersion(parser, v));
  return versions
    .map((version) => {
      const integrity = doc?.versions?.[version]?.dist?.integrity;
      return {
        version,
        publishedAt: typeof time[version] === "string" ? time[version] : null,
        ...(typeof integrity === "string" ? { integrity } : {}),
      };
    })
    .sort((a, b) => (Date.parse(b.publishedAt) || 0) - (Date.parse(a.publishedAt) || 0))
    .slice(0, KEEP_VERSIONS);
}

/** GitHub releases → [{version, publishedAt}] for stable (non-prerelease, non-draft) releases. */
export function versionsFromReleases(list) {
  return (Array.isArray(list) ? list : [])
    .filter((r) => r && !r.draft && !r.prerelease && typeof r.tag_name === "string")
    .map((r) => ({ version: r.tag_name.replace(/^v/, ""), publishedAt: r.published_at ?? null }))
    .filter((r) => parseVersion("godot", r.version))
    .slice(0, KEEP_VERSIONS);
}

const enc = (pkg) => String(pkg).replace("/", "%2f");

/** Upstream versions for one registered tool, or null when it has no latest source. Throws on failure. */
export async function fetchLatest(tool, { fetchFn = globalThis.fetch, timeoutMs } = {}) {
  const src = tool?.latest;
  if (!src) return null;
  if (src.source === "npm")
    return versionsFromPackument(
      await getJson(`https://registry.npmjs.org/${enc(src.pkg)}`, { fetchFn, timeoutMs }),
    );
  if (src.source === "openupm")
    return versionsFromPackument(
      await getJson(`https://package.openupm.com/${src.pkg}`, { fetchFn, timeoutMs }),
    );
  if (isRelease(tool))
    return versionsFromPackument(
      releaseDoc(
        tool,
        await getJson(releasesUrl(tool), { fetchFn, timeoutMs, headers: RELEASE_HEADERS }),
      ),
      tool.parser,
    );
  if (src.source === "github-releases")
    return versionsFromReleases(
      await getJson(`https://api.github.com/repos/${src.repo}/releases?per_page=50`, {
        fetchFn,
        timeoutMs,
        headers: { Accept: "application/vnd.github+json" },
      }),
    );
  return null;
}

/**
 * The tool-latest job: fetch every used tool's upstream versions (one fetch per tool, in parallel).
 * Successes are written even when another tool failed; it throws after writing if any failed.
 */
export async function toolLatestJob(
  root,
  { fetchFn = globalThis.fetch, now = Date.now(), timeoutMs } = {},
) {
  const { readings } = detectTools(root);
  const ids = [...new Set(readings.map((r) => r.id))].filter(
    (id) => toolById(id)?.latest && !toolById(id).hidden,
  );
  const file = nodePath.join(root, LATEST_CACHE);
  const cache = readJson(file) ?? {};
  const tools = { ...(cache.tools ?? {}) };
  const failed = [];
  await Promise.all(
    ids.map(async (id) => {
      try {
        const versions = await fetchLatest(TOOLS[id], { fetchFn, timeoutMs });
        if (versions)
          tools[id] = {
            versions,
            fetchedAt: new Date(now).toISOString(),
            source: TOOLS[id].latest.source,
          };
      } catch (e) {
        failed.push(`${id}: ${e?.message ?? e}`);
      }
    }),
  );
  writeJsonAtomic(file, { ...cache, tools, checkedAt: new Date(now).toISOString() });
  if (failed.length) throw new Error(`tool-latest: ${failed.join("; ")}`);
  return { fetched: ids.length - failed.length };
}

function statId(fs, p) {
  try {
    const real = fs.realpathSync(p);
    return `${real}|${fs.statSync(real).mtimeMs}`;
  } catch {
    return null;
  }
}

/** The npm package version behind a global shim (lib/local-pkg.mjs shimPackage), or null. */
export const shimPackageJson = (shim, pkg, fs = nodeFs) =>
  shimPackage(shim, pkg, fs)?.pj.version ?? null;

const firstVersion = (text) => /(\d+\.\d+(?:\.\d+)?)/.exec(String(text ?? ""))?.[1] ?? null;

// insideRoot lives in lib/local-pkg.mjs (the launch resolver uses it per hop); re-exported here.
export { insideRoot };

// Every hit — PATH, explicit env path, install dir — is canonicalized and refused inside the project.
function locate(id, { env, fs, root }) {
  const outside = (p) => (p && !insideRoot(p, root, fs) ? realHop(fs, p) : null);
  const which = (cmd) =>
    process.platform === "win32"
      ? resolveWinCommand(cmd, { env, fs, cwd: root })
      : resolvePosixCommand(cmd, { env, fs, cwd: root });
  if (id === "jdk") {
    const home = outside(resolveJdk(env, (p) => fs.existsSync(p)));
    return home ? nodePath.join(home, "release") : null;
  }
  if (id === "blender") {
    for (const c of blenderPaths(process.platform, env)) {
      const hit = outside(/[\\/]/.test(c) ? (fs.existsSync(c) ? c : null) : which(c));
      if (hit) return hit;
    }
    return null;
  }
  return outside(which(TOOLS[id].bin ?? id));
}

/** Blender's version from its install layout (a `<major>.<minor>` dir beside the binary), no spawn. */
export function blenderLayoutVersion(bin, fs = nodeFs) {
  const found = [];
  for (const d of [nodePath.dirname(bin), nodePath.join(nodePath.dirname(bin), "..", "Resources")])
    try {
      for (const e of fs.readdirSync(d, { withFileTypes: true }))
        if (e.isDirectory() && /^\d+\.\d+$/.test(e.name)) found.push(e.name);
    } catch {
      /* not this layout */
    }
  const key = (v) => v.split(".").map(Number);
  found.sort((a, b) => key(b)[0] - key(a)[0] || key(b)[1] - key(a)[1]);
  return found[0] ?? null;
}

function readCliVersion(id, path, { fs, run }) {
  const t = TOOLS[id];
  if (id === "jdk")
    return /JAVA_VERSION="([^"]+)"/.exec(fs.readFileSync(path, "utf8"))?.[1] ?? null;
  if (t.pkg) {
    const v = shimPackageJson(path, t.pkg, fs);
    if (v || NPM_IDS.includes(id)) return v; // an MCP server is never started to ask
  }
  if (id === "blender") {
    const v = blenderLayoutVersion(path, fs);
    if (v) return v; // metadata first; `--version` only as the fallback
    return (
      blenderProbe(path, { run: (bin, args) => run(bin, args) })?.text?.replace(
        /^Blender\s+/,
        "",
      ) ?? null
    );
  }
  return firstVersion(run(path, ["--version"]));
}

const defaultRun = (file, args) =>
  execFileSyncCmd(file, args, {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });

/** The cli-versions job: re-read a tool only when its identity changed. Returns {checked, reread}. */
export function cliVersionsJob(
  root,
  { fs = nodeFs, env = null, run = defaultRun, now = Date.now() } = {},
) {
  const e = env ?? loadEnvInto(root, { ...process.env });
  const ctx = projectContext(root, { fs });
  const file = nodePath.join(root, CLI_CACHE);
  const prev = readJson(file)?.tools ?? {};
  const tools = {};
  let reread = 0;
  for (const id of CLI_IDS) {
    if (!projectUses(TOOLS[id], ctx)) continue;
    const path = locate(id, { env: e, fs, root });
    if (!path) {
      tools[id] = { found: false, checkedAt: new Date(now).toISOString() };
      continue;
    }
    const identity = statId(fs, path);
    if (identity && prev[id]?.identity === identity && prev[id]?.found) {
      tools[id] = prev[id];
      continue;
    }
    let version = null;
    try {
      version = readCliVersion(id, path, { fs, run });
    } catch {
      /* unreadable — recorded as found with no version (unknown) */
    }
    reread++;
    const from = NPM_IDS.includes(id) ? { from: version ? "global" : "path" } : {};
    tools[id] = {
      found: true,
      version,
      identity,
      path,
      ...from,
      checkedAt: new Date(now).toISOString(),
    };
  }
  writeJsonAtomic(file, { ...readJson(file), tools, checkedAt: new Date(now).toISOString() });
  return { checked: Object.keys(tools).length, reread };
}
