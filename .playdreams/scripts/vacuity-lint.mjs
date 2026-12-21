import "./lib/script-run.mjs";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// A check whose subject is a DISCOVERED set reports success in proportion to how badly its
// discovery broke: enumerate nothing, iterate nothing, assert nothing, pass. Three of the four
// instruments that failed in one project would have been caught by one shape — assert the
// enumeration is NON-EMPTY first, then assert the property. This lint finds tests that skipped the
// first assertion, so the rule is code rather than a sentence (doctrine Non-negotiable #8).
//
// HEURISTIC, and deliberately so: it proves a non-emptiness assertion is PRESENT, never that it
// guards the right collection. A flagged test is a prompt to read it, not automatically a defect.

const DISCOVERY_RE =
  /\b(?:readdirSync|readdir|globSync|opendirSync|readDirRecursive|walkSync|listFiles|discover[A-Z]\w*)\s*\(|["']ls-files["']/;
const ITERATION_RE =
  /\bfor\s*\(|\bfor\s+await\s*\(|\.(?:forEach|map|every|some|flatMap|filter)\s*\(/;
const NON_EMPTY_RES = [
  /assert\.ok\([^;]*\.(?:length|size)\b/,
  /assert\(\s*[^;]*\.(?:length|size)\b/,
  /\.(?:length|size)\s*(?:>|>=|!==|!=)\s*0\b/,
  /\.(?:length|size)\s*>=\s*[1-9]/,
  /assert\.(?:notEqual|notStrictEqual|notDeepEqual)\(\s*[^,]*\.(?:length|size)\s*,\s*0/,
  /assert\.(?:equal|strictEqual|deepEqual|deepStrictEqual)\(\s*[^,]*\.(?:length|size)\s*,\s*[1-9]/,
];

// Split a test file into its `test(...)` / `it(...)` blocks (a block runs to the next one).
export function testBlocks(content) {
  const lines = content.split(/\r?\n/);
  const starts = [];
  lines.forEach((line, i) => {
    const m = /^\s*(?:test|it)\s*\(\s*[`"']([^`"']*)/.exec(line);
    if (m) starts.push({ line: i + 1, name: m[1] });
  });
  return starts.map((s, idx) => ({
    name: s.name,
    line: s.line,
    body: lines
      .slice(s.line - 1, starts[idx + 1] ? starts[idx + 1].line - 1 : lines.length)
      .join("\n"),
  }));
}

export function hasNonEmptyAssertion(body) {
  return NON_EMPTY_RES.some((re) => re.test(body));
}

export function vacuityVerdict(files) {
  const violations = [];
  for (const f of files) {
    for (const block of testBlocks(f.content)) {
      if (!DISCOVERY_RE.test(block.body)) continue;
      if (!ITERATION_RE.test(block.body)) continue;
      if (hasNonEmptyAssertion(block.body)) continue;
      violations.push({
        rule: "vacuous-discovery",
        path: f.path,
        line: block.line,
        message: `test "${block.name}" asserts a property over a DISCOVERED set without first asserting the set is non-empty — it passes when discovery finds nothing`,
      });
    }
  }
  return {
    ok: violations.length === 0,
    violations,
    reason: violations.length
      ? `${violations.length} discovery-based check(s) can pass vacuously`
      : "ok",
  };
}

// CLI: node vacuity-lint.mjs <file.test.mjs> [...] — prints JSON, exit 1 if not ok.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const paths = process.argv.slice(2).filter((a) => !a.startsWith("--"));
  if (paths.length === 0) {
    console.error("usage: node vacuity-lint.mjs <file.test.mjs> [<file.test.mjs> ...]");
    process.exit(1);
  }
  const verdict = vacuityVerdict(paths.map((p) => ({ path: p, content: readFileSync(p, "utf8") })));
  console.log(JSON.stringify(verdict, null, 2));
  process.exit(verdict.ok ? 0 : 1);
}
