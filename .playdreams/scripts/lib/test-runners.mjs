// Test-runner adapters (plan 8.1 review fix #3): a RED or GREEN run is evidence only when the runner
// itself reports WHICH named acceptance files and cases executed and which ASSERTIONS failed. An exit
// code alone proves nothing (a one-liner that just exits non-zero is not a red).
//
// Supported runners (anything else is UNVERIFIABLE, never a pass):
//   node --test <files>     — evidence through lib/node-test-evidence-reporter.mjs (added by us)
//   Godot + GUT             — `... -s addons/gut/gut_cmdln.gd ... -gexit`; evidence through GUT's JUnit
//                             XML (`-gjunit_xml_file=`, added by us)
//   Unity, editor closed    — `node .../unity-test.mjs --project <dir> --mode <mode> ...`; evidence
//                             through its results file (`--results`, added by us)
// RED: every named file ran >= 1 case and has >= 1 case failing on an ASSERTION; no infrastructure
//      failure (a file that did not load, a missing binary, no report, zero cases).
// GREEN: exit 0, no failing case in a named file, and every case recorded at the red ran and PASSED.
// Commands run with no shell (spawnSync, windowsHide).

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { STATE_DIR } from "../paths.mjs";
import { spawnSync } from "./env-child.mjs";
import { timeLimits } from "./time-limits.mjs";
import { linkCases, parseUnityResults, UNITY_TEST_TIMEOUT_MS } from "./unity-test-evidence.mjs";

const TAIL = 1500;
const REPORTER = new URL("./node-test-evidence-reporter.mjs", import.meta.url).href;

