// Unity's feature-verify record writer — the wrap-CLI that makes the Unity lane's
// {smoke, tests, capture} record TOOL-AUTHORED instead of free-typed by the agent.
//
// ASYMMETRY, stated honestly: Godot and web have standalone Node runners that write their own
// record. Unity has none — its smoke runs through the MCP's `tests-run` tool and its capture
// through `screenshot-game-view`, both driven by the agent. So this CLI is the closest
// reachable equivalent: the agent pipes the tool's ACTUAL result JSON / PNG path through it,
// and the record is DERIVED mechanically (NUnit pass/fail; a real pixel re-judge) rather than
// typed from memory. The agent still has to run the CLI — a fully tamper-proof Unity record
// is not reachable without a Unity-side Node runner.
//
//   node unity-verify-record.mjs --from-tests-run <file|-> [--section smoke|tests|both]
//   node unity-verify-record.mjs --png <abs.png> [--input none|posed|scripted|live]
//   (both may be combined in one call)
//
// FAILS CLOSED: an unparseable tests-run payload, a success flag with no test counts, or a PNG that
// fails the pixel floor, records NO pass — the Stop gate then blocks, which is the correct outcome.
// A result that cannot be saved fails the command and is not listed under `recorded`.
import "./lib/script-run.mjs";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { INPUTS, stampCaptureSidecar } from "./capture-provenance.mjs";
import { readFeatureId, stampFreshness, writeVerifyRecord } from "./feature-verify-record.mjs";
import { repoRoot as repoRootFrom, STATE_DIR } from "./paths.mjs";
import { judgePngFile } from "./pixel-verdict.mjs";

const PASS_RE = /\b(pass(?:ed|Count)?)\s*[:=]\s*(\d+)/i;
const FAIL_RE = /\b(fail(?:ed|Count)?)\s*[:=]\s*(\d+)/i;
const SKIP_RE = /\b(skip(?:ped|Count)?)\s*[:=]\s*(\d+)/i;

const NO_COUNTS =
  "the run reported success but no test counts — run the Unity tests again with results included";

const num = (v) => (Number.isFinite(Number(v)) && v !== null && v !== "" ? Number(v) : null);

// Pure: NUnit-ish counts out of whatever `tests-run --raw` handed back. Tolerant of the shapes
// the Unity MCP emits across package versions: a counts summary, a per-test result array, an
// MCP {content:[{text}]} wrapper (text may itself be JSON), or a plain-text summary.
// UNRECOGNIZED => { ok:false, unparseable:true } — never an accidental green.
export function parseTestsRun(raw, depth = 0) {
  if (depth > 3) return unparseable("nesting too deep");
  const v = raw;
  if (typeof v === "string") {
    const s = v.trim();
    if (!s) return unparseable("empty tests-run payload");
    try {
      return parseTestsRun(JSON.parse(s), depth + 1);
    } catch {
      return fromText(s);
    }
  }
  if (!v || typeof v !== "object") return unparseable("tests-run payload is not an object");
  if (Array.isArray(v)) return fromResults(v);

  let flagged = null; // a nested success flag without counts: counts elsewhere still decide
  // MCP tool envelope: { isError, content: [{ type:"text", text:"..." }] }
  if (Array.isArray(v.content)) {
    if (v.isError === true) return { ...unparseable("tests-run returned isError:true"), ok: false };
    const text = v.content.map((c) => (typeof c?.text === "string" ? c.text : "")).join("\n");
    const inner = parseTestsRun(text, depth + 1);
    if (inner.status === "not-verified") flagged = inner;
    else if (!inner.unparseable) return inner;
  }
  // Some builds nest the payload one level down.
  // Plugin 1.x: { status, structured: { result: { Summary: {...}, Results: [...] } } }.
  const keys = ["Summary", "structured", "result", "results", "Results", "data", "value"];
  for (const key of [...keys, "testResults", "tests"]) {
    const child = v[key];
    if (Array.isArray(child) && child.length && typeof child[0] === "object")
      return fromResults(child);
    if (child && typeof child === "object" && !Array.isArray(child)) {
      const inner = parseTestsRun(child, depth + 1);
      if (inner.status === "not-verified") flagged = inner;
      else if (!inner.unparseable) return inner;
    }
  }
  // Counts summary.
  const passed = num(v.passCount ?? v.passed ?? v.pass ?? v.PassedTests);
  const failed = num(v.failCount ?? v.failed ?? v.fail ?? v.FailedTests);
  const skipped = num(v.skipCount ?? v.skipped ?? v.skip ?? v.SkippedTests) ?? 0;
  const counted = passed != null || failed != null;
  const summed = counted ? (passed ?? 0) + (failed ?? 0) + skipped : null;
  const total = num(v.testCount ?? v.total ?? v.TotalTests) ?? summed;
  if (counted)
    return verdict({ total, passed: passed ?? 0, failed: failed ?? 0, skipped, source: "counts" });
  // A bare success flag proves no test ran: true is "not verified", false is a failure.
  const flag = v.success ?? v.ok ?? (v.isError === false ? true : undefined);
  if (flag === false) return { ok: false, reason: "the run reported a failure", source: "flag" };
  if (flag === true)
    return { ok: false, status: "not-verified", reason: NO_COUNTS, source: "flag" };
  if (flagged) return flagged;
  return unparseable("no NUnit counts, result list, or success flag in the tests-run payload");
}

