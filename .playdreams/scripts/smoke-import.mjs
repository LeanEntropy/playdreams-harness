#!/usr/bin/env node
// Post-update smoke gate: import every shipped .mjs in the INSTALLED tree and report what fails.
//
// This exists because managed-code preservation deliberately creates MIXED-VERSION installs. The
// specific hazard: a module the update preserved (because the project edited it) imports a sibling
// that DID update and moved or renamed something. Nothing else detects that, and it surfaces later
// as an ERR_MODULE_NOT_FOUND at an unrelated moment. Harness CI cannot see it — the broken pairing
// only exists in the consumer's tree.
//
// NEVER changes an exit code on the update path. The updater is the self-healing path; a warning
// that blocks updates is worse than the bug it reports.
import "./lib/script-run.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import * as os from "node:os";
import nodePath from "node:path";
import { pathToFileURL } from "node:url";
import { resolveProjectEngine } from "./game-dir.mjs";
import { execFileSync } from "./lib/env-child.mjs";

export const SMOKE_IMPORT_DIRS = [".playdreams/scripts", ".playdreams/hooks"];

// Modules that legitimately fail a standalone import belong here, not in a hard-fail.
// Measured empty against a clean install of stock — so today any failure is real signal.
export const SMOKE_IMPORT_ALLOW = new Set();

// --- engine ownership ------------------------------------------------------------------
// A module owned by ONE engine is dead weight in another engine's project: importing it there
// can only produce a warning about machinery that project will never run. STRUCTURAL first —
// a path under an engine-owned directory needs no list and stays correct as files are added.
export const SMOKE_IMPORT_ENGINE_DIRS = [
  [".playdreams/scripts/godot/", "godot"],
  [".playdreams/engines/godot/", "godot"],
  [".playdreams/engines/unity/", "unity"],
  [".playdreams/engines/web/", "web"],
];

// The fallback for engine-owned modules that live in the FLAT scripts/hooks dirs. Curated by
// what the module IS, not by what it is called — jen-fetch-web.mjs fetches CC0 art over the web
// and is engine-neutral, so it is deliberately absent. Add a file here only when it exists
// solely to serve one engine.
export const SMOKE_IMPORT_ENGINE_MODULES = new Map([
  [".playdreams/scripts/emit-godot.mjs", "godot"],
  [".playdreams/scripts/engine-reconcile.mjs", "godot"],
  [".playdreams/scripts/engine-version.mjs", "godot"],
  [".playdreams/scripts/export-android.mjs", "godot"],
  [".playdreams/scripts/install-popup-kit.mjs", "godot"],
  [".playdreams/scripts/lint-export-presets.mjs", "godot"],
  [".playdreams/scripts/run-capture.mjs", "godot"],
  [".playdreams/scripts/run-perf.mjs", "godot"],
  [".playdreams/scripts/run-smoke.mjs", "godot"],
  [".playdreams/scripts/upgrade-engine.mjs", "godot"],
  [".playdreams/hooks/engine-version-sync.mjs", "godot"],
  [".playdreams/hooks/validate-gdscript.mjs", "godot"],
  [".playdreams/scripts/emit-unity-ugui.mjs", "unity"],
  [".playdreams/scripts/emit-unity-uitoolkit.mjs", "unity"],
  [".playdreams/scripts/unity-verify-record.mjs", "unity"],
  [".playdreams/scripts/emit-web.mjs", "web"],
  [".playdreams/scripts/emit-web-css.mjs", "web"],
  [".playdreams/scripts/prototype-registry.mjs", "web"],
  [".playdreams/scripts/run-web-capture.mjs", "web"],
  [".playdreams/scripts/run-web-smoke.mjs", "web"],
  [".playdreams/scripts/web-dev-server.mjs", "web"],
  [".playdreams/scripts/web-playtest-publish.mjs", "web"],
  [".playdreams/scripts/web-run-util.mjs", "web"],
  [".playdreams/scripts/web-smoke-passes.mjs", "web"],
]);

// null = engine-neutral (checked in every project).
export function moduleEngine(rel) {
  const p = String(rel).replaceAll("\\", "/");
  for (const [prefix, eng] of SMOKE_IMPORT_ENGINE_DIRS) if (p.startsWith(prefix)) return eng;
  return SMOKE_IMPORT_ENGINE_MODULES.get(p) ?? null;
}

// Fail CLOSED on an unknown engine: an engine-owned module is not checked unless the project is
// known to be that engine. The neutral core — the overwhelming majority — is always checked.
export function moduleAppliesTo(rel, engine) {
  const owner = moduleEngine(rel);
  return owner === null || owner === engine;
}

