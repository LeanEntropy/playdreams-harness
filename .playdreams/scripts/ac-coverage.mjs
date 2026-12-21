#!/usr/bin/env node
// ac-coverage — ADVISORY acceptance-criteria -> test coverage checker.
//
// Answers exactly ONE question: does every numbered acceptance criterion in a story/feature doc
// have at least one NAMED test tagged to it? Two limits are INHERENT and must never be read as
// closed:
//   (1) coverage != correctness — this proves an AC HAS a named test, never that the test asserts
//       the AC's behavior. That judgment stays with the review's Acceptance Auditor.
//   (2) it depends on honest tagging — an omitted tag reads as uncovered; a mis-tagged hollow test
//       reads as covered.
// The value is turning "the LLM says it wrote tests" into "the harness can NAME the uncovered ACs."
//
// ADVISORY ONLY. Never wired as a Stop-hook block: AC prose is fuzzy and a false block would trap a
// turn. It surfaces as a MEDIUM review finding (wrapper) and an `ac-coverage` line in /reconcile.
// The CLI exits 1 on an uncovered AC so a caller can branch; nothing in the harness gates on it.
//
// Tag convention (engine-agnostic — `#` in .gd, `//` in .cs/.ts):
//   func test_health_clamps_at_zero() -> void:  # AC: 1-2-player-health/3
//   # AC: 3           <- bare form; resolves against the test FILE's story key
//   # AC: 3, 4        <- one test may cover several ACs
//   // AC: 1-2-player-health/1
//
// Pure core (parseAcceptanceCriteria / parseTestAcTags / computeCoverage) + a thin I/O shell.
import "./lib/script-run.mjs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { pathToFileURL } from "node:url";
// Static on purpose: ac-untagged imports parseTestAcTags from here, so a top-level dynamic import
// of it deadlocks on the cycle (exit 13); neither side uses the other's bindings at eval time.
import { buildUntaggedReport, printUntagged } from "./ac-untagged.mjs";
import { resolveGameRoot } from "./game-dir.mjs";

// Story/feature docs carrying "## Acceptance Criteria". Both are scanned by default; either may
// be absent (an advisory checker finds nothing and exits 0 rather than complaining).
export const STORY_DIR_CANDIDATES = ["docs/stories", "docs/features"];
export const TEST_FILE_EXTS = new Set([".gd", ".cs", ".ts", ".tsx", ".js", ".mjs"]);

const HEADING = /^#{1,6}\s/;
const AC_HEADING = /^#{1,6}\s*acceptance\s+criteria\s*:?\s*$/i;
const NUMBERED = /^\s*(\d+)[.)]\s+(.*\S)\s*$/;
// An AC the author declared non-testable. Ignored — it cannot be "uncovered".
const NON_CHECKABLE = /^n\s*\/?\s*a\b/i;

// --- pure: story doc -> [{ n, text }] --------------------------------------------------------
// The numbered list under `## Acceptance Criteria`. NON-numbered lines in that section (prose,
// bullets, an "N/A — not testable" note) are ignored by construction.
export function parseAcceptanceCriteria(md) {
  const out = [];
  const seen = new Set();
  let inSection = false;
  for (const line of String(md ?? "").split(/\r?\n/)) {
    if (HEADING.test(line)) {
      inSection = AC_HEADING.test(line);
      continue;
    }
    if (!inSection) continue;
    const m = NUMBERED.exec(line);
    if (!m) continue;
    const n = Number(m[1]);
    if (seen.has(n) || NON_CHECKABLE.test(m[2])) continue;
    seen.add(n);
    out.push({ n, text: m[2] });
  }
  return out;
}