function fromResults(list) {
  let passed = 0;
  let failed = 0;
  let skipped = 0;
  for (const t of list) {
    const r = String(t?.result ?? t?.status ?? t?.Status ?? t?.outcome ?? "").toLowerCase();
    const isSkip = r.startsWith("skip") || r.startsWith("ignor") || r.startsWith("inconclusive");
    if (r.startsWith("pass") || r === "success") passed++;
    else if (r.startsWith("fail") || r === "error") failed++;
    else if (isSkip) skipped++;
    else failed++; // an unknown per-test outcome is NOT a pass
  }
  if (passed + failed + skipped === 0) return unparseable("empty test result list");
  return verdict({ total: list.length, passed, failed, skipped, source: "results" });
}

function fromText(s) {
  const p = PASS_RE.exec(s);
  const f = FAIL_RE.exec(s);
  if (!p && !f) return unparseable("no pass/fail counts in the tests-run text output");
  const passed = p ? Number(p[2]) : 0;
  const failed = f ? Number(f[2]) : 0;
  const sk = SKIP_RE.exec(s);
  const skipped = sk ? Number(sk[2]) : 0;
  return verdict({ total: passed + failed + skipped, passed, failed, skipped, source: "text" });
}

// A run is green only when nothing failed AND something actually ran (0 tests is not a pass —
// a mistyped testClass returns an empty, "successful" run).
function verdict({ total, passed, failed, skipped, source }) {
  const ok = failed === 0 && (passed ?? 0) > 0;
  const out = { ok, total, passed, failed, skipped, source };
  if (!ok && failed === 0) out.reason = "0 tests passed — the run matched no tests (not a pass)";
  else if (!ok) out.reason = `${failed} test(s) failed`;
  return out;
}

function unparseable(reason) {
  return { ok: false, unparseable: true, reason: `${reason} (fail closed — no record written)` };
}

// ── CLI ──
// The editor-closed compile check (unity-batch-compile.mjs) records here. It is not a Stop-gate
// section (a compile is a precondition of smoke, not a substitute), so it lives in its own file,
// stamped with the same feature/freshness/provenance binding as the gate's records.
export const BATCH_COMPILE_RECORD = `${STATE_DIR}/unity-compile.json`;

