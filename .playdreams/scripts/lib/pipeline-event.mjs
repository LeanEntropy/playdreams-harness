// One `tool-run` telemetry row per harness pipeline run (plan 2026-10-23, Wave 2.1).
//
// `withPipelineEvent(name, fn)` runs `fn` and writes exactly one row: `{ via, name, outcome,
// durationMs, failReason? }`. No args, no paths, no message text — `failReason` is a CODE
// (`exit:1`, an error's `code` like `ENOENT`, or its class name), never `e.message`.
//
// The pipelines it wraps call `process.exit` from deep inside, so the row is written from a
// synchronous `exit` listener as well as on settle: whichever comes first emits, the other is a
// no-op. `appendEvent` is synchronous, so the row is on disk before the process ends. A throw is
// recorded and rethrown; the wrapper itself never throws and never prints (telemetry must not
// change a pipeline's behaviour). Collection follows HARNESS_TELEMETRY via appendEvent.
import { pathToFileURL } from "node:url";
import { appendEvent } from "../telemetry.mjs";
import { EVENT_ENUMS } from "./telemetry-enums.mjs";

export const TOOL_RUN_VIA = EVENT_ENUMS["tool-run"].via;
export const TOOL_RUN_OUTCOMES = EVENT_ENUMS["tool-run"].outcome;

const CODE_RE = /^[A-Za-z0-9_.:-]{1,48}$/;

/** A safe, text-free reason for a thrown value: its `code`, else its class name. */
export function reasonOfError(e) {
  if (e && typeof e.code === "string" && CODE_RE.test(e.code)) return e.code;
  const n = e?.constructor?.name ?? e?.name;
  return typeof n === "string" && CODE_RE.test(n) ? n : "throw";
}

/** Exit code -> outcome. 0 = ok, 1 = fail, anything else (usage, unverifiable, absent) = other. */
export function outcomeOfExit(code) {
  const c = Number(code ?? 0);
  if (c === 0) return { outcome: "ok" };
  return { outcome: c === 1 ? "fail" : "other", failReason: `exit:${c}` };
}

/**
 * Write one `tool-run` row. Never throws. `opts` passes through to appendEvent (root/env/fsLike
 * for tests). Returns the written entry, or null (collection off, or a write error).
 */
export function recordToolRun({ via = "pipeline", name, outcome, durationMs, failReason }, opts) {
  try {
    return appendEvent(
      "tool-run",
      {
        via,
        name: String(name ?? ""),
        outcome,
        ...(Number.isFinite(durationMs) ? { durationMs: Math.max(0, Math.round(durationMs)) } : {}),
        ...(failReason ? { failReason: String(failReason) } : {}),
      },
      opts,
    );
  } catch {
    return null;
  }
}

const SCRIPTS_SEG = "/.playdreams/scripts/";
const SCRIPT_RUN = Symbol.for("playdreams.scriptRun");
// A verdict CLI's declared outcome (lib/verdict-outcome.mjs declareOutcome): verdict-no vs tool-failed.
const SCRIPT_OUTCOME = Symbol.for("playdreams.scriptOutcome");
const PIPELINE_RUN = Symbol.for("playdreams.pipelineRun");

/**
 * The script name for a process entry (`argv[1]`): its path under `.playdreams/scripts/` without
 * `.mjs` (`figma/figma-export-godot`). null when the entry is not a harness script — a hook
 * (`.playdreams/hooks/`), a test file, or anything outside the scripts tree.
 */
export function entryScriptName(argv1) {
  if (!argv1) return null;
  const p = pathToFileURL(String(argv1)).pathname;
  const i = p.toLowerCase().lastIndexOf(SCRIPTS_SEG);
  if (i < 0 || !/\.mjs$/i.test(p) || /\.test\.mjs$/i.test(p)) return null;
  return decodeURIComponent(p.slice(i + SCRIPTS_SEG.length)).replace(/\.mjs$/i, "");
}

/**
 * One `via:script` tool-run row per harness CLI run (plan 2026-10-23, Wave 4.2), registered by the
 * one-line stamp `import "./lib/script-run.mjs";` every indexed entrypoint carries. Keyed on the
 * process ENTRY, so a hook (or test) that imports a stamped script in-process is never a tool run.
 * Once per process; skipped when the run is a `withPipelineEvent` pipeline (it owns that row). No
 * spawn and no I/O until exit: one `exit` listener maps the code (0 ok, 1 fail, else other) and
 * writes synchronously (a declared verdict outcome — verdict-no | tool-failed — wins over the code).
 * Name + outcome + duration (ms since process start) only — never argv.
 */
export function recordEntryScriptRun(opts = {}) {
  const { proc = process, argv1 = proc.argv?.[1], clock = () => performance.now(), ...rest } = opts;
  let name;
  try {
    name = entryScriptName(argv1);
  } catch {
    return false;
  }
  if (!name || proc[SCRIPT_RUN]) return false;
  // Eject must leave previews and refusals untouched. A successful removal would
  // otherwise recreate .playdreams/var/tracking/ on process exit.
  if (name === "eject") return false;
  // An update preview (including --adopt) must leave the project byte-identical.
  if (name === "update-harness" && proc.argv?.includes("--dry-run")) return false;
  // A CLI spawned by a test (spawnEnvForTests / node --test) never writes into the real log;
  // a test that wants the row passes an explicit root.
  const env = proc.env ?? {};
  if (!("root" in rest) && (env.NODE_TEST_CONTEXT || env.PLAYDREAMS_TEST_CHILD)) return false;
  proc[SCRIPT_RUN] = true;
  proc.on("exit", (code) => {
    if (proc[PIPELINE_RUN]) return;
    recordToolRun(
      {
        via: "script",
        name,
        durationMs: clock(),
        ...(proc[SCRIPT_OUTCOME] ?? outcomeOfExit(code ?? proc.exitCode)),
      },
      rest,
    );
  });
  return true;
}

/**
 * Run `fn` (sync or async) as one recorded pipeline run. Returns what `fn` returns (a promise
 * when `fn` is async). `opts`: { via, untilExit, proc (default process), clock (ms fn), ...appendEvent
 * opts }. `untilExit: true` is for a CLI whose work outlives `fn` (a child process finishing in a
 * callback): the row is written at process exit with the final exit code, or on a throw.
 */
export function withPipelineEvent(name, fn, opts = {}) {
  const {
    via = "pipeline",
    untilExit = false,
    proc = process,
    clock = Date.now,
    ...appendOpts
  } = opts;
  const start = clock();
  if (via === "pipeline") proc[PIPELINE_RUN] = true;
  let done = false;
  const emit = (fields) => {
    if (done) return;
    done = true;
    proc.removeListener?.("exit", onExit);
    recordToolRun({ via, name, durationMs: clock() - start, ...fields }, appendOpts);
  };
  const onExit = (code) => emit(outcomeOfExit(code ?? proc.exitCode));
  proc.on?.("exit", onExit);
  const settle = () => {
    if (!untilExit) emit(outcomeOfExit(proc.exitCode));
  };
  const fail = (e) => {
    emit({ outcome: "fail", failReason: reasonOfError(e) });
    throw e;
  };
  let out;
  try {
    out = fn();
  } catch (e) {
    fail(e);
  }
  if (out && typeof out.then === "function")
    return out.then((v) => {
      settle();
      return v;
    }, fail);
  settle();
  return out;
}
