#!/usr/bin/env node
// test-first — test-first acceptance + test integrity for a feature, in code (plan 8.1, safeguards
// 2 + 3). It makes the red RUN a recorded fact, refuses a "red" that already passes, and refuses a
// green bought by weakening the tests.
//
//   node test-first.mjs run   --feature <ID> --tests <f1,f2> -- <test command...>
//       The worker's one command, before and after the code: runs the tests, shows their output, records
//       the run (a red, or a check once a red exists) and exits with the runner's code, or 2
//       when a 0 would say nothing, such as a pass the check refuses
//       (lib/test-first-run.mjs). red and check below are its two halves.
//   node test-first.mjs red   --feature <ID> --tests <f1,f2> -- <test command...>
//       Runs the command on the code AS IT IS through a RUNNER ADAPTER (lib/test-runners.mjs:
//       `node --test`, Godot + GUT, or unity-test.mjs). Every named file must run and have a case
//       failing on an ASSERTION; a pass, an import/infra failure, zero cases or an unsupported runner
//       is refused, nothing recorded. So is a red while a file is weakened against an earlier one.
//       Records the command, its cases and a syntax-aware snapshot of each test file (lib/test-integrity).
//   node test-first.mjs check --feature <ID> [--accept]
//       Every red-recorded test file still holds every test and assertion of every red and gained no
//       skip/pending marker; every contract clause is tagged `AC: <clause>` in a red-recorded test;
//       every red command now exits 0 and every red-recorded case RAN and PASSED. Exit 0 = green,
//       1 = not, 2 = UNVERIFIABLE (no red, or a red without runner evidence). Exits via verdict.mjs.
//       --accept: on green, moves the active ledger feature built|fixed -> reviewed (the proof step).
//       If it cannot (not the active feature, wrong status), the check FAILS with the exact remedy.
//   A Unity feature older than unity-test.mjs: exit 2 (not verified); --accept still moves it.
//   node test-first.mjs status --feature <ID>      The turn-end verify-feature-gate re-audits.
//
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isEntrypoint } from "./entrypoint.mjs";
import { acceptFeature } from "./lib/test-first-accept.mjs";
import { recordRun, runCli } from "./lib/test-first-run.mjs";
import {
  auditRecord,
  contractClauseIds,
  enroll,
  isNewFeature,
  loadRecord,
  noRunnerNote,
  readRecord,
  recordPath,
  redFiles,
  updateRecord,
} from "./lib/test-first-store.mjs";
import { formatViolations, hollowReason, snapshotText } from "./lib/test-integrity.mjs";
import { greenProblems, redProblems, runWithEvidence } from "./lib/test-runners.mjs";
import { repoRoot } from "./paths.mjs";
import { report, unverifiable, verdict } from "./verdict.mjs";

export { runCommand } from "./lib/test-runners.mjs";

/** -> { ok, reason?, red?, noRunner? }. `run(argv, { cwd, root, tests })` returns runner evidence.
 * `onlyNew`: tests recorded before, unchanged, are not recorded as a red again. */
