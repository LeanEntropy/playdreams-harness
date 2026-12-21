// characters-unity-proof-checks — the pure half of characters-unity-proof.mjs: read Unity's NUnit
// results XML, judge each batch run's log as evidence, and map the named proof tests to the checks.
// Nothing here runs Unity; characters-unity-proof.test.mjs covers it.
import { scanCompileLog } from "./unity-batch-compile.mjs";

const EDIT = "PlayDreams.Characters.Proof.CharacterProofEditTests";
const PLAY = "PlayDreams.Characters.Proof.CharacterProofPlayTests";

// One named Unity test per check (characters-unity-proof-cs*.mjs).
export const CHECKS = Object.freeze([
  { id: "import", mode: "EditMode", test: `${EDIT}.Import` },
  { id: "digest", mode: "EditMode", test: `${EDIT}.Digest` },
  { id: "body-clips", mode: "EditMode", test: `${EDIT}.BodyClips` },
  { id: "face-clip", mode: "EditMode", test: `${EDIT}.FaceClip` },
  { id: "head-offset", mode: "PlayMode", test: `${PLAY}.HeadOffset` },
  { id: "eye-atlas", mode: "PlayMode", test: `${PLAY}.EyeAtlas` },
  { id: "socket", mode: "EditMode", test: `${EDIT}.Socket` },
  { id: "loadout", mode: "PlayMode", test: `${PLAY}.Loadout` },
  { id: "springs", mode: "EditMode", test: `${EDIT}.Springs` },
]);

// What a finished run writes: a -quit run (unity-batch-compile.mjs) and a -runTests run.
export const QUIT_DONE = /Exiting batchmode successfully now!|Batchmode quit successfully invoked/;
export const TESTS_DONE = /Test run completed\. Exiting with code \d+/;
export const IMPORTED = /Imported (\d+) characters into /;

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const decode = (s) =>
  String(s ?? "").replace(/&(amp|lt|gt|quot|apos|#\d+);/g, (_, e) =>
    e[0] === "#" ? String.fromCharCode(Number(e.slice(1))) : ENTITIES[e],
  );
const attr = (tag, name) => {
  const m = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return m ? decode(m[1]) : null;
};
const cdata = (body, el) => {
  const m = new RegExp(`<${el}>\\s*<!\\[CDATA\\[([\\s\\S]*?)\\]\\]>\\s*</${el}>`).exec(body);
  return m ? m[1] : "";
};

/** NUnit3 results XML → { total, passed, failed, cases: [{ name, result, message, output }] } | null. */
export function parseResults(xml) {
  const s = String(xml ?? "");
  const run = /<test-run\b[^>]*>/.exec(s);
  if (!run) return null;
  const cases = [];
  for (const m of s.matchAll(/<test-case\b([^>]*?)(\/>|>([\s\S]*?)<\/test-case>)/g)) {
    const body = m[3] ?? "";
    cases.push({
      name: attr(m[1], "fullname"),
      result: attr(m[1], "result"),
      message: cdata(body, "message").trim(),
      output: cdata(body, "output"),
    });
  }
  const n = (k) => Number(attr(run[0], k) ?? Number.NaN);
  return { total: n("total"), passed: n("passed"), failed: n("failed"), cases };
}

/**
 * One batch run as evidence → { status: "ok" | "fail" | "unverifiable" | "blocked", reason }.
 * run = { logStatus, log, exitCode, spawnError, kind: "quit" | "tests", results? }.
 */
export function judgeRun(run) {
  if (run.spawnError && run.logStatus !== "ok")
    return { status: "unverifiable", reason: `Unity did not run: ${run.spawnError}` };
  if (run.logStatus !== "ok")
    return { status: "unverifiable", reason: `no evidence: the run's log is ${run.logStatus}` };
  const scan = scanCompileLog(run.log);
  if (scan.projectOpenElsewhere)
    return { status: "blocked", reason: "another Unity instance has the proof project open" };
  if (scan.license) return { status: "fail", reason: "activate a Unity licence" };
  if (scan.packageError)
    return {
      status: "fail",
      reason: `Package Manager could not resolve the packages (the first glTFast resolve needs network): ${scan.packageError}`,
    };
  if (scan.errors.length || scan.compileFailed) {
    const first = scan.errors[0];
    return {
      status: "fail",
      reason: `compile errors: ${first ? `${first.file}(${first.line}): ${first.code} ${first.message}` : "Scripts have compiler errors"}`,
    };
  }
  if (run.kind === "tests") {
    if (!TESTS_DONE.test(run.log))
      return { status: "unverifiable", reason: "the log carries no test-run completion marker" };
    if (!run.results) return { status: "unverifiable", reason: "no results XML from this run" };
    return { status: "ok", reason: `${run.results.passed}/${run.results.total} passed` };
  }
  if (run.exitCode !== 0) {
    const ex = /^(\w+(?:\.\w+)*Exception: .*)$/m.exec(run.log);
    return {
      status: "fail",
      reason: `Unity exited ${run.exitCode ?? "abnormally"}${ex ? `: ${ex[1]}` : ""}`,
    };
  }
  if (!QUIT_DONE.test(run.log))
    return { status: "unverifiable", reason: "the log carries no batchmode completion marker" };
  return { status: "ok", reason: "completed" };
}

const detailOf = (c) => {
  const line = c.output.split(/\r?\n/).find((l) => l.startsWith("PD_DETAIL "));
  return line ? line.slice(10).trim() : "passed";
};

/**
 * The checks of one proof: each id passes only when its named test passed in its mode's results.
 * `results` = { EditMode, PlayMode } (parseResults output). `imported` = characters ImportBatch
 * reported (null when the import run gave no such line); `expected` = characters published.
 */
export function judgeChecks({ results, imported, expected }) {
  const out = CHECKS.map(({ id, mode, test }) => {
    const c = results[mode]?.cases.find((x) => x.name === test);
    if (!c) return { id, status: "fail", detail: `${test} did not run (${mode})` };
    if (c.result !== "Passed")
      return {
        id,
        status: "fail",
        detail: `${test} ${c.result}: ${c.message.split(/\r?\n/)[0] || "(no message)"}`,
      };
    return { id, status: "pass", detail: detailOf(c) };
  });
  const imp = out[0];
  if (imp.status === "pass" && imported !== expected) {
    imp.status = "fail";
    imp.detail = `ImportBatch reported ${imported ?? "no"} character(s), ${expected} published`;
  }
  // Every other test of both runs (the package's own EditMode/PlayMode suites) must pass too.
  const named = new Set(CHECKS.map((c) => c.test));
  const rest = ["EditMode", "PlayMode"].flatMap((mode) =>
    (results[mode]?.cases ?? []).filter((c) => !named.has(c.name)).map((c) => ({ mode, ...c })),
  );
  const bad = rest.filter((c) => c.result !== "Passed");
  out.push(
    bad.length || !rest.length
      ? {
          id: "package-tests",
          status: "fail",
          detail: rest.length
            ? `failed: ${bad.map((c) => `${c.name} (${c.result})`).join(", ")}`
            : "the package's own tests did not run",
        }
      : {
          id: "package-tests",
          status: "pass",
          detail: `${rest.length} package test(s) passed (${["EditMode", "PlayMode"].map((m) => `${m} ${rest.filter((c) => c.mode === m).length}`).join(", ")})`,
        },
  );
  return out;
}