export function smokeImportTargets(
  root,
  {
    dirs = SMOKE_IMPORT_DIRS,
    readdir = readdirSync,
    exists = existsSync,
    // Omitted → resolved from the project on disk, so the updater's plain smokeImport(cwd) is
    // engine-aware without the caller knowing. Pass an engine (or an explicit null) to override.
    engine = undefined,
  } = {},
) {
  const forEngine = engine === undefined ? resolveProjectEngine(root) : engine;
  const out = [];
  for (const d of dirs) {
    const abs = nodePath.join(root, d);
    if (!exists(abs)) continue;
    const walk = (rel) => {
      for (const e of readdir(nodePath.join(root, rel), { withFileTypes: true })) {
        const childRel = `${rel}/${e.name}`.replaceAll("\\", "/");
        if (e.isDirectory()) walk(childRel);
        else if (e.name.endsWith(".mjs") && !e.name.endsWith(".test.mjs")) out.push(childRel);
      }
    };
    walk(d);
  }
  return out.filter((p) => !SMOKE_IMPORT_ALLOW.has(p) && moduleAppliesTo(p, forEngine)).sort();
}

// --- what may be EXECUTED --------------------------------------------------------------
// Importing a module runs its top-level code. For the harness's OWN (managed) modules that code
// stops short of main(): each CLI gates its tail behind an entrypoint guard (isEntrypoint or
// `entry && import.meta.url === pathToFileURL(entry).href`), and under `node -e`
// process.argv[1] is undefined, so the guard is false. entrypoint-guard.test.mjs enforces that
// guard on every managed script and hook. A project keeps its own scripts in the same folder and
// owes no such guard: an import once ran a project's level-curation script, which spawned
// headless Godot and rewrote its levels. So only a module the installed manifest manages is
// imported; a project-owned file only gets `node --check`, which parses and never executes.
// Import (not --check) stays for managed modules because what this gate catches — a preserved
// module importing a sibling that moved, or a named export that is gone — is a LINK error, and
// --check does not resolve imports.
export function readManifest(root) {
  try {
    return JSON.parse(
      readFileSync(nodePath.join(root, ".playdreams", "template-manifest.json"), "utf8"),
    );
  } catch {
    return null; // no or unreadable manifest: nothing is known to be the harness's
  }
}

