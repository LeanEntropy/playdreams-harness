import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { postExport, preExport } from "./build-verify.mjs";
import { validateAll } from "./feature-contract-validate.mjs";
import { parseGutTests, TRACE_HEADER, traceAll, traceLines } from "./feature-trace.mjs";
import { contract, FID, makeProject } from "./lib/feature-checks-fixture.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const SCRIPT = fileURLToPath(new URL("./feature-trace.mjs", import.meta.url));
const TEST_FILE = "tests/unit/test_streak.gd";
const gut = (over = {}) => ({
  id: "lily.scale",
  kind: "gut",
  required: true,
  target: `${TEST_FILE}::test_the_lily_never_scales`,
  clauses: ["R1.1"],
  ...over,
});

const w = (root, rel, body) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), typeof body === "string" ? body : JSON.stringify(body));
};
/** The fixture project with `edit(contract)` applied to its contract. */
function proj({ checks = [gut()], edit = () => {} } = {}) {
  const root = makeProject({ checks });
  const c = contract(checks);
  edit(c);
  w(root, `docs/features/${FID}.contract.json`, c);
  return root;
}
const trace = (root) => traceAll(root).results[FID];
const supersede = (c) => {
  c.rules.push({ ...c.rules[0], id: "R2", quote: "Scale only the blossom." });
  c.clauses[0] = { ...c.clauses[0], status: "superseded", supersededBy: "R2.1" };
  c.clauses.push({ id: "R2.1", rule: "R2", expect: "only the blossom scales", status: "active" });
};

test("clean contract: no gaps", () => {
  assert.deepEqual(trace(proj()), {
    uncovered: [],
    supersededLinks: [],
    unlinkedTests: [],
    clauseMismatches: [],
  });
});

test("an active clause no check links is uncovered", () => {
  const t = trace(proj({ checks: [gut({ clauses: [] })] }));
  assert.deepEqual(t.uncovered, ["R1.1"]);
  assert.match(traceLines(t)[0], /clause R1\.1: active, but no check covers it/);
});

test("a check linked to a superseded clause is reported with its successor", () => {
  const t = trace(proj({ checks: [gut({ required: false })], edit: supersede }));
  assert.deepEqual(t.supersededLinks, [
    { check: "lily.scale", clause: "R1.1", supersededBy: "R2.1" },
  ]);
  assert.deepEqual(t.uncovered, ["R2.1"]);
});

test("a GUT test in an owned path linked to no clause is reported; unowned test files are not", () => {
  const root = proj();
  w(root, "Game/scripts/test_streak_logic.gd", "extends GutTest\n\nfunc test_resets():\n\tpass\n");
  w(root, "Game/other/test_misc.gd", "extends GutTest\n\nfunc test_misc():\n\tpass\n");
  assert.deepEqual(trace(root).unlinkedTests, ["scripts/test_streak_logic.gd::test_resets"]);
});

test("CLAUSE comments are cross-checked against checks[].clauses", () => {
  const root = proj();
  w(
    root,
    `Game/${TEST_FILE}`,
    [
      "extends GutTest",
      `# CLAUSE: ${FID}/R9.9`,
      `# CLAUSE: OTHER-FEATURE/X1.1`,
      "func test_the_lily_never_scales():",
      "\tpass",
      `# CLAUSE: ${FID}/R1.1`,
      "func test_untargeted():",
      "\tpass",
      "",
    ].join("\n"),
  );
  const m = trace(root).clauseMismatches;
  assert.equal(m.length, 3, m.join("\n"));
  assert.ok(
    m.some((x) => /test_the_lily_never_scales: CLAUSE F-BLOOM\/R9\.9 names no clause/.test(x)),
  );
  assert.ok(
    m.some((x) => /test_the_lily_never_scales: a check links R1\.1, but the test's CLAUSE/.test(x)),
  );
  assert.ok(m.some((x) => /test_untargeted: tagged CLAUSE F-BLOOM\/R1\.1, but no check/.test(x)));
  // matching tags are silent
  w(
    root,
    `Game/${TEST_FILE}`,
    `# CLAUSE: ${FID}/R1.1\nfunc test_the_lily_never_scales():\n\tpass\n`,
  );
  assert.deepEqual(trace(root).clauseMismatches, []);
});

test("parseGutTests ties each CLAUSE comment to the next test func", () => {
  const p = parseGutTests("# CLAUSE: A/1\n\n# note\nfunc test_a():\n\tpass\nfunc test_b():\n");
  assert.deepEqual(p, [
    { func: "test_a", tags: [{ feature: "A", clause: "1" }] },
    { func: "test_b", tags: [] },
  ]);
});

test("the validator carries trace findings as warnings, never errors", () => {
  const root = proj({ checks: [gut({ required: false })], edit: supersede });
  const r = validateAll(root).results[FID];
  assert.deepEqual(r.errors, []);
  assert.ok(
    r.warnings.some((x) => /linked to superseded clause R1\.1/.test(x)),
    r.warnings.join(),
  );
  assert.equal(r.warnings.filter((x) => /R2\.1: active, but no check/.test(x)).length, 1);
});

test("CLI: advisory header, gap list, exit 0 with gaps; absent contract exits 3", () => {
  const root = proj({ checks: [gut({ clauses: [] })] });
  const out = execFileSync(process.execPath, [SCRIPT, FID, "--root", root], {
    windowsHide: true,
    encoding: "utf8",
  });
  assert.ok(out.includes(TRACE_HEADER));
  assert.match(out, /F-BLOOM: 1 gap\(s\)\n {2}- clause R1\.1: active, but no check covers it/);
  assert.throws(
    () =>
      execFileSync(process.execPath, [SCRIPT, "F-NONE", "--root", root], {
        windowsHide: true,
        stdio: "pipe",
      }),
    (e) => e.status === 3,
  );
});

test("build record carries the trace as information; gaps do not fail the build", async () => {
  const root = proj();
  w(root, "Game/scripts/test_streak_logic.gd", "extends GutTest\n\nfunc test_resets():\n\tpass\n");
  writeFileSync(path.join(root, ".gitignore"), ".playdreams/var/\n");
  const git = (...a) =>
    execFileSync(
      "git",
      ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "core.hooksPath=", ...a],
      { windowsHide: true, cwd: root },
    );
  git("init", "-q");
  git("add", "-A");
  git("commit", "-qm", "base");
  const deps = {
    runSmokeFn: async () => ({ ok: true, status: "ran", collected: 1 }),
    userDirFn: () => null,
    engine: "godot",
    dispatchRows: [],
  };
  const p = await preExport({
    root,
    projectDir: path.join(root, "Game"),
    deps,
    distribution: true,
  });
  assert.equal(p.state.body.ok, true, p.lines.join("\n"));
  const aab = path.join(makeTempDir("pd-trace-out-"), "release.aab");
  writeFileSync(aab, "aab");
  const { record } = postExport(p.state, { artifactPath: aab });
  assert.equal(record.label, "distribution");
  assert.deepEqual(record.trace[FID].unlinkedTests, ["scripts/test_streak_logic.gd::test_resets"]);
});