export function red({
  root,
  cwd,
  id,
  tests,
  argv,
  run = runWithEvidence,
  now = () => new Date().toISOString(),
  onlyNew = false,
}) {
  const note = noRunnerNote(root, id);
  const joins = note && isNewFeature(root, id); // a new Unity feature: its first red enrols it
  if (note && !joins) return { ok: false, noRunner: true, reason: note };
  if (!tests?.length) return { ok: false, reason: "--tests <files> is required" };
  if (!argv?.length) return { ok: false, reason: "a test command is required after --" };
  const loaded = loadRecord(root, id);
  if (loaded.state === "unreadable" || loaded.state === "invalid")
    return { ok: false, reason: `the test-first record is damaged: ${loaded.reason}` };
  if (loaded.record) {
    const { violations } = auditRecord(root, cwd, id, loaded.record);
    if (violations.length)
      return {
        ok: false,
        reason: `earlier RED obligations no longer hold — restore the tests before recording another red:\n${formatViolations(violations)}`,
      };
  }
  const snaps = [];
  for (const file of tests) {
    let text;
    try {
      text = readFileSync(join(cwd, file), "utf8");
    } catch {
      return { ok: false, reason: `test file not found: ${file}` };
    }
    const snapshot = snapshotText(text, file);
    const hollow = hollowReason(snapshot);
    if (hollow)
      return { ok: false, reason: `${file} is hollow (${hollow}) — a red from it proves nothing` };
    snaps.push({ file, snapshot });
  }
  const ev = run(argv, { cwd, root, tests });
  const problems = redProblems(ev, tests);
  if (problems.length) return { ok: false, reason: problems.join("\n") };
  if (onlyNew && snaps.every((s) => hasSnapshot(loaded.record, s)))
    return { ok: false, reason: "these tests already have a recorded red" };
  const entry = {
    at: now(),
    cmd: argv,
    runner: ev.runner,
    exitCode: ev.code,
    tail: ev.tail,
    cases: ev.cases,
    tests: snaps,
  };
  if (joins) enroll(root, id, entry.at, { fresh: true });
  updateRecord(root, id, (rec) => {
    rec.reds.push(entry);
    return rec;
  });
  return { ok: true, red: entry };
}

const hasSnapshot = (rec, { file, snapshot }) =>
  (redFiles(rec).get(file) ?? []).some((s) => JSON.stringify(s) === JSON.stringify(snapshot));

/** The CLI verdict for a red result: a feature with no runner is unverifiable, never a pass. */
export function redVerdict(id, r, count) {
  if (r.noRunner) return unverifiable(r.reason, { unit: "test file(s)", subject: id });
  if (!r.ok) return verdict({ status: "fail", subject: id, detail: r.reason });
  return verdict({
    status: "pass",
    checked: count,
    of: count,
    unit: "test file(s)",
    subject: id,
    detail: `RED recorded (exit ${r.red.exitCode}, ${r.red.cases.length} case(s))`,
  });
}

const noCheck = (reason) => ({ ok: false, reason, violations: [], uncovered: [], failing: [] });

// Distinct red commands with the union of their named files and recorded cases (cumulative).
function redCommands(rec) {
  const by = new Map();
  for (const r of rec.reds) {
    const k = JSON.stringify(r.cmd);
    const cur = by.get(k) ?? { argv: r.cmd, tests: new Set(), cases: new Map() };
    for (const t of r.tests) cur.tests.add(t.file);
    for (const c of r.cases ?? []) cur.cases.set(`${c.file}::${c.name}`, c);
    by.set(k, cur);
  }
  return [...by.values()].map((c) => ({ ...c, tests: [...c.tests], cases: [...c.cases.values()] }));
}

/** -> { ok, violations, uncovered, failing, accepted, acceptError, subjects } or { ok:false, reason } */
export function check({
  root,
  cwd,
  id,
  accept = false,
  run = runWithEvidence,
  now = () => new Date().toISOString(),
}) {
  const loaded = loadRecord(root, id);
  if (loaded.state === "unreadable" || loaded.state === "invalid")
    return noCheck(`the test-first record is damaged: ${loaded.reason}`);
  const rec = loaded.record;
  const noRunner = noRunnerNote(root, id);
  if (noRunner) {
    const { violations } = auditRecord(root, cwd, id, rec);
    if (violations.length) return { ...noCheck(null), violations };
    return { ...noCheck(noRunner), ...(accept ? acceptFeature(root, id) : {}) };
  }
  if (!rec?.reds?.length)
    return noCheck(`no red recorded for ${id} — run test-first.mjs red first`);
  if (rec.reds.some((r) => !Array.isArray(r.cases)))
    return noCheck(
      `a red for ${id} was recorded without runner evidence (an older harness) — re-run test-first.mjs red`,
    );
  const { violations, uncovered } = auditRecord(root, cwd, id, rec);
  const cmds = redCommands(rec);
  const failing = [];
  for (const c of cmds) {
    const ev = run(c.argv, { cwd, root, tests: c.tests });
    const problems = greenProblems(ev, c.tests, c.cases);
    if (problems.length)
      failing.push({ cmd: c.argv.join(" "), code: ev.code, tail: ev.tail ?? "", problems });
  }
  const ok = !violations.length && !uncovered.length && !failing.length;
  const subjects = redFiles(rec).size + contractClauseIds(root, id).length + cmds.length;
  const at = now();
  updateRecord(root, id, (r) => {
    r.checks.push({
      at,
      ok,
      violations,
      uncovered,
      failing: failing.map((f) => ({ cmd: f.cmd, code: f.code, problems: f.problems })),
    });
    return r;
  });
  let accepted = null;
  let acceptError = null;
  if (ok && accept) ({ accepted, acceptError } = acceptFeature(root, id));
  return {
    ok: ok && !acceptError,
    violations,
    uncovered,
    failing,
    accepted,
    acceptError,
    subjects,
  };
}