/** Run argv with no shell. -> { code, tail } (code null = no start / timed out). `show` prints it all. */
export function runCommand(argv, opts = {}) {
  const { cwd = process.cwd(), timeoutMs = timeLimits().totalMs, show = false } = opts;
  // A run nested under another `node --test` inherits NODE_TEST_CONTEXT and would stream its results
  // to that parent instead of our reporter — the child runs as a top-level test run.
  const { NODE_TEST_CONTEXT: _nested, ...env } = process.env;
  const r = spawnSync(argv[0], argv.slice(1), {
    cwd,
    env,
    encoding: "utf8",
    windowsHide: true,
    timeout: timeoutMs,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (show) for (const s of ["stdout", "stderr"]) process[s].write(r[s] ?? "");
  const out = `${r.stdout ?? ""}${r.stderr ?? ""}${r.error ? `\n${r.error.message}` : ""}`;
  return { code: r.error ? null : r.status, tail: out.slice(-TAIL) };
}

const isNodeBin = (a) =>
  a === process.execPath || /^node(?:\.exe)?$/i.test(basename(String(a ?? "")));

/** Does this engine have a runner that EVERY feature must use? Not Unity: unity-test.mjs came later, so
 * a feature opts in when it is enrolled (test-first-store.mjs noRunnerNote). An unknown engine reads as
 * true, so the rule never drops by accident. */
export const hasRunner = (engine) => engine !== "unity";

const isUnityTest = (argv) =>
  isNodeBin(argv[0]) && /(?:^|[\\/])unity-test\.mjs$/.test(String(argv[1] ?? ""));

// unity-test.mjs has its own time limit; this one only has to be longer.
function unityTimeout(argv) {
  const own = Number(argv[argv.indexOf("--timeout-ms") + 1]);
  return (argv.includes("--timeout-ms") && own > 0 ? own : UNITY_TEST_TIMEOUT_MS) + 300_000;
}

/** -> { id, build(outFile) -> argv, timeoutMs? } | { unsupported: reason } */
export function runnerFor(argv) {
  if (!argv?.length) return { unsupported: "no test command" };
  if (isNodeBin(argv[0]) && argv.includes("--test")) {
    if (argv.some((a) => String(a).startsWith("--test-reporter")))
      return {
        unsupported: "drop --test-reporter flags: test-first adds its own evidence reporter",
      };
    return {
      id: "node-test",
      build: (out, show) => [
        argv[0],
        ...(show ? ["--test-reporter=spec", "--test-reporter-destination=stdout"] : []),
        `--test-reporter=${REPORTER}`,
        `--test-reporter-destination=${out}`,
        ...argv.slice(1),
      ],
    };
  }
  if (isUnityTest(argv)) {
    if (argv.some((a) => /^--results(?:=|$)/.test(String(a))))
      return { unsupported: "drop --results: test-first adds its own results file" };
    return {
      id: "unity-test",
      build: (out) => [...argv, "--results", out],
      timeoutMs: unityTimeout(argv),
    };
  }
  if (argv.some((a) => /gut_cmdln\.gd$/.test(String(a)))) {
    if (argv.some((a) => String(a).startsWith("-gjunit_xml_file")))
      return { unsupported: "drop -gjunit_xml_file: test-first adds its own JUnit report" };
    if (!argv.includes("-gexit")) return { unsupported: "add -gexit so the GUT run ends" };
    return { id: "gut", build: (out) => [...argv, `-gjunit_xml_file=${out}`] };
  }
  return {
    unsupported:
      `unsupported test runner (${basename(String(argv[0]))}) — test-first needs runner evidence: ` +
      "use `node --test <files>`, Godot + GUT (`-s addons/gut/gut_cmdln.gd -gtest=<file> -gexit`) or " +
      "Unity (`node .playdreams/scripts/unity-test.mjs --project <dir> --mode EditMode --filter <class>`)",
  };
}

const unxml = (s) =>
  String(s ?? "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&amp;", "&");
const attr = (tag, name) => unxml(new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1] ?? "");

/**
 * GUT JUnit XML -> [{ file (res-relative), name, status, failure }]. Pinned to real GUT 9.6 output: a
 * case's status is pass | fail | pending | no asserts | skipped | not run, and anything but pass/fail
 * is a skip (a case with no asserts proves nothing). GUT exports only a case's FIRST failure; one that
 * reads "Unexpected Errors:" (push_error, or an engine error such as a missing method) is a thrown
 * error, not an assertion.
 */
export function parseGutJunit(xml) {
  const cases = [];
  for (const s of String(xml).matchAll(/<testsuite\b([^>]*)>([\s\S]*?)<\/testsuite>/g)) {
    const suite = attr(s[1], "name").replace(/^res:\/\//, "");
    const file = suite.replace(/(\.gd)(?:[.:/].*)?$/, "$1");
    const inner = /\.gd[.:/](.+)$/.exec(suite)?.[1];
    for (const c of s[2].matchAll(/<testcase\b([^>]*?)(?:\/>|>([\s\S]*?)<\/testcase>)/g)) {
      const status = attr(c[1], "status").toLowerCase();
      const body = c[2] ?? "";
      const failed = /<failure\b/.test(body) || status === "fail" || status === "failed";
      const skipped = /<skipped\b/.test(body) || (status !== "" && status !== "pass");
      const why = /<failure\b[^>]*>(?:<!\[CDATA\[)?\s*([\s\S]*?)<\/failure>/.exec(body)?.[1] ?? "";
      const name = attr(c[1], "name");
      cases.push({
        file,
        name: inner ? `${inner} > ${name}` : name,
        status: failed ? "fail" : skipped ? "skip" : "pass",
        failure: !failed ? null : /^Unexpected Errors:/.test(why) ? "error" : "assertion",
      });
    }
  }
  return cases;
}

/** The node reporter's JSON lines -> cases (unparseable lines dropped). */
export function parseNodeLines(text) {
  return String(text)
    .split("\n")
    .filter(Boolean)
    .flatMap((l) => {
      try {
        return [JSON.parse(l)];
      } catch {
        return [];
      }
    });
}

const posix = (p) => String(p).replaceAll("\\", "/").replace(/^\.\//, "");

// Keep the cases that belong to a NAMED test file, re-keyed by that file's name as given.
function attribute(raw, { cwd, tests, runner }) {
  const named = tests.map((t) => [t, posix(t)]);
  const out = [];
  for (const c of raw) {
    const f =
      runner === "gut" ? posix(c.file) : posix(isAbsolute(c.file) ? relative(cwd, c.file) : c.file);
    const hit = named.find(([, n]) => n === f || (runner === "gut" && n.endsWith(`/${f}`)));
    if (hit) out.push({ file: hit[0], name: c.name, status: c.status, failure: c.failure ?? null });
  }
  return out;
}

// A Unity report names classes, not files: link each case through the class its file declares. Without
// a report, unity-test.mjs's own last line says why.
function unityEvidence(text, res, { cwd, tests }) {
  if (text == null) {
    const why = String(res.tail ?? "")
      .match(/^\[unity-test\] .*$/gm)
      ?.at(-1);
    return { cases: null, problem: why ? `no test result: ${why}` : null };
  }
  const cases = parseUnityResults(text);
  if (!cases) return { cases: null, problem: "the Unity results file is damaged or incomplete" };
  const files = [];
  for (const file of tests)
    try {
      files.push({ file, text: readFileSync(join(cwd, file), "utf8") });
    } catch {
      return { cases: null, problem: `test file not found: ${file}` };
    }
  const linked = linkCases(cases, files);
  return { cases: linked.cases ?? null, problem: linked.problem ?? null };
}

const OUT_FILE = { gut: "junit.xml", "unity-test": "results.xml" };

/**
 * Run argv through its adapter. -> { runner, code, tail, cases } with cases null when no report was
 * produced; { unsupported } for a runner with no adapter; `problem` says why a Unity run is no evidence.
 * The report file lives under var/state. `show` also prints the runner's own output.
 */
export function runWithEvidence(argv, { cwd, root, tests, run = runCommand, show = false }) {
  const r = runnerFor(argv);
  if (r.unsupported) return { unsupported: r.unsupported, code: null, tail: "", cases: null };
  const dir = join(root, STATE_DIR, "test-first", "runs");
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(join(dir, "run-"));
  const out = join(tmp, OUT_FILE[r.id] ?? "cases.jsonl");
  try {
    const res = run(r.build(out, show), {
      cwd,
      show,
      ...(r.timeoutMs ? { timeoutMs: r.timeoutMs } : {}),
    });
    // A project .gutconfig.json with junit_xml_timestamp renames the report junit_<unix time>.xml.
    const stamped =
      r.id === "gut" ? readdirSync(tmp).filter((f) => /^junit_[\d.]+\.xml$/.test(f)) : [];
    let text = null;
    try {
      text = readFileSync(stamped.length === 1 ? join(tmp, stamped[0]) : out, "utf8");
    } catch {}
    if (r.id === "unity-test")
      return {
        runner: r.id,
        code: res.code,
        tail: res.tail,
        ...unityEvidence(text, res, { cwd, tests }),
      };
    const raw = text == null ? null : r.id === "gut" ? parseGutJunit(text) : parseNodeLines(text);
    const cases = raw && attribute(raw, { cwd, tests, runner: r.id });
    return { runner: r.id, code: res.code, tail: res.tail, cases };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Problems that make ANY run unusable as evidence ([] = usable). */
export function evidenceProblems(ev, tests) {
  if (ev.unsupported) return [ev.unsupported];
  if (ev.code === null) return [`the test command did not run: ${String(ev.tail ?? "").trim()}`];
  if (ev.problem) return [ev.problem];
  if (!Array.isArray(ev.cases))
    return [
      "the runner produced no case report — an infrastructure failure, not a test result" +
        (/class_names have not been imported/.test(ev.tail ?? "")
          ? " (GUT is not imported: run `godot --headless --import` once in the project, then re-run)"
          : ""),
    ];
  const out = [];
  for (const t of tests) {
    const mine = ev.cases.filter((c) => c.file === t);
    const infra = mine.filter((c) => c.failure === "infra");
    if (infra.length) out.push(`${t}: infrastructure failure (the file did not load or run)`);
    else if (!mine.length)
      out.push(
        `${t}: no test case from this file ran — an infrastructure failure (a parse or import ` +
          "error kept the file from loading; GUT skips such a script and exits 0) or a wrong path",
      );
  }
  return out;
}

const keyOf = (c) => `${c.file}::${c.name}`;

/** Why this run is not a valid RED for `tests` ([] = it is). */
export function redProblems(ev, tests) {
  const base = evidenceProblems(ev, tests);
  if (base.length) return base;
  if (!ev.cases.some((c) => c.status === "fail"))
    return [
      "NOT RED: the tests PASS on the untouched code, so they do not test the missing behaviour. " +
        "Write a test that fails for the right reason (an assertion on the missing behaviour), then re-run red.",
    ];
  const out = [];
  for (const t of tests)
    if (!ev.cases.some((c) => c.file === t && c.status === "fail" && c.failure === "assertion"))
      out.push(
        `${t}: no acceptance case failed on an ASSERTION — a red must fail for the right reason, not on a thrown error or import`,
      );
  return out;
}

/** Why this run is not GREEN for `tests` against the cases recorded at red ([] = it is). */
export function greenProblems(ev, tests, redCases) {
  const base = evidenceProblems(ev, tests);
  if (base.length) return base;
  const out = [];
  if (ev.code !== 0) out.push(`the command exited ${ev.code}`);
  for (const c of ev.cases.filter((x) => x.status === "fail"))
    out.push(`${c.file}: case "${c.name}" fails (${c.failure ?? "?"})`);
  const passed = new Map();
  for (const c of ev.cases.filter((x) => x.status === "pass"))
    passed.set(keyOf(c), (passed.get(keyOf(c)) ?? 0) + 1);
  for (const c of redCases.filter((x) => x.status !== "skip")) {
    const n = passed.get(keyOf(c)) ?? 0;
    if (n > 0) passed.set(keyOf(c), n - 1);
    else out.push(`${c.file}: red-recorded case "${c.name}" did not run and pass`);
  }
  return [...new Set(out)];
}
