import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extractCodeBlocks,
  lintBlocksWithBiome,
  newFileClaims,
  planLintVerdict,
  scopeExclusions,
  trackedMatch,
} from "./plan-lint.mjs";

const fence = "```";

// --- rule 3: uncited-exclusion ----------------------------------------------------------------
const tree = { "src/a.mjs": 40, "src/b.mjs": 10 };
const scopeOpts = { exists: (p) => p in tree, lineCount: (p) => tree[p] ?? 0 };

test("scopeExclusions reads list items under an out-of-scope heading, both citation forms", () => {
  const plan = [
    "## Tasks",
    "- `src/a.mjs` is edited here (not an exclusion)",
    "## Out of scope",
    "- `src/a.mjs:12` — the loader is untouched",
    "- `src/b.mjs`:3 — read-only helper",
    "- `src/c.mjs` — just a type file",
    "- plain prose without a path",
    `${fence}`,
    "- `src/d.mjs` inside a fence is ignored",
    `${fence}`,
    "### Why",
    "- `src/e.mjs` under a SUB-heading still counts",
    "## Next section",
    "- `src/f.mjs` after the section ends does not",
  ].join("\n");
  assert.deepEqual(scopeExclusions(plan), [
    { path: "src/a.mjs", line: 4, citedLine: 12 },
    { path: "src/b.mjs", line: 5, citedLine: 3 },
    { path: "src/c.mjs", line: 6, citedLine: null },
    { path: "src/e.mjs", line: 12, citedLine: null },
  ]);
});

test("planLintVerdict blocks an exclusion with no citation, a missing file, or a line past the end", () => {
  const plan = ["# Plan", "## Not in scope", "- `src/a.mjs` — just config", ""].join("\n");
  const v = planLintVerdict(plan, scopeOpts);
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "uncited-exclusion");
  assert.match(v.violations[0].message, /carries no `<path>:<line>` citation/);

  const missing = planLintVerdict("## Excluded\n- `src/zz.mjs:1`\n", scopeOpts);
  assert.match(missing.violations[0].message, /does not exist/);
  const past = planLintVerdict("## Excluded\n- `src/b.mjs:11`\n", scopeOpts);
  assert.match(past.violations[0].message, /has 10 line\(s\)/);
});

test("planLintVerdict passes a cited exclusion whose file and line exist; no section is no finding", () => {
  const ok = planLintVerdict("## Out of scope\n- `src/a.mjs:40` — the last line\n", scopeOpts);
  assert.equal(ok.ok, true, JSON.stringify(ok.violations));
  assert.equal(
    planLintVerdict("## Tasks\n- `src/zz.mjs` is created\n", scopeOpts).violations.length,
    0,
  );
});

test("newFileClaims picks up backticked paths on a new/create line, ignoring prose words", () => {
  const plan = [
    "### Task 1",
    "Create `.playdreams/scripts/telemetry.test.mjs` with the new assertions.",
    "Add a new field to `paths.mjs` — an edit, not a creation.",
    "`docs/GDD.md` is only referenced here.",
  ].join("\n");
  const claims = newFileClaims(plan);
  assert.deepEqual(
    claims.map((c) => c.path),
    [".playdreams/scripts/telemetry.test.mjs"],
  );
  assert.equal(claims[0].line, 2);
});

test("newFileClaims reads the `(new)` tag form and skips fenced code", () => {
  const plan = [
    "Files: `scripts/a.mjs` (new), `scripts/b.mjs` (edit)",
    fence + "js",
    'const dir = createDir("`scripts/c.mjs`");',
    fence,
  ].join("\n");
  assert.deepEqual(
    newFileClaims(plan).map((c) => c.path),
    ["scripts/a.mjs"],
  );
});

test("newFileClaims does not claim a line that says the opposite in words", () => {
  const plan = [
    "### 5.1 Gap A — `jen-remove-bg.mjs` batch mode (edit, not new file)",
    "`scripts/keep.mjs` is an existing file we extend.",
  ].join("\n");
  assert.deepEqual(newFileClaims(plan), []);
});

