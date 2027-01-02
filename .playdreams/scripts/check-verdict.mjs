#!/usr/bin/env node
// check-verdict — ONE canonical verdict line for every headless check scene, and the grep that
// reads it honestly (idx35, subsumes idx55).
//
// THE PROBLEM. Bespoke `godot -s check.gd` scenes each printed their own verdict spelling
// (`[DOOR-PLUG] PASS`, `ALL CHECKS PASSED`, …). A plan-authored `grep -E ']|RESULT|^ FAIL'` matched
// 11 of 16, so a RED suite read as green — and diffing the LAST log line flagged headless Godot's
// intermittent exit-time "N resources still in use" leak lines as failures (idx55/idx69). Both
// vanish once every check emits, and every gate greps, exactly ONE line:
//
//     CHECK-VERDICT: PASS      (the check passed)
//     CHECK-VERDICT: FAIL      (the check failed)
//
// THE HONESTY RULE. ABSENCE IS A FAILURE, never a silent OK: a check that crashed, hung, or was
// never reached prints no verdict line, and `parseCheckVerdict` returns `absent` — which
// `verdictFrom` reports as NOT ok. A gate reads this line, never the log tail, so a trailing leak
// line can no longer flip a passing check.
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { report, unverifiable, verdict } from "./verdict.mjs";

export const VERDICT_PREFIX = "CHECK-VERDICT:";
export const PASS_LINE = `${VERDICT_PREFIX} PASS`;
export const FAIL_LINE = `${VERDICT_PREFIX} FAIL`;
const VERDICT_RE = /^\s*CHECK-VERDICT:\s*(PASS|FAIL)\s*$/gm;

// Parse every canonical verdict line from a check's output. Returns { found, pass, fail } counts.
export function parseCheckVerdict(output) {
  let pass = 0;
  let fail = 0;
  for (const m of String(output ?? "").matchAll(VERDICT_RE)) {
    if (m[1] === "PASS") pass++;
    else fail++;
  }
  return { found: pass + fail, pass, fail };
}

// The verdict.mjs-shaped answer: ok ONLY when at least one verdict line was found AND none failed.
// `absent` (no line at all) is unverifiable → NOT ok, with a reason a gate can print.
export function verdictFrom(output) {
  const c = parseCheckVerdict(output);
  if (c.found === 0)
    return {
      ok: false,
      status: "absent",
      ...c,
      reason:
        "no CHECK-VERDICT: line — the check crashed, hung, or never ran (absence is not a pass)",
    };
  if (c.fail > 0)
    return { ok: false, status: "fail", ...c, reason: `${c.fail} CHECK-VERDICT: FAIL line(s)` };
  return { ok: true, status: "pass", ...c, reason: `${c.pass} check(s) passed` };
}

// Lint: a standalone check scene under tests/ that never PRINTS the canonical line. A "check scene"
// is a .gd that runs itself (`func _init`/`func _ready`) and quits, but emits no CHECK-VERDICT. GUT
// `func test_*` scenes are exempt — they report through GUT, not a print line.
export function missingVerdictVerdict(files) {
  const violations = [];
  for (const f of files) {
    const c = f.content;
    const runsItself =
      /func\s+_(?:init|ready)\s*\(/.test(c) && /get_tree\(\)\.quit\s*\(|\bquit\s*\(/.test(c);
    const isGut = /func\s+test_\w+/.test(c) || /extends\s+GutTest\b/.test(c);
    if (runsItself && !isGut && !c.includes(VERDICT_PREFIX)) {
      violations.push({
        rule: "missing-check-verdict",
        path: f.path,
        message: `standalone check scene prints no "${PASS_LINE}"/"${FAIL_LINE}" line — a suite gate greps for it, and absence reads as a silent OK`,
      });
    }
  }
  return {
    ok: violations.length === 0,
    violations,
    reason: violations.length
      ? `${violations.length} check scene(s) with no canonical verdict line`
      : "ok",
  };
}

// stdin -> string (for `grep -`).
function readStdin() {
  try {
    return readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const argv = process.argv.slice(2);
  const cmd = argv[0];
  if (cmd === "grep") {
    const src = argv[1];
    const output = !src || src === "-" ? readStdin() : readFileSync(src, "utf8");
    const v = verdictFrom(output);
    console.log(JSON.stringify(v, null, 2));
    // absence maps to `unverifiable` (the check produced no verdict — look harder); a FAIL line to
    // fail; all-PASS to pass. Every non-pass exits non-zero.
    const out =
      v.status === "pass"
        ? verdict({ status: "pass", checked: v.pass, of: v.found, unit: "check verdict(s)" })
        : v.status === "fail"
          ? verdict({
              status: "fail",
              checked: v.found,
              of: v.found,
              unit: "check verdict(s)",
              reason: v.reason,
            })
          : unverifiable(v.reason, { of: 0, unit: "check verdict(s)" });
    process.exit(report("check-verdict", out));
  }
  if (cmd === "lint") {
    const paths = argv.slice(1).filter((a) => !a.startsWith("--"));
    if (paths.length === 0) {
      console.error("usage: node check-verdict.mjs lint <tests/**/*.gd> [...]");
      process.exit(1);
    }
    const v = missingVerdictVerdict(
      paths.map((p) => ({ path: p, content: readFileSync(p, "utf8") })),
    );
    console.log(JSON.stringify(v, null, 2));
    process.exit(
      report(
        "check-verdict-lint",
        v.ok
          ? verdict({
              status: "pass",
              checked: paths.length,
              of: paths.length,
              unit: "check scene(s)",
            })
          : verdict({
              status: "fail",
              checked: paths.length,
              of: paths.length,
              unit: "check scene(s)",
              reason: v.reason,
            }),
      ),
    );
  }
  console.error("usage: node check-verdict.mjs <grep <file|-> | lint <files...>>");
  process.exit(1);
}
