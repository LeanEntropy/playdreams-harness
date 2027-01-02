// godot-import — the ONE headless import warmup every Godot runner shares (run-smoke, run-capture,
// run-perf, run-fidelity, conformance-run) and the engine behind the sanctioned CLI godot-import.mjs.
//
// Why a warmup at all: a new `class_name` script (GUT's own GutTest included) is invisible to a
// headless run until an import pass registers it in .godot/global_script_class_cache.cfg — the run
// then fails with "Could not find type X", which reads like a code bug and is not one.
//
// What changed from the five hand-rolled copies (I275, I022, I243, I317, I332):
//   * OWN TIMEOUT. The pass has its own budget (lib/time-limits.mjs: it may run while it shows signs of
//     life, and a big project needs far more than 10 minutes). It used to borrow
//     the run's budget, so a 50 s capture budget killed a cold 3-minute import and the run that
//     followed failed on an unregistered class instead of on anything real.
//   * COMPLETENESS IS CHECKED, NOT ASSUMED. A non-zero exit, a timeout, a still-absent `.godot/`,
//     or a `class_name` under res:// still absent from the class cache after the pass is
//     `unverifiable` — the run that follows would be judging a half-imported project. Assets left
//     without a `.import` sidecar only WARN (`unimported`): a project can disable an importer
//     (FBX) or an asset can fail to import, so a missing sidecar is not proof the pass broke.
//   * THIS pass must have reached its end (import-finish.mjs). A crash after that only warns.
//   * STALENESS IS DECIDABLE. importCacheStatus() says whether a warmup is needed at all, so a
//     runner (run-capture) can skip a multi-minute pass on a warm project.
// The child is supervised by long-run (what it started is ended with it).
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { crashed } from "./godot-export-run.mjs";
import {
  CRASH_NOTE,
  failedNote,
  finishStamp,
  importedFiles,
  lostNote,
  NO_LIST_NOTE,
} from "./import-finish.mjs";
import { findBrokenSidecars, repairSidecars } from "./import-sidecar.mjs";
import { longRun } from "./long-run.mjs";
import { spawnSmokeChild, tailLines } from "./smoke-child.mjs";
import { timeLimits } from "./time-limits.mjs";

export const DEFAULT_IMPORT_TIMEOUT_MS = timeLimits().totalMs;
export const CLASS_CACHE_REL = path.join(".godot", "global_script_class_cache.cfg");
// `class_name X` at line start, optionally behind annotations (`@tool class_name X`).
const CLASS_NAME_RE = /^(?:@\w+\s+)*class_name\s+([A-Za-z_]\w*)/gm;
const CACHE_CLASS_RE = /"class"\s*:\s*&?"([^"]+)"/g;
// Asset types Godot imports into a `<file>.import` sidecar. An asset with no sidecar has never
// been imported, so a windowed run that loads it is reading a stale cache.
const IMPORTED_EXT = new Set(
  ".png .jpg .jpeg .webp .svg .bmp .tga .wav .ogg .mp3 .glb .gltf .fbx .obj .ttf .otf .woff .woff2".split(
    " ",
  ),
);

// Pure: argv for the headless import pass.
export function importArgs(projectDir) {
  return ["--headless", "--path", projectDir, "--import"];
}

// Every file under the project, as res:// relative paths with forward slashes. Follows Godot's own
// scan rules: hidden entries (".godot", ".git", ...) and any directory holding `.gdignore` are skipped.
export function projectFiles(projectDir) {
  const out = [];
  const walk = (abs, rel) => {
    let entries;
    try {
      entries = readdirSync(abs, { withFileTypes: true });
    } catch {
      return;
    }
    if (rel && entries.some((e) => e.name === ".gdignore")) return;
    for (const e of entries) {
      if (e.name.startsWith(".")) continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(path.join(abs, e.name), r);
      else out.push(r);
    }
  };
  walk(projectDir, "");
  return out.sort();
}

