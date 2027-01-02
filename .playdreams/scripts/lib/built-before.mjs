// built-before — was this platform of the project ever built or released? After an update there is no
// export-smoke record yet, and that alone must not make a live game look unchecked (release-policy.mjs,
// row exportSmoke). Any one trace is enough, for its own platform only. Only file names, the export
// presets, the harness's ledgers and release logs are read. The answer is remembered, so cleaning an output
// folder does not take it back.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { parsePresets } from "../lint-export-presets.mjs";
import { readJsonSafe, STATE_DIR } from "../paths.mjs";
import { readLedger } from "../publish-ledger.mjs";
import { readRecords } from "../release-verify-core.mjs";
import { writeJsonAtomic } from "../sprite-studio-fs.mjs";
import { readBuildRecords } from "./build-verify-store.mjs";
import { resolveGameRoot } from "./game-dir-config.mjs";
import { harnessRoot } from "./repo-root.mjs";

export const BUILT_REL = `${STATE_DIR}/built-platforms.json`;
const PLATFORMS = ["android", "ios", "web", "windows"];
const STORE = { play: "android", apple: "ios" };
const OUTPUT_DIRS = [".export", "dist", "build", "builds", "export", "exports", "release", "out"];
const MAX_DEPTH = 4;
const MAX_ENTRIES = 5000;

const APP = { ".apk": "android", ".aab": "android", ".ipa": "ios", ".exe": "windows" };
/** The platform an app file is for, by its name, or null. */
export const platformOfFile = (file) =>
  APP[path.extname(String(file ?? "")).toLowerCase()] ??
  (/windows[^/\\]*\.zip$/i.test(String(file ?? "")) ? "windows" : null);

const bare = (v) => String(v ?? "").replace(/^"|"$/g, "");
const attempt = (read, fallback) => {
  try {
    return read();
  } catch {
    return fallback;
  }
};
const filled = (file) => attempt(() => statSync(file).isFile() && statSync(file).size > 0, false);

// The ledgers. A dry run and a push that failed show no release.
function* fromLedgers(root, skip) {
  const rows = attempt(() => readLedger(root), []);
  const failed = new Set(
    rows.filter((r) => r.kind === "result" && /fail|error/i.test(r.status)).map((r) => r.id),
  );
  for (const r of rows)
    if (r.kind === "publish" && r.artifact && !r.dryRun && !failed.has(r.id) && STORE[r.store])
      yield [STORE[r.store], "a store upload in the publish ledger"];
  for (const r of attempt(() => readRecords(root), []))
    if (!skip.hash || r?.artifactHash !== skip.hash)
      yield [r?.platform ?? platformOfFile(r?.artifactPath), "a build in the release record"];
  for (const { artifact } of attempt(() => readBuildRecords(root), []))
    if (artifact && (!skip.hash || `sha256:${artifact.sha256}` !== skip.hash))
      yield [platformOfFile(artifact.path), "a build in the build record"];
}

// Finished files in the usual output folders. A web build is an index.html beside its .wasm.
function* fromFolders(dir, skip) {
  let left = MAX_ENTRIES;
  const walk = function* (at, depth) {
    const entries = attempt(() => readdirSync(at, { withFileTypes: true }), []);
    const names = entries.map((e) => e.name.toLowerCase());
    if (names.includes("index.html") && names.some((n) => n.endsWith(".wasm")))
      yield ["web", "a web build in an output folder"];
    for (const e of entries) {
      if (left-- <= 0) return;
      const file = path.join(at, e.name);
      if (e.isDirectory()) {
        if (depth < MAX_DEPTH && e.name !== "node_modules") yield* walk(file, depth + 1);
      } else if (platformOfFile(e.name) && !skip.own(file) && filled(file))
        yield [platformOfFile(e.name), `${e.name} in an output folder`];
    }
  };
  for (const name of [...OUTPUT_DIRS, "android/build/build/outputs"])
    yield* walk(path.join(dir, name), 1);
}