export function writeBatchCompileRecord(result, { root }) {
  const target = path.join(root, BATCH_COMPILE_RECORD);
  try {
    const record = stampFreshness(
      {
        ok: result.status === "pass",
        status: result.status,
        reason: result.reason,
        errors: (result.errors ?? []).slice(0, 200),
        exitCode: result.exitCode ?? null,
        projectPath: result.projectPath ?? null,
        logFile: result.logFile ?? null,
        source: "unity batchmode compile (editor closed)",
      },
      { featureId: readFeatureId(root), root },
    );
    mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp.${process.pid}`;
    writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
    renameSync(tmp, target);
    return { ok: true, path: target, record };
  } catch (e) {
    return { ok: false, path: target, error: String(e?.message ?? e) };
  }
}

function parseArgs(argv) {
  const get = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? argv[i + 1] : undefined;
  };
  return {
    fromTestsRun: get("from-tests-run"),
    png: get("png"),
    // What drove PlayMode before the Game View shot: none (default) | posed | scripted | live.
    input: get("input") ?? "none",
    section: get("section") ?? "smoke",
    root: get("root"),
  };
}

function readInput(src) {
  if (src === "-") return readFileSync(0, "utf8"); // stdin
  return readFileSync(src, "utf8");
}

function main(argv) {
  const args = parseArgs(argv);
  if (!args.fromTestsRun && !args.png) {
    console.error(
      "usage: unity-verify-record.mjs [--from-tests-run <file|->] [--section smoke|tests|both] [--png <abs.png>] [--root <dir>]",
    );
    process.exit(2);
    return;
  }
  const root = args.root ?? repoRootFrom(import.meta.url);
  const featureId = readFeatureId(root);
  const recorded = [];
  let ok = true;
  // An unsaved result fails the command: the gate will never see it.
  const saved = (section, w) => {
    if (w.ok) {
      recorded.push(section);
      return;
    }
    ok = false;
    console.error(
      `[unity-verify-record] ${section} NOT RECORDED: ${w.error} — fix that, then run this command again`,
    );
  };

  if (args.fromTestsRun) {
    if (!["smoke", "tests", "both"].includes(args.section)) {
      console.error(`[unity-verify-record] unknown --section ${args.section}`);
      process.exit(2);
      return;
    }
    let parsed;
    try {
      parsed = parseTestsRun(readInput(args.fromTestsRun));
    } catch (e) {
      parsed = unparseable(`could not read ${args.fromTestsRun}: ${String(e.message ?? e)}`);
    }
    const record = stampFreshness(
      {
        ok: parsed.ok,
        status:
          parsed.status ?? (parsed.unparseable ? "unparseable" : parsed.ok ? "ran" : "failed"),
        total: parsed.total ?? null,
        passed: parsed.passed ?? null,
        failed: parsed.failed ?? null,
        skipped: parsed.skipped ?? null,
        source: `unity tests-run (${parsed.source ?? "n/a"})`,
        ...(parsed.reason ? { note: parsed.reason } : {}),
      },
      { featureId, root },
    );
    for (const section of args.section === "both" ? ["smoke", "tests"] : [args.section]) {
      const w = writeVerifyRecord(section, record, { root });
      saved(section, w);
    }
    if (!parsed.ok) ok = false;
    const counts = `(${parsed.passed ?? "?"} passed / ${parsed.failed ?? "?"} failed)`;
    const detail = parsed.reason ?? counts;
    const word = parsed.ok ? "PASS" : parsed.status === "not-verified" ? "NOT VERIFIED" : "FAIL";
    console.error(`[unity-verify-record] ${args.section}: ${word} ${detail}`);
  }

  if (args.png) {
    const pixel = judgePngFile(args.png);
    if (pixel.ok) {
      if (!INPUTS.includes(args.input))
        console.error(`[unity-verify-record] --input must be one of ${INPUTS.join("|")}`);
      stampCaptureSidecar(args.png, { origin: "engine-capture", input: args.input, root });
      const record = stampFreshness(
        { pngPath: args.png, pixel },
        { featureId, root, pngPath: args.png },
      );
      const w = writeVerifyRecord("capture", record, { root });
      saved("capture", w);
    } else {
      // A blank/undecodable frame must NOT leave a capture.pngPath the gate reads as a pass.
      ok = false;
    }
    console.error(`[unity-verify-record] capture: ${pixel.ok ? "PASS" : "FAIL"} — ${pixel.reason}`);
  }

  console.log(JSON.stringify({ ok, recorded }));
  process.exit(ok ? 0 : 1);
}

const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) main(process.argv.slice(2));