// Pure: GDScript with a leading BOM dropped and every comment and string body (", ', """, ''';
// backslash escapes; prefixes like r/&/^ need nothing) blanked to spaces, newlines kept — so a
// line-start scan sees code only. A minimal lexer pass, not a parser.
export function codeOnly(source) {
  const s = String(source).replace(/^﻿/, "");
  const blank = (t) => t.replace(/[^\n]/g, " ");
  let out = "";
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === "#") {
      const end = s.indexOf("\n", i);
      const stop = end === -1 ? s.length : end;
      out += blank(s.slice(i, stop));
      i = stop;
    } else if (c === '"' || c === "'") {
      const q = s.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < s.length && !s.startsWith(q, j) && !(q.length === 1 && s[j] === "\n"))
        j += s[j] === "\\" ? 2 : 1;
      if (s.startsWith(q, j)) j += q.length;
      out += blank(s.slice(i, j));
      i = j;
    } else {
      out += c;
      i++;
    }
  }
  return out;
}

// Pure: the class names a GDScript source declares (strings and comments never count).
export function declaredClassNames(source) {
  return [...codeOnly(source).matchAll(CLASS_NAME_RE)].map((m) => m[1]);
}

// Pure: the class names a global_script_class_cache.cfg registers.
export function cachedClassNames(cfgText) {
  return new Set([...String(cfgText).matchAll(CACHE_CLASS_RE)].map((m) => m[1]));
}

// Is the import cache stale? `stale:true` when the project has a `class_name` the class cache does
// not register, an importable asset with no `.import` sidecar, or no `.godot/` at all. A directory
// with no project.godot is not a Godot project: `{ project:false, stale:false }` (nothing to warm).
export function importCacheStatus(projectDir) {
  if (!existsSync(path.join(projectDir, "project.godot")))
    return { project: false, stale: false, declared: 0, missing: [], unimported: [] };
  const files = projectFiles(projectDir);
  const cachePath = path.join(projectDir, CLASS_CACHE_REL);
  const cacheExists = existsSync(cachePath);
  // An existing cache that cannot be read is stale AND named (cacheUnreadable): the runners turn it
  // into an unverifiable import result, never a throw.
  let cached = new Set();
  let cacheUnreadable = null;
  try {
    if (cacheExists) cached = cachedClassNames(readFileSync(cachePath, "utf8"));
  } catch (e) {
    cacheUnreadable = `${CLASS_CACHE_REL} is unreadable: ${e.code ?? e.message}`;
  }
  const names = new Set();
  for (const f of files.filter((x) => x.endsWith(".gd"))) {
    try {
      for (const n of declaredClassNames(readFileSync(path.join(projectDir, f), "utf8")))
        names.add(n);
    } catch {
      /* unreadable script: Godot cannot register it either */
    }
  }
  const missing = [...names].filter((n) => !cached.has(n)).sort();
  const have = new Set(files);
  const unimported = files.filter(
    (f) => IMPORTED_EXT.has(path.extname(f).toLowerCase()) && !have.has(`${f}.import`),
  );
  const godotDir = existsSync(path.join(projectDir, ".godot"));
  return {
    project: true,
    godotDir,
    stale: !godotDir || !!cacheUnreadable || missing.length > 0 || unimported.length > 0,
    cacheExists,
    ...(cacheUnreadable ? { cacheUnreadable } : {}),
    declared: names.size,
    missing,
    unimported,
  };
}

// The art tools re-render a preset correctly; an install without them only loses the bad line.
async function repairFound(projectDir, found) {
  const presets = await import("../jen-import-presets.mjs").catch(() => null);
  const fixed = repairSidecars(projectDir, { found, render: presets?.renderFor });
  console.error(`[import] repaired ${fixed.length} broken .import sidecar(s): ${fixed.join(", ")}`);
}

