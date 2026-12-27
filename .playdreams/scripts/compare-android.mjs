#!/usr/bin/env node
// What is different between two finished Android builds, for example before and after a Godot upgrade:
//
//   node .playdreams/scripts/compare-android.mjs <old.apk|aab> <new.apk|aab>
//
// Size, permissions, Android versions, native libraries and Godot plugins. Give two APKs or two AABs.
// It only reads the two files and builds nothing. A difference is information, not an error.
// Exit 0 compared (also when a part could not be read: it says so), 2 the files cannot be compared.
import "./lib/script-run.mjs";
import { statSync } from "node:fs";
import path from "node:path";
import { listAabEntries } from "./audit-package-io.mjs";
import { dumpManifest } from "./bundletool.mjs";
import { isEntrypoint } from "./entrypoint.mjs";
import { readAabManifest } from "./lib/aab-read.mjs";
import { apkTools, readApkManifest } from "./lib/apk-read.mjs";
import { spawnSync } from "./lib/env-child.mjs";
import { resolveEnv } from "./lib/env-layers.mjs";
import { findAll, kids } from "./manifest-xml.mjs";
import { repoRoot } from "./paths.mjs";
import { EXIT } from "./verdict.mjs";

const run = (cmd, args) => spawnSync(cmd, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });

// The tools the harness has already: a missing bundletool is said, not downloaded.
async function manifestOf(file, kind, env) {
  if (kind === ".aab") {
    const dump = (f, o) => dumpManifest(f, { ...o, allowFetch: false });
    const r = await readAabManifest({ file, env, dump });
    return r.problem
      ? {
          problem: `${r.problem}. Get bundletool with: node .playdreams/scripts/bundletool.mjs resolve`,
        }
      : r;
  }
  const tools = apkTools(env);
  return tools.problem ? tools : readApkManifest({ file, tools, run });
}

const PLUGIN = /^org\.godotengine\.plugin\.(?:v\d+\.)?(.+)$/;
const names = (nodes) => [...new Set(nodes.map((n) => n.attrs["android:name"]).filter(Boolean))];

/** The facts of a manifest (the node shape of manifest-xml.mjs) that are compared. */
export function manifestFacts(manifest) {
  const sdk = kids(manifest, "uses-sdk")[0]?.attrs ?? {};
  return {
    version: `${manifest.attrs["android:versionName"] ?? "?"} (${manifest.attrs["android:versionCode"] ?? "?"})`,
    minSdk: sdk["android:minSdkVersion"],
    targetSdk: sdk["android:targetSdkVersion"],
    permissions: names([
      ...kids(manifest, "uses-permission"),
      ...kids(manifest, "uses-permission-sdk-23"),
    ]),
    plugins: names(findAll(manifest, "meta-data"))
      .map((n) => PLUGIN.exec(n)?.[1])
      .filter(Boolean),
  };
}

/** → { size, libs, version, minSdk, targetSdk, permissions, plugins } or, unread, { size, libs, problem }. */
export async function buildFacts(file, { env, read = manifestOf } = {}) {
  const kind = path.extname(file).toLowerCase();
  const libs = listAabEntries(file)
    .map((n) => /^(?:[^/]+\/)?lib\/([^/]+\/[^/]+\.so)$/.exec(n)?.[1])
    .filter(Boolean);
  const r = await read(file, kind, env);
  const facts = r.manifest ? manifestFacts(r.manifest) : { problem: r.problem };
  return { size: statSync(file).size, libs, ...facts };
}

const mb = (n) => `${(n / 1e6).toFixed(1)} MB`;
const pair = (title, a, b) =>
  a === b
    ? `${title}: ${a ?? "not set"}, the same`
    : `${title}: ${a ?? "not set"} -> ${b ?? "not set"}`;
function list(title, a, b) {
  const [added, gone] = [b.filter((x) => !a.includes(x)), a.filter((x) => !b.includes(x))];
  if (!added.length && !gone.length) return [`${title}: the same (${b.length})`];
  return [
    `${title}:`,
    ...added.sort().map((x) => `  new:  ${x}`),
    ...gone.sort().map((x) => `  gone: ${x}`),
  ];
}

/** Two results of buildFacts as text lines. */
export function compareFacts(a, b) {
  const by = b.size - a.size;
  const out = [
    `Size: ${mb(a.size)} -> ${mb(b.size)} (${by < 0 ? "-" : "+"}${mb(Math.abs(by))})`,
    ...list("Native libraries", a.libs, b.libs),
  ];
  const problems = [a.problem && `old file: ${a.problem}`, b.problem && `new file: ${b.problem}`];
  if (a.problem || b.problem)
    return [
      ...out,
      "Not compared: version, Android versions, permissions and Godot plugins, because the app's manifest could not be read.",
      ...problems.filter(Boolean).map((p) => `  ${p}`),
    ];
  return [
    ...out,
    pair("Version", a.version, b.version),
    pair("Oldest Android version (minSdk)", a.minSdk, b.minSdk),
    pair("Target Android version (targetSdk)", a.targetSdk, b.targetSdk),
    ...list("Permissions", a.permissions, b.permissions),
    ...list("Godot Android plugins", a.plugins, b.plugins),
  ];
}

/** → { code, lines } */
export async function compareBuilds(files, opts = {}) {
  const no = (m) => ({ code: EXIT.unverifiable, lines: [m] });
  const kinds = files.map((f) => path.extname(f).toLowerCase());
  if (files.length !== 2 || !kinds.every((k) => k === ".apk" || k === ".aab"))
    return no("give two files: the old build, then the new one (.apk or .aab)");
  if (kinds[0] !== kinds[1])
    return no("give two APKs or two AABs: the two kinds are packed differently");
  const facts = [];
  for (const f of files)
    try {
      facts.push(await buildFacts(f, opts));
    } catch (e) {
      return no(`${f} cannot be read: ${e.message}`);
    }
  return { code: EXIT.pass, lines: compareFacts(...facts) };
}

if (isEntrypoint(import.meta.url)) {
  const { env } = resolveEnv({ root: repoRoot(import.meta.url), warn: () => {} });
  const r = await compareBuilds(process.argv.slice(2), { env });
  (r.code ? console.error : console.log)(`[compare-android] ${r.lines.join("\n")}`);
  process.exitCode = r.code;
}