// --- pure: test file -> [{ storyKey, n, testName }] -------------------------------------------
const TAG = /\bAC:\s*([^\n]+)/g;
const TAG_PART = /^(?:([A-Za-z0-9][\w.-]*)\/)?(\d+)$/;
const TEST_NAME_PATTERNS = [
  /\bfunc\s+(test_\w+)/, // GDScript / GUT
  /\b(?:void|Task|IEnumerator)\s+(\w+)\s*\(/, // C# / NUnit
  /\b(?:it|test)\s*\(\s*["'`]([^"'`]+)["'`]/, // TS / JS
];

// Nearest test declaration: search UP from the tag line (a trailing `# AC:` comment sits on the
// func line; a docstring tag sits inside the body), then a few lines DOWN (a tag written above
// the func). Reporting only — a tag with no resolvable name still counts as coverage.
function testNameNear(lines, i) {
  for (let j = i; j >= 0; j--) {
    for (const re of TEST_NAME_PATTERNS) {
      const m = re.exec(lines[j]);
      if (m) return m[1];
    }
  }
  for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
    for (const re of TEST_NAME_PATTERNS) {
      const m = re.exec(lines[j]);
      if (m) return m[1];
    }
  }
  return null;
}

// `storyKey` is the fallback for a BARE `AC: n` tag — the story key carried by the test FILE.
// Null when the file name carries no known story key: such a tag stays unresolved and (being
// advisory) counts for any story rather than manufacturing a false "uncovered".
export function parseTestAcTags(text, { storyKey = null } = {}) {
  const lines = String(text ?? "").split(/\r?\n/);
  const out = [];
  lines.forEach((line, i) => {
    TAG.lastIndex = 0;
    let m = TAG.exec(line);
    while (m !== null) {
      const spec = m[1].replace(/\*\/.*$/, "").replace(/-->.*$/, ""); // close C#/HTML comments
      for (const part of spec.split(",")) {
        const p = TAG_PART.exec(part.trim());
        if (!p) continue;
        out.push({
          storyKey: p[1] ?? storyKey,
          n: Number(p[2]),
          testName: testNameNear(lines, i),
        });
      }
      m = TAG.exec(line);
    }
  });
  return out;
}

// --- pure: coverage ---------------------------------------------------------------------------
// A tag covers an AC when its number matches AND its story key matches (an UNRESOLVED tag —
// storyKey null — matches any story; see parseTestAcTags).
export function computeCoverage({ criteria = [], tags = [], storyKey = null } = {}) {
  const covered = [];
  const uncovered = [];
  const tests = {};
  for (const c of criteria) {
    const hits = tags.filter(
      (t) => t.n === c.n && (t.storyKey == null || storyKey == null || t.storyKey === storyKey),
    );
    if (hits.length === 0) {
      uncovered.push(c.n);
      continue;
    }
    covered.push(c.n);
    tests[c.n] = [...new Set(hits.map((h) => h.testName).filter(Boolean))];
  }
  return { covered, uncovered, tests };
}

// --- I/O shell --------------------------------------------------------------------------------
function walk(dir, pred, acc = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return acc;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, pred, acc);
    else if (pred(p)) acc.push(p);
  }
  return acc;
}

const readSafe = (p) => {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
};

export const storyKeyOf = (file) => basename(file, extname(file));

const normTestName = (file) =>
  basename(file, extname(file))
    .toLowerCase()
    .replace(/^test[_-]/, "")
    .replace(/[_.-]test$/, "");

// Longest known story key contained in the test file's (normalized) name, else null.
export function storyKeyForTestFile(file, storyKeys = []) {
  const n = normTestName(file);
  let best = null;
  for (const k of storyKeys) {
    if (n.includes(String(k).toLowerCase()) && (!best || k.length > best.length)) best = k;
  }
  return best;
}

function defaultTestDirs(root) {
  const dirs = [];
  try {
    dirs.push(join(resolveGameRoot(root), "tests"));
  } catch {
    /* no config / unreadable — the repo-root fallback below still applies */
  }
  dirs.push(join(root, "tests"));
  return [...new Set(dirs)];
}

// Scan story docs + test files and report per-story coverage. `ok` is true when nothing is
// uncovered (including the "nothing to check" case — an advisory checker never invents a failure).
export function buildReport({ root = ".", storiesDirs, testsDirs } = {}) {
  const sDirs = (storiesDirs ?? STORY_DIR_CANDIDATES.map((d) => join(root, d))).filter(existsSync);
  const tDirs = (testsDirs ?? defaultTestDirs(root)).filter(existsSync);
  const testFiles = tDirs.flatMap((d) =>
    walk(d, (p) => TEST_FILE_EXTS.has(extname(p).toLowerCase())),
  );
  const stories = sDirs
    .flatMap((d) => walk(d, (p) => extname(p).toLowerCase() === ".md"))
    .map((f) => ({
      file: f,
      storyKey: storyKeyOf(f),
      criteria: parseAcceptanceCriteria(readSafe(f)),
    }))
    .filter((s) => s.criteria.length > 0);

  const storyKeys = stories.map((s) => s.storyKey);
  const tags = testFiles.flatMap((f) =>
    parseTestAcTags(readSafe(f), { storyKey: storyKeyForTestFile(f, storyKeys) }).map((t) => ({
      ...t,
      file: f,
    })),
  );

  const results = stories.map((s) => {
    const cov = computeCoverage({ criteria: s.criteria, tags, storyKey: s.storyKey });
    return {
      story: s.file,
      storyKey: s.storyKey,
      total: s.criteria.length,
      ...cov,
      uncoveredDetail: s.criteria.filter((c) => cov.uncovered.includes(c.n)),
    };
  });
  const uncoveredTotal = results.reduce((a, r) => a + r.uncovered.length, 0);
  return {
    ok: uncoveredTotal === 0,
    advisory: true,
    storiesScanned: stories.length,
    testsScanned: testFiles.length,
    uncoveredTotal,
    results,
    ...(stories.length === 0
      ? { note: "no story/feature doc with an '## Acceptance Criteria' section — nothing to check" }
      : {}),
  };
}

function printHuman(r) {
  console.log(
    `ac-coverage (ADVISORY): ${r.storiesScanned} story doc(s), ${r.testsScanned} test file(s)`,
  );
  if (r.note) console.log(`  ${r.note}`);
  for (const s of r.results) {
    if (s.uncovered.length === 0) {
      console.log(`[V] ${s.storyKey} — ${s.covered.length}/${s.total} AC covered`);
      continue;
    }
    console.log(
      `[X] ${s.storyKey} — ${s.uncovered.length} of ${s.total} AC have NO tagged test (${s.story})`,
    );
    for (const c of s.uncoveredDetail) console.log(`      AC ${c.n}: ${c.text}`);
  }
  if (r.uncoveredTotal > 0) {
    console.log(
      `\n${r.uncoveredTotal} uncovered acceptance criterion(a). Tag a test with ` +
        "`# AC: <story-key>/<n>` (or a bare `AC: <n>` in a story-named test file). " +
        "Coverage != correctness: a tagged test is not proof the AC holds.",
    );
  }
}

// CLI: node ac-coverage.mjs [--root <dir>] [--stories <dir>] [--tests <dir>] [--json] [--untagged]
// exit 1 when any AC is uncovered, 0 otherwise. `--untagged` inverts the question (tests no AC
// claims — ac-untagged.mjs) and ALWAYS exits 0. FAIL-OPEN: any unexpected error exits 0 with a
// note — an advisory checker must never trap a turn.
const entry = process.argv[1];
if (entry && import.meta.url === pathToFileURL(entry).href) {
  try {
    const argv = process.argv.slice(2);
    const flag = (n) => {
      const i = argv.indexOf(`--${n}`);
      return i >= 0 ? argv[i + 1] : undefined;
    };
    if (argv.includes("--untagged")) {
      const r = buildUntaggedReport({
        root: flag("root") ?? ".",
        testsDirs: flag("tests") ? [flag("tests")] : undefined,
      });
      if (argv.includes("--json")) console.log(JSON.stringify(r, null, 2));
      else printUntagged(r);
      process.exit(0);
    }
    const report = buildReport({
      root: flag("root") ?? ".",
      storiesDirs: flag("stories") ? [flag("stories")] : undefined,
      testsDirs: flag("tests") ? [flag("tests")] : undefined,
    });
    if (argv.includes("--json")) console.log(JSON.stringify(report, null, 2));
    else printHuman(report);
    process.exit(report.ok ? 0 : 1);
  } catch (e) {
    console.log(`ac-coverage: skipped (${e.message}) — advisory checker, never blocks`);
    process.exit(0);
  }
}