test("trackedMatch matches exactly and by path-segment suffix, not by substring", () => {
  const tracked = [".playdreams/scripts/telemetry.test.mjs", "docs/GDD.md"];
  assert.equal(
    trackedMatch("telemetry.test.mjs", tracked),
    ".playdreams/scripts/telemetry.test.mjs",
  );
  assert.equal(trackedMatch("docs/GDD.md", tracked), "docs/GDD.md");
  assert.equal(trackedMatch("etry.test.mjs", tracked), null);
});

test("planLintVerdict blocks a plan that calls a HEAD-tracked file new", () => {
  const plan = "Create `scope-state.test.mjs` with the two new cases.";
  const v = planLintVerdict(plan, { trackedFiles: [".playdreams/scripts/scope-state.test.mjs"] });
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "new-file-tracked");
  assert.match(v.violations[0].message, /TRACKED at HEAD/);
});

test("planLintVerdict passes when the file really is new", () => {
  const plan = "Create `.playdreams/scripts/brand-new.mjs`.";
  const v = planLintVerdict(plan, { trackedFiles: [".playdreams/scripts/other.mjs"] });
  assert.equal(v.ok, true);
  assert.equal(v.violations.length, 0);
});

test("extractCodeBlocks records each block's opening line and language", () => {
  const plan = ["intro", fence + "js", "const a = 1;", fence, "mid", fence, "plain", fence].join(
    "\n",
  );
  const blocks = extractCodeBlocks(plan);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].lang, "js");
  assert.equal(blocks[0].line, 2);
  assert.equal(blocks[0].code, "const a = 1;");
  assert.equal(blocks[1].lang, "");
});