/** `run`: the tests and their record in one step -> { exitCode, lines } (lib/test-first-run.mjs). */
export const recordedRun = (o) => recordRun({ ...o, red, check });

/** The CLI verdict for a check result: no red recorded = unverifiable, never a pass. */
export function checkVerdict(id, r) {
  const unit = "test-first subject(s)";
  if (r.acceptError)
    return verdict({
      status: "fail",
      subject: id,
      detail: `${r.reason ?? "GREEN"}, but ${r.acceptError}`,
    });
  if (r.reason)
    return unverifiable(r.accepted ? `${r.reason} — ${r.accepted}` : r.reason, {
      unit,
      subject: id,
    });
  const bad = r.violations.length + r.uncovered.length + r.failing.length;
  return verdict({
    status: r.ok ? "pass" : "fail",
    checked: r.subjects,
    of: r.subjects,
    unit,
    subject: id,
    detail: r.ok ? `GREEN${r.accepted ? ` — ${r.accepted}` : ""}` : `${bad} problem(s)`,
  });
}

function parseArgs(argv) {
  const dd = argv.indexOf("--");
  const head = dd >= 0 ? argv.slice(0, dd) : argv;
  const flag = (n) => {
    const i = head.indexOf(`--${n}`);
    return i >= 0 ? head[i + 1] : undefined;
  };
  return {
    sub: head[0],
    flag,
    has: (n) => head.includes(`--${n}`),
    cmd: dd >= 0 ? argv.slice(dd + 1) : [],
  };
}

if (isEntrypoint(import.meta.url)) {
  const { sub, flag, has, cmd } = parseArgs(process.argv.slice(2));
  const id = flag("feature");
  const root = repoRoot(import.meta.url);
  const cwd = process.cwd();
  if (!id || !["run", "red", "check", "status"].includes(sub)) {
    console.error(
      "usage: test-first.mjs run|red|check|status --feature <ID> [--tests f1,f2 -- <cmd...>] [--accept]",
    );
    process.exit(2);
  }
  recordPath(root, id); // validates the id
  if (sub === "status") {
    console.log(
      JSON.stringify(readRecord(root, id) ?? { feature: id, reds: [], checks: [] }, null, 2),
    );
    process.exit(0);
  }
  const tests = (flag("tests") ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  if (sub === "run") {
    // exitCode, not exit(): on Windows exit() cuts off output still on its way to a pipe
    process.exitCode = runCli({ root, cwd, id, tests, argv: cmd, red, check });
  } else if (sub === "red") {
    const r = red({ root, cwd, id, tests, argv: cmd });
    process.exit(report("test-first red", redVerdict(id, r, tests.length)));
  } else {
    const r = check({ root, cwd, id, accept: has("accept") });
    if (r.violations.length)
      console.error(`[test-first] WEAKENED acceptance tests:\n${formatViolations(r.violations)}`);
    if (r.uncovered.length)
      console.error(
        `[test-first] contract clauses with no red-recorded test tagged AC: <clause>: ${r.uncovered.join(", ")}`,
      );
    for (const f of r.failing)
      console.error(
        `[test-first] not green: ${f.cmd}\n  - ${f.problems.join("\n  - ")}\n${f.tail}`,
      );
    process.exit(report("test-first check", checkVerdict(id, r)));
  }
}