function* fromPresets(dir, skip) {
  const cfg = attempt(() => readFileSync(path.join(dir, "export_presets.cfg"), "utf8"), "");
  for (const p of parsePresets(cfg).presets.values()) {
    const platform = bare(p.platform).toLowerCase().split(" ")[0];
    if (Number(bare(p[platform === "ios" ? "application/version" : "version/code"])) > 1)
      yield [platform, "a version code above 1 in the export preset"];
    const file = path.resolve(dir, bare(p.export_path));
    if (p.export_path && !skip.own(file) && filled(file))
      yield [platform, "the finished file of the export preset"];
  }
}

const LOG =
  /^(?:releases?|release[-_ ]?(?:log|notes|history)|store[-_ ]?(?:log|releases?))\b.*\.(?:md|txt|log|jsonl?)$/i;
const done = (where) =>
  `\\b(?:uploaded|released|published|promoted|submitted|live)\\b[^\\n]{0,80}\\b(?:${where})\\b`;
const SAID = {
  android: new RegExp(
    `\\.aab\\b|\\.apk\\b|\\bversion ?code\\W{0,3}\\d|${done("google play|play store|play console")}`,
    "i",
  ),
  ios: new RegExp(`\\.ipa\\b|${done("testflight|app store")}`, "i"),
  web: new RegExp(done("itch\\.io|web build"), "i"),
  windows: new RegExp(done("steam|windows"), "i"),
};
const NOT_YET = /\b(?:not|never|no|todo|planned|before|until|will)\b|\[ \]/i;

function* fromLogs(dir) {
  for (const at of [dir, path.join(dir, "docs"), path.join(dir, "docs/releases")])
    for (const name of attempt(() => readdirSync(at), []).filter((n) => LOG.test(n))) {
      const lines = attempt(() => readFileSync(path.join(at, name), "utf8"), "").split("\n");
      for (const platform of PLATFORMS)
        if (lines.some((l) => SAID[platform].test(l) && !NOT_YET.test(l)))
          yield [platform, `the release log ${name}`];
    }
}

// A Windows .zip lies in <out>/zip/, and the programs in <out> come from the same run.
function itself({ artifactHash: hash, artifactPath } = {}) {
  const own = artifactPath && path.resolve(artifactPath);
  const run = own && /\.zip$/i.test(own) ? path.dirname(path.dirname(own)) + path.sep : null;
  return { hash, own: (f) => path.resolve(f) === own || (run && path.resolve(f).startsWith(run)) };
}

function* traces(root, skip = itself()) {
  yield* fromLedgers(root, skip);
  const game = attempt(() => resolveGameRoot(root), root);
  for (const dir of new Set([game, root].map((d) => path.resolve(d)))) {
    yield* fromPresets(dir, skip);
    yield* fromFolders(dir, skip);
    yield* fromLogs(dir);
  }
}

function remember(root, found) {
  attempt(() => {
    const file = path.join(root, BUILT_REL);
    const at = new Date().toISOString();
    const rows = Object.entries(found).map(([p, why]) => [p, { why, at }]);
    const all = { ...Object.fromEntries(rows), ...readJsonSafe(file) };
    writeJsonAtomic(file, all, path.dirname(file));
  });
}

/**
 * Why `platform` counts as built before (a short text), or null. `except` is the build being judged
 * ({ artifactHash, artifactPath }): it is no evidence for itself. Never throws.
 */
export function builtBefore(root, platform, except) {
  if (!PLATFORMS.includes(platform)) return null;
  const skip = itself(except ?? undefined);
  for (const at of new Set([root, attempt(() => harnessRoot(root), root)])) {
    const known = readJsonSafe(path.join(at, BUILT_REL))?.[platform]?.why;
    if (known) return known;
    for (const [found, why] of traces(at, skip))
      if (found === platform) {
        remember(at, { [platform]: why });
        return why;
      }
  }
  return null;
}

/** Write down every platform with a trace. An update does this, before anybody cleans a folder. */
export function rememberBuilt(root) {
  attempt(() => {
    const found = {};
    for (const [platform, why] of traces(root))
      if (PLATFORMS.includes(platform)) found[platform] ??= why;
    if (Object.keys(found).length) remember(root, found);
  });
}