export function isManagedModule(rel, manifest) {
  const m = manifest?.managed;
  if (!m) return false;
  const p = String(rel).replaceAll("\\", "/");
  const under = (dirs) => (dirs ?? []).some((d) => p.startsWith(String(d).replace(/\/*$/, "/")));
  if (under(m.excludeDirectories)) return false;
  return (m.files ?? []).includes(p) || under(m.directories);
}

// Printed by the child after its last import. A module that calls process.exit at top level ends
// the child early — with exit 0 that would read as a pass and hide every module after it in the
// batch — so a run counts as passing only when its stdout carries this line.
export const SMOKE_DONE = "__PD_SMOKE_DONE__";

// The updater needs a synchronous answer, so ONE helper process runs the groups for it, at most this
// many at once (more gave no gain under load). 1 switches the helper off.
const MAX_CHILDREN = 4;

// Runs under `node -e`, its job on stdin; prints one JSON list, true = that group passed. The time
// is checked too: execFile reports no error when a module has exited but a process it left behind
// kept the output open past the limit, and execFileSync does.
const HELPER_CODE = `
let text = "";
for await (const chunk of process.stdin.setEncoding("utf8")) text += chunk;
const { codes, node, timeout, limit, done, lib } = JSON.parse(text);
const { execFile } = await import(lib);
const options = { timeout, killSignal: "SIGKILL", windowsHide: true };
const runGroup = (code) => new Promise((finish) => {
  const start = performance.now();
  execFile(node, ["--input-type=module", "-e", code], options, (error, out) => {
    finish(!error && performance.now() - start < timeout && out.includes(done));
  }).stdin.end();
});
const results = [];
let next = 0;
const worker = async () => {
  for (let i = next++; i < codes.length; i = next++) results[i] = await runGroup(codes[i]);
};
await Promise.all(Array.from({ length: limit }, worker));
console.log(JSON.stringify(results));
`;

// [] when the helper cannot be used or trusted: the caller then runs every group itself.
function groupsPassed(codes, { root, node, timeoutMs, helper }) {
  const cores = os.availableParallelism?.() ?? os.cpus().length;
  const limit = Math.min(MAX_CHILDREN, cores, codes.length);
  if (limit < 2) return [];
  const lib = new URL("./lib/env-child.mjs", import.meta.url).href;
  try {
    const out = execFileSync(node, ["--input-type=module", "-e", helper], {
      cwd: root,
      encoding: "utf8",
      input: JSON.stringify({ codes, node, timeout: timeoutMs, limit, done: SMOKE_DONE, lib }),
      timeout: (Math.ceil(codes.length / limit) + 1) * timeoutMs, // one round in reserve
      stdio: ["pipe", "pipe", "pipe"],
    });
    const list = JSON.parse(out);
    return list.length === codes.length && list.every((v) => typeof v === "boolean") ? list : [];
  } catch {
    return [];
  }
}

// Imported in a CHILD process, not in-process: a module with a top-level throw or exit cannot take
// the updater down, a top-level exit is caught by the missing sentinel, and a hang (an infinite
// top-level await) is bounded by the timeout. A batch that fails either way — a throw or no
// sentinel — is retried one module at a time.
export function smokeImport(
  root,
  {
    targets,
    run,
    check,
    manifest,
    timeoutMs = 20000,
    batch = 40,
    node = process.execPath,
    engine,
    helper = HELPER_CODE, // tests pass a broken one
  } = {},
) {
  const all = targets ?? smokeImportTargets(root, { engine });
  const known = manifest === undefined ? readManifest(root) : manifest;
  const list = all.filter((p) => isManagedModule(p, known));
  const projectOwned = all.filter((p) => !isManagedModule(p, known));
  const parse =
    check ??
    ((p) =>
      execFileSync(node, ["--check", nodePath.join(root, p)], {
        cwd: root,
        encoding: "utf8",
        timeout: timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
      }));
  const exec =
    run ??
    ((code) =>
      execFileSync(node, ["--input-type=module", "-e", code], {
        cwd: root,
        encoding: "utf8",
        timeout: timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
      }));
  const importCode = (paths) =>
    [
      ...paths.map(
        (p) => `await import(${JSON.stringify(pathToFileURL(nodePath.join(root, p)).href)});`,
      ),
      `console.log(${JSON.stringify(SMOKE_DONE)});`,
    ].join("\n");
  // null on success, else the most useful line of stderr.
  const firstLine = (fn) => {
    try {
      fn();
      return null;
    } catch (e) {
      const lines = String(e.stderr || e.message || "")
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      return lines.find((l) => /Error|error:/.test(l)) || lines[0] || "check failed";
    }
  };
  const attempt = (paths) => {
    let out;
    const message = firstLine(() => {
      out = exec(importCode(paths));
    });
    if (message !== null) return message;
    if (String(out ?? "").includes(SMOKE_DONE)) return null;
    return "exited during import (process.exit at top level?) before the import finished";
  };
  // Kept apart from `failures`: a project's own broken file is not something the update did.
  const projectFailures = [];
  for (const p of projectOwned) {
    const message = firstLine(() => parse(p));
    if (message !== null) projectFailures.push({ path: p, message });
  }

  const failures = [];
  // Batched: one child per module over ~180 modules is minutes of process spawn on Windows.
  // A batch the helper did not pass runs again here, then one-by-one, so the report names the
  // actual culprit rather than the batch it happened to sit in.
  const slices = [];
  for (let i = 0; i < list.length; i += batch) slices.push(list.slice(i, i + batch));
  const job = { root, node, timeoutMs, helper };
  const passed = run ? [] : groupsPassed(slices.map(importCode), job);
  for (const [i, slice] of slices.entries()) {
    if (passed[i] === true || attempt(slice) === null) continue;
    for (const p of slice) {
      const message = attempt([p]);
      if (message !== null) failures.push({ path: p, message });
    }
  }
  return { checked: all.length, parseOnly: projectOwned.length, failures, projectFailures };
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  const root = process.argv[2] || process.cwd();
  const { checked, parseOnly, failures, projectFailures } = smokeImport(root);
  const engine = resolveProjectEngine(root);
  console.log(
    `[smoke-import] engine=${engine ?? "unknown"} — checked ${checked} module(s) (${parseOnly} project-owned, parse-only), ${failures.length} failed`,
  );
  for (const f of failures) console.log(`  ${f.path} — ${f.message}`);
  for (const f of projectFailures) console.log(`  (project file) ${f.path} — ${f.message}`);
  process.exit(0); // reporting only, by design
}
