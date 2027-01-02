#!/usr/bin/env node
// gut-vacuity-lint — the GDScript-GUT analog of vacuity-lint.mjs (A6). vacuity-lint parses
// `test(...)`/`it(...)` in `.mjs` and can never see a `func test_*()` GUT check scene, where the
// same two self-fooling shapes recur:
//
//  (a) gut-vacuous-discovery — a `func test_*` asserts a property over a DISCOVERED set
//      (DirAccess / get_files / find_children) without first asserting the set is NON-EMPTY, so it
//      passes in proportion to how badly discovery broke (the exact shape vacuity-lint catches).
//  (b) gut-source-text-unstripped — a `func test_*` reads a script/shader's SOURCE TEXT and asserts
//      a pattern present/absent WITHOUT stripping comments + strings first, so the file's own
//      warning comment (or a string literal naming the pattern) makes a "never does X" check
//      un-passable, or a bare match reports success vacuously (idx71). The fix is
//      `assert_source_absent` / the source-strip helper.
//
// HEURISTIC by design (like vacuity-lint): a flagged block is a prompt to read the test, not
// automatically a defect. Comment/string-aware via source-strip, so a mention in prose never fires.
//
//   node gut-vacuity-lint.mjs <tests/**/*.gd> [...]   # JSON verdict, exit 1 if not ok
import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { stripGdStringsAndComments } from "./lib/source-strip.mjs";
import { nonEmpty, report, verdict } from "./verdict.mjs";

const DISCOVERY_RE = /\bDirAccess\b|\.get_files\s*\(|\.get_directories\s*\(|\bfind_children\s*\(/;
const ITERATION_RE = /\bfor\s+\w+\s+in\b/;
// A non-emptiness precondition, in the spellings GUT check scenes use.
const NON_EMPTY_RES = [
  /assert_(?:gt|gte|ge)\s*\([^,]*\.size\s*\(\)\s*,\s*0\b/,
  /assert_(?:gt|gte|ge)\s*\([^,]*\.size\s*\(\)\s*,\s*[1-9]/,
  /assert_ne\s*\([^,]*\.size\s*\(\)\s*,\s*0\b/,
  /assert_true\s*\([^)]*\.size\s*\(\)\s*(?:>|>=)\s*[0-9]/,
  /assert_false\s*\([^)]*\.is_empty\s*\(\)/,
  /assert_true\s*\([^)]*!\s*[\w().]*is_empty\s*\(\)/,
  /\.size\s*\(\)\s*(?:>|>=|!=)\s*0\b/,
  /\.size\s*\(\)\s*>=\s*[1-9]/,
];

// A read of another file's SOURCE TEXT.
const SOURCE_READ_RE = /get_as_text\s*\(|\.source_code\b|\.code\b/;
// A text-membership assertion over that source.
const TEXT_ASSERT_RE = /\.(?:contains|find|count|match)\s*\(|\bRegEx\b/;
// Evidence the block already strips comments/strings before matching.
const STRIP_RE = /assert_source_absent|source[_-]?strip|strip[_\w]*comment|replace\s*\(\s*["']#/i;

// Split a GDScript file into `func test_*()` blocks. Funcs are top-level (indent 0); a block runs
// from its `func test` line to the NEXT `func ` line (test or not).
export function gutTestBlocks(content) {
  const lines = content.split(/\r?\n/);
  const funcs = [];
  lines.forEach((line, i) => {
    if (/^\s*func\s+\w+/.test(line)) funcs.push(i);
  });
  const blocks = [];
  funcs.forEach((start, idx) => {
    const name = /^\s*func\s+(\w+)/.exec(lines[start])?.[1] ?? "";
    if (!/^test_/.test(name)) return;
    const end = funcs[idx + 1] ?? lines.length;
    blocks.push({ name, line: start + 1, body: lines.slice(start, end).join("\n") });
  });
  return blocks;
}

export const hasNonEmptyAssertion = (body) => NON_EMPTY_RES.some((re) => re.test(body));

export function gutVacuityVerdict(files) {
  const violations = [];
  for (const f of files) {
    // Blocks parsed from ORIGINAL source (so a strip-marker in code/strings is still visible), but
    // the discovery/assert pattern-matching runs on a comment/string-STRIPPED copy so a mention in
    // prose never fires.
    for (const block of gutTestBlocks(f.content)) {
      const { name, line } = block;
      const code = stripGdStringsAndComments(block.body);
      if (DISCOVERY_RE.test(code) && ITERATION_RE.test(code) && !hasNonEmptyAssertion(code)) {
        violations.push({
          rule: "gut-vacuous-discovery",
          path: f.path,
          line,
          message: `test "${name}" asserts over a DISCOVERED set without first asserting it is non-empty — it passes when discovery finds nothing`,
        });
      }
      if (SOURCE_READ_RE.test(code) && TEXT_ASSERT_RE.test(code) && !STRIP_RE.test(block.body)) {
        violations.push({
          rule: "gut-source-text-unstripped",
          path: f.path,
          line,
          message: `test "${name}" searches a file's SOURCE TEXT without stripping comments/strings — a warning comment or string literal makes the check un-passable or vacuous; use assert_source_absent / the source-strip helper`,
        });
      }
    }
  }
  return {
    ok: violations.length === 0,
    violations,
    reason: violations.length ? `${violations.length} GUT vacuity/source-text risk(s)` : "ok",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (paths.length === 0) {
    console.error("usage: node gut-vacuity-lint.mjs <tests/**/*.gd> [...]");
    process.exit(1);
  }
  const v = gutVacuityVerdict(paths.map((p) => ({ path: p, content: readFileSync(p, "utf8") })));
  console.log(JSON.stringify(v, null, 2));
  const empty = nonEmpty(paths.length, "GUT check scene(s)", "no files given to scan");
  process.exit(
    report(
      "gut-vacuity-lint",
      empty ??
        (v.ok
          ? verdict({
              status: "pass",
              checked: paths.length,
              of: paths.length,
              unit: "GUT check scene(s)",
            })
          : verdict({
              status: "fail",
              checked: paths.length,
              of: paths.length,
              unit: "GUT check scene(s)",
              reason: v.reason,
            })),
    ),
  );
}
