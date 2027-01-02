// view-probe — read-only views must not mutate domain state (A34; field report: read-only UI views
// bumped a revision counter and shipped undetected). ONE Godot process on an isolated user://
// (save_probe.gd, phase=views): boot, digest the domain state, then per declared view open it, settle,
// close it, settle and digest again. The game declares the views in .playdreams/config.json:
//   "persistence": { "readOnlyViews": { "target"?, "snapshot"?, "viewTarget"?,
//     "open": "<method(view)>", "close": "<method(view)>", "views": ["stats", …] } }
// `target`/`snapshot` (the node and method that return the domain state as plain data) default to
// persistence.saveProbe's; `viewTarget` (the node owning open/close) defaults to `target`.
// Verdict: true — every view left the digest unchanged; false — `changed` names the views that did;
// null — no views declared, the probe could not run, a runtime error, a stale or partial file.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_IMPORT_TIMEOUT_MS, importFailure, runGodotImport } from "./godot-import.mjs";
import { withIsolatedUser } from "./isolated-user-dir.mjs";
import { newRunId } from "./perf-screen.mjs";
import { DEFAULT_PHASE_TIMEOUT_MS, readPhaseResult, SAVE_PROBE_GD } from "./save-probe.mjs";
import { spawnSmokeChild, superviseChild } from "./smoke-child.mjs";

const METHOD_RE = /^[A-Za-z_]\w*$/;
const TARGET_RE = /^(res:\/\/\S+\.gd|\/root\/\S+)$/;
const VIEW_RE = /^[\w.-]+$/;

// Pure: the declared views, or why there are none. Absent/malformed is never a probe.
export function readViewProbeConfig(config) {
  const v = config?.persistence?.readOnlyViews;
  if (v == null)
    return { ok: false, reason: "no persistence.readOnlyViews in .playdreams/config.json" };
  const sp = config?.persistence?.saveProbe ?? {};
  const target = v.target ?? sp.target;
  const snapshot = v.snapshot ?? sp.snapshot;
  const viewTarget = v.viewTarget ?? target;
  for (const [k, t] of [
    ["target", target],
    ["viewTarget", viewTarget],
  ])
    if (typeof t !== "string" || !TARGET_RE.test(t))
      return { ok: false, reason: `readOnlyViews.${k} must be res://<file>.gd or /root/<Node>` };
  for (const [k, m] of [
    ["snapshot", snapshot],
    ["open", v.open],
    ["close", v.close],
  ])
    if (typeof m !== "string" || !METHOD_RE.test(m))
      return { ok: false, reason: `readOnlyViews.${k} must be a method name` };
  if (
    !Array.isArray(v.views) ||
    !v.views.length ||
    !v.views.every((n) => typeof n === "string" && VIEW_RE.test(n))
  )
    return {
      ok: false,
      reason: "readOnlyViews.views must be a non-empty list of view names ([A-Za-z0-9_.-])",
    };
  return {
    ok: true,
    probe: { target, snapshot, viewTarget, open: v.open, close: v.close, views: v.views },
  };
}

// Pure: the probe's argv; its own args follow a bare `--`.
export function viewProbeArgs({ projectDir, probeGd = SAVE_PROBE_GD, runId, outPath, probe }) {
  return [
    ...["--headless", "--path", projectDir, "--script", probeGd, "--"],
    ...["--phase=views", `--run-id=${runId}`, `--out=${outPath}`, `--target=${probe.target}`],
    ...[`--snapshot=${probe.snapshot}`, `--view-target=${probe.viewTarget}`],
    ...[`--open=${probe.open}`, `--close=${probe.close}`, `--views=${probe.views.join(",")}`],
  ];
}

// Pure: the tri-state from the probe's result (readPhaseResult shape plus `views`).
export function viewInvarianceVerdict(r, views) {
  if (!r?.ok) return { invariant: null, reason: `views phase: ${r?.reason ?? "did not run"}` };
  const missing = views.filter((v) => typeof r.views?.[v] !== "string");
  if (missing.length)
    return {
      invariant: null,
      reason: `the probe recorded no digest for view(s): ${missing.join(", ")}`,
    };
  const changed = views.filter((v) => r.views[v] !== r.digest);
  if (changed.length)
    return {
      invariant: false,
      changed,
      reason: `opening and closing ${changed.join(", ")} changed the domain state — a read-only view mutated it`,
    };
  return {
    invariant: true,
    changed: [],
    reason: `${views.length} read-only view(s) left the state unchanged`,
  };
}

// Run the probe on its own isolated user:// root. Resolves { status, ok, invariant, changed?, reason }.
export async function runViewProbe({
  godotBin,
  projectDir,
  probe,
  runId = newRunId(),
  probeGd = SAVE_PROBE_GD,
  timeoutMs = DEFAULT_PHASE_TIMEOUT_MS,
  importTimeoutMs = DEFAULT_IMPORT_TIMEOUT_MS,
  userDirFn,
  spawnFn: spawnFnRaw = spawnSmokeChild,
  existsFn = existsSync,
  readFileFn = (p) => readFileSync(p, "utf8"),
}) {
  const { spawnFn, finalize, dir } = withIsolatedUser(userDirFn, spawnFnRaw);
  const run = (async () => {
    if (!dir) return { status: "no_isolation", invariant: null, reason: "no isolated user dir" };
    const imp = await runGodotImport({ godotBin, projectDir, spawnFn, timeoutMs: importTimeoutMs });
    if (!imp.ok) return { ...importFailure(imp), invariant: null, reason: imp.reason };
    const outPath = path.join(dir, "view-probe.json");
    const [ex, rd] = [existsFn, readFileFn];
    let child;
    try {
      child = spawnFn(godotBin, viewProbeArgs({ projectDir, probeGd, runId, outPath, probe }));
    } catch (e) {
      return { status: "godot_missing", invariant: null, reason: String(e) };
    }
    const r = await superviseChild(child, {
      timeoutMs,
      onClose: (code, output) => {
        const base = readPhaseResult({
          phase: "views",
          runId,
          outPath,
          code: code ?? 1,
          output,
          existsFn: ex,
          readFileFn: rd,
        });
        if (!base.ok) return base;
        try {
          return { ...base, views: JSON.parse(rd(outPath)).views };
        } catch {
          return { phase: "views", ok: false, reason: "unreadable digest file" };
        }
      },
    });
    const res = r.status ? { ok: false, reason: r.status } : r;
    return { status: "ran", runId, ...viewInvarianceVerdict(res, probe.views) };
  })();
  const r = await finalize(run);
  r.ok = r.invariant === true;
  return r;
}
