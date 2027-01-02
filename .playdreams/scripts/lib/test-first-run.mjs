// `test-first.mjs run`: run the tests and record the run in one step, so a worker that only runs its
// tests leaves the record the turn-end gate asks for. One run of the command gives:
//   runs    every run, as it was: command, runner, real exit code, result, failed cases
//           result: pass | fail | no-evidence (exit 0, but the named tests did not run) | not-run
//   reds    when it is a valid red of tests not recorded yet (the rules of `red`)
//   checks  once a red exists: a pass is a full `check` (this run counts for its own command, the
//           other red commands run again); a run of red-recorded tests that is no pass is a failed check
// EXIT CODE: the test runner's own. Exception: 2 when a 0 would say nothing (the command was refused
// or did not start, the named tests did not run or failed all the same, the check refused the pass, or nothing could be
// recorded).
import { existsSync } from "node:fs";
import { join } from "node:path";
import { EXIT } from "../verdict.mjs";
import {
  enroll,
  isNewFeature,
  loadRecord,
  noRunnerNote,
  redFiles,
  updateRecord,
} from "./test-first-store.mjs";
import { formatViolations } from "./test-integrity.mjs";
import { evidenceProblems, greenProblems, runnerFor, runWithEvidence } from "./test-runners.mjs";

/** Why this command cannot be recorded (then it is not run), or null. */
function refusal({ root, cwd, id, tests, argv }) {
  if (!tests?.length) return "--tests <files> is required";
  if (!argv?.length) return "a test command is required after --";
  const { unsupported } = runnerFor(argv);
  if (unsupported) return unsupported;
  const missing = tests.filter((f) => !existsSync(join(cwd, f)));
  if (missing.length) return `test file not found: ${missing.join(", ")}`;
  const rec = loadRecord(root, id);
  return ["unreadable", "invalid"].includes(rec.state)
    ? `the test-first record is damaged: ${rec.reason}`
    : null;
}

/** What the run itself says -> { result, problems }. */
function judge(ev, tests) {
  const infra = evidenceProblems(ev, tests);
  if (ev.code === null) return { result: "not-run", problems: infra };
  if (!infra.length && !ev.cases.some((c) => c.status !== "skip"))
    infra.push("every named test was skipped");
  if (infra.length) return { result: ev.code === 0 ? "no-evidence" : "fail", problems: infra };
  const problems = greenProblems(ev, tests, []);
  return { result: problems.length ? "fail" : "pass", problems };
}

function checkLines(c) {
  if (c.ok) return ["GREEN: every recorded failing test now passes, check recorded"];
  return [
    "NOT DONE yet, recorded as a failed check:",
    ...(c.reason ? [c.reason] : []),
    ...(c.violations.length ? [`weakened tests:\n${formatViolations(c.violations)}`] : []),
    ...(c.uncovered.length
      ? [`contract clauses with no red-recorded test tagged AC: <clause>: ${c.uncovered}`]
      : []),
    ...c.failing.map((f) => `${f.cmd}\n  - ${f.problems.join("\n  - ")}`),
  ];
}

/** -> { exitCode, lines }. `red` and `check` are test-first.mjs's own; `run` is injectable. */
export function recordRun({ red, check, run = runWithEvidence, now, ...o }) {
  const { root, cwd, id, tests, argv } = o;
  const why = refusal(o);
  if (why) return { exitCode: EXIT.unverifiable, lines: [`not run, nothing recorded: ${why}`] };
  const clock = now ?? (() => new Date().toISOString());
  let ev;
  const once = (cmd, opts) => {
    ev ??= run(cmd, { ...opts, show: true });
    return ev;
  };
  const fresh = noRunnerNote(root, id) !== null && isNewFeature(root, id);
  // red() takes its snapshots before the run; it refuses some tests without running them.
  const r = red({ root, cwd, id, tests, argv, run: once, now: clock, onlyNew: true });
  once(argv, { cwd, root, tests });
  const { result, problems } = judge(ev, tests);
  const failed = (ev.cases ?? []).filter((c) => c.status === "fail");
  // A record file makes a feature "not new": enrol first, or a new Unity feature loses its runner.
  if (fresh && !r.ok) enroll(root, id, clock(), { fresh: true });
  updateRecord(root, id, (rec) => {
    rec.runs = [
      ...(Array.isArray(rec.runs) ? rec.runs : []),
      {
        at: clock(),
        cmd: argv,
        runner: ev.runner ?? null,
        tests,
        exitCode: ev.code,
        result,
        passed: (ev.cases ?? []).filter((c) => c.status === "pass").length,
        failed: failed.map(({ file, name, failure }) => ({ file, name, failure })),
        ...(result === "pass" ? {} : { problems }),
      },
    ];
    return rec;
  });
  const lines = [`recorded: ${result.toUpperCase()}, exit ${ev.code}`];
  if (result !== "pass") lines.push(...problems);
  let exitCode = result === "pass" ? 0 : ev.code || EXIT.unverifiable;
  const note = noRunnerNote(root, id);
  const recorded = redFiles(loadRecord(root, id).record);
  if (r.ok) lines.push("RED recorded: these tests fail before the code exists");
  else if (note) lines.push(note);
  else if (!recorded.size)
    lines.push(`no failing run is recorded for ${id}, so this proves nothing yet: ${r.reason}`);
  else if (result === "pass") {
    const same = JSON.stringify(argv);
    const reuse = (cmd, opts) =>
      JSON.stringify(cmd) === same && opts.tests.every((t) => tests.includes(t))
        ? ev
        : run(cmd, opts);
    const c = check({ root, cwd, id, run: reuse, now: clock });
    if (!c.ok) exitCode = EXIT.unverifiable;
    lines.push(...checkLines(c));
  } else if (tests.some((t) => recorded.has(t))) {
    updateRecord(root, id, (rec) => {
      const failing = [{ cmd: argv.join(" "), code: ev.code, problems }];
      rec.checks.push({ at: clock(), ok: false, violations: [], uncovered: [], failing });
      return rec;
    });
    lines.push("recorded as a failed check");
  }
  return { exitCode, lines };
}

/** The CLI step: print the lines, return the exit code. A write that fails never exits 0. */
export function runCli(o) {
  try {
    const { exitCode, lines } = recordRun(o);
    console.error(lines.map((l) => `[test-first run] ${l}`).join("\n"));
    return exitCode;
  } catch (e) {
    console.error(`[test-first run] [?] the run could not be recorded: ${e.message}`);
    return EXIT.unverifiable;
  }
}