test("planLintVerdict lints embedded js blocks once they cross the line threshold", () => {
  const code = Array.from({ length: 25 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const plan = [fence + "js", code, fence].join("\n");
  const seen = [];
  const v = planLintVerdict(plan, {
    trackedFiles: [],
    lintBlocks: (blocks) => {
      seen.push(blocks.length);
      return [{ rule: "lint/suspicious/noAssignInExpressions", severity: "error", blockLine: 1 }];
    },
  });
  assert.deepEqual(seen, [1]);
  assert.equal(v.ok, false);
  assert.equal(v.violations[0].rule, "embedded-code-lint");
  assert.equal(v.stats.lintedBlocks, 1);
});

test("planLintVerdict skips the lint pass below the embedded-code threshold", () => {
  const plan = [fence + "js", "const a = 1;", fence].join("\n");
  let called = false;
  const v = planLintVerdict(plan, {
    trackedFiles: [],
    lintBlocks: () => {
      called = true;
      return [];
    },
  });
  assert.equal(called, false);
  assert.equal(v.ok, true);
  assert.equal(v.stats.lintedBlocks, 0);
});

test("planLintVerdict drops fragment-extraction noise but keeps real errors", () => {
  const code = Array.from({ length: 25 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const plan = [fence + "js", code, fence].join("\n");
  const diags = [
    { rule: "lint/correctness/noUnusedVariables", severity: "warning", blockLine: 1 },
    { rule: "lint/suspicious/noAssignInExpressions", severity: "error", blockLine: 1 },
  ];
  const v = planLintVerdict(plan, { trackedFiles: [], lintBlocks: () => diags });
  assert.equal(v.violations.length, 1);
  assert.match(v.violations[0].message, /noAssignInExpressions/);

  const all = planLintVerdict(plan, { trackedFiles: [], lintBlocks: () => diags, allRules: true });
  assert.equal(all.violations.length, 2);
});

test("a lint warning alone does not block; an error does", () => {
  const code = Array.from({ length: 25 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const plan = [fence + "js", code, fence].join("\n");
  const warn = planLintVerdict(plan, {
    trackedFiles: [],
    lintBlocks: () => [{ rule: "lint/style/useConst", severity: "warning", blockLine: 1 }],
  });
  assert.equal(warn.ok, true);
  assert.equal(warn.violations.length, 1);
});

// The real Biome path — the whole point of I024 is that the repo's OWN lint contract sees the
// plan's code, so a stubbed linter alone would not prove the check works.
test("lintBlocksWithBiome flags the plan-prescribed (map[k] ??= []).push(x) as an error", () => {
  const res = lintBlocksWithBiome([
    {
      lang: "js",
      line: 7,
      code: ["export function add(map, k, x) {", "  (map[k] ??= []).push(x);", "}"].join("\n"),
    },
  ]);
  assert.equal(res.available, true, "Biome must resolve by walking up from the repo root");
  const diags = res.diagnostics;
  const hit = diags.find((d) => d.rule === "lint/suspicious/noAssignInExpressions");
  assert.ok(hit, `expected noAssignInExpressions, got ${JSON.stringify(diags)}`);
  assert.equal(hit.severity, "error");
  assert.equal(hit.blockLine, 7);
});

// --- I094: an unavailable linter is unverifiable, never a silent ok ---------------------------
test("an unavailable Biome makes the verdict unverifiable with lintedBlocks 0", () => {
  const code = Array.from({ length: 25 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const plan = [fence + "js", code, fence].join("\n");
  const v = planLintVerdict(plan, { trackedFiles: [], lintBlocks: () => ({ available: false }) });
  assert.equal(v.verdict, "unverifiable");
  assert.equal(v.lint, "unavailable");
  assert.equal(v.stats.lintedBlocks, 0);
  assert.equal(v.ok, false);
});

test("a blocking violation still wins over an unavailable linter", () => {
  const code = Array.from({ length: 25 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const plan = ["Create `a.test.mjs`.", fence + "js", code, fence].join("\n");
  const v = planLintVerdict(plan, {
    trackedFiles: ["s/a.test.mjs"],
    lintBlocks: () => ({ available: false }),
  });
  assert.equal(v.verdict, "fail");
});

test("a linter that ran reports verdict pass and lint ran", () => {
  const code = Array.from({ length: 25 }, (_, i) => `const x${i} = ${i};`).join("\n");
  const plan = [fence + "js", code, fence].join("\n");
  const v = planLintVerdict(plan, {
    trackedFiles: [],
    lintBlocks: () => ({ available: true, diagnostics: [] }),
  });
  assert.equal(v.verdict, "pass");
  assert.equal(v.lint, "ran");
  assert.equal(v.stats.lintedBlocks, 1);
});

// --- I178: a red step must fail on an assertion, not on a missing module or parse error --------
test("non-assertion-red flags a red step that expects Cannot find module", () => {
  const plan = [
    "### Task 1",
    "Step 2: run `node --test x.test.mjs` — Expected: FAIL with `Cannot find module './x.mjs'`",
  ].join("\n");
  const v = planLintVerdict(plan, {});
  const hit = v.violations.find((x) => x.rule === "non-assertion-red");
  assert.ok(hit, JSON.stringify(v.violations));
  assert.equal(hit.line, 2);
  assert.match(hit.message, /stub/i);
  assert.equal(v.ok, false);
});

test("non-assertion-red covers the other wrong-reason reds and skips code fences", () => {
  for (const msg of [
    "ERR_MODULE_NOT_FOUND",
    "Parse Error",
    "Identifier not found",
    "Could not find type",
  ])
    assert.equal(planLintVerdict(`Expected red: ${msg}`, {}).ok, false, msg);
  const inCode = [fence + "js", "assert.throws(f, /Cannot find module/); // expected", fence].join(
    "\n",
  );
  assert.equal(planLintVerdict(inCode, {}).ok, true);
  assert.equal(planLintVerdict("Expected: FAIL — assert.equal 3 !== 4", {}).ok, true);
});

test("baseline-without-command flags a baseline with no command in its section (advisory)", () => {
  const plan = [
    "## Baseline",
    "Baseline: 412 pass, 3 fail.",
    "## Tasks",
    "`node --test a.mjs`",
  ].join("\n");
  const v = planLintVerdict(plan, {});
  const hit = v.violations.find((x) => x.rule === "baseline-without-command");
  assert.ok(hit, JSON.stringify(v.violations));
  assert.equal(hit.line, 2);
  assert.equal(v.ok, true);
  const withCmd = [
    "## Baseline",
    "Baseline: 412 pass, 3 fail via `node --test .playdreams/scripts`",
  ].join("\n");
  assert.equal(planLintVerdict(withCmd, {}).violations.length, 0);
});