// Run the headless import pass and decide whether it completed. Never throws. Result:
//   { ok:true,  status:"complete", exitCode:0, declared, elapsedMs, timeoutMs, unimported?, warnings? }
//   { ok:false, status:"godot_missing" | "timeout" | "incomplete" | "cache_unreadable",
//     verdict:"unverifiable", reason, tail? }
// `statusFn` (default importCacheStatus) is injectable so the completeness check is testable alone.
export async function runGodotImport({
  godotBin,
  projectDir,
  spawnFn = spawnSmokeChild,
  timeoutMs = DEFAULT_IMPORT_TIMEOUT_MS,
  statusFn = importCacheStatus,
}) {
  const started = Date.now();
  const bad = (status, reason, extra = {}) => ({
    ok: false,
    status,
    verdict: "unverifiable",
    reason,
    timeoutMs,
    ...extra,
  });
  // A sidecar an older harness broke would hang the pass until its timeout: fix those first.
  const found = findBrokenSidecars(projectDir);
  if (found.length) await repairFound(projectDir, found);
  const before = finishStamp(projectDir);
  const pass = async () =>
    longRun(spawnFn(godotBin, importArgs(projectDir)), {
      limits: { ...timeLimits(), totalMs: timeoutMs },
      what: "the import",
      say: (line) => console.error(`[import] ${line}`),
    });
  const unwritten = () => before !== null && finishStamp(projectDir) === before;
  let run;
  try {
    run = await pass();
    // A new GDExtension makes the editor restart before it imports: the second pass does the work.
    if (run.code === 0 && !run.unfinished && unwritten()) run = await pass();
  } catch (e) {
    return bad("godot_missing", `the import pass could not start: ${e}`);
  }
  const tail = tailLines(run.output);
  if (run.unfinished) return bad("timeout", run.reason, { elapsedMs: Date.now() - started, tail });
  if (run.error) return bad("godot_missing", `the import pass could not start: ${run.error}`);
  const { code } = run;
  const after = finishStamp(projectDir);
  const { failed, lost } = importedFiles(projectDir, projectFiles(projectDir));
  const crash = crashed(run) && after !== null && after !== before;
  if (code !== 0 && !crash)
    return bad(
      "incomplete",
      `the import pass exited ${code ?? run.signal} — the project is not fully imported`,
      { exitCode: code, tail },
    );
  if (unwritten())
    return bad(
      "incomplete",
      "the import pass exited 0 twice without finishing: Godot did not write its list of files",
      { exitCode: 0, tail },
    );
  if (crash && lost.length)
    return bad("incomplete", `Godot crashed during the import: ${lostNote(lost)}`, {
      exitCode: code,
      tail,
    });
  const ended = crash ? "crashed" : "exited 0";
  const st = statusFn(projectDir);
  if (st.godotDir === false)
    return bad(
      "incomplete",
      "the import pass exited 0 but wrote no .godot/ — nothing was imported",
      { exitCode: code, tail },
    );
  if (st.cacheUnreadable)
    return bad("cache_unreadable", `the import pass ${ended} but ${st.cacheUnreadable}`, {
      exitCode: code,
      tail,
    });
  if (st.missing?.length)
    return bad(
      "incomplete",
      `the import pass ${ended} but ${st.missing.length} class_name(s) are still absent from ${CLASS_CACHE_REL}: ${st.missing.join(", ")}`,
      { exitCode: code, missing: st.missing, tail },
    );
  const gone = st.unimported ?? [];
  const warnings = [
    gone.length &&
      `${gone.length} asset(s) still have no .import sidecar (importer disabled or the asset failed to import?): ${gone.slice(0, 5).join(", ")}`,
    failed.length && failedNote(failed),
    crash && CRASH_NOTE,
    after === null && NO_LIST_NOTE,
  ].filter(Boolean);
  return {
    ok: true,
    status: "complete",
    exitCode: code,
    declared: st.declared ?? 0,
    elapsedMs: Date.now() - started,
    timeoutMs,
    ...(gone.length ? { unimported: gone } : {}),
    ...(warnings.length ? { warnings } : {}),
  };
}

// The status a RUNNER reports when its warmup failed: a box with no Godot stays godot_missing;
// anything else is import_unverifiable (exit 2 — the run never judged a fully imported project).
export function importFailure(imp) {
  return {
    status: imp.status === "godot_missing" ? "godot_missing" : "import_unverifiable",
    ok: false,
    import: imp,
    note: `[import] ${imp.reason}`,
  };
}

// Warm the cache only when importCacheStatus says it is stale (run-capture). Resolves null when no
// pass was needed or the pass completed, else the runner failure result (importFailure). The
// warnings of a completed pass go to stderr: stdout is the runner's own report.
export async function warmupIfStale({ statusFn = importCacheStatus, projectDir, ...opts }) {
  if (!statusFn(projectDir).stale) return null;
  const imp = await runGodotImport({ projectDir, statusFn, ...opts });
  for (const w of imp.warnings ?? []) console.error(`[import] ${w}`);
  return imp.ok ? null : importFailure(imp);
}
