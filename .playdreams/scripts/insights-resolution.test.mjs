import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprintInsight } from "./insights-lifecycle.mjs";
import {
  archiveWithIds,
  parseIdVerdicts,
  renderResolutionTally,
  resolutionsFrom,
  validateResolutions,
} from "./insights-resolution.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);
const TEST_PATH = ".playdreams/scripts/x.test.mjs";
const HOOK_PATH = ".playdreams/hooks/x-gate.mjs";
const DOC_PATH = ".playdreams/agent-extensions/_x.md";
const onDisk = new Set([TEST_PATH, HOOK_PATH, DOC_PATH]);
const exists = (p) => onDisk.has(p);

test("parseIdVerdicts: bare, annotated, comment, and a legacy free-text tail", () => {
  const e = parseIdVerdicts(
    `# harvest\n${A}\n${B} adopt form=test check=${TEST_PATH} the reason here\n${C} U001 shipped\n`,
  );
  assert.equal(e.length, 3);
  assert.deepEqual(e[0], { lineNo: 2, fingerprint: A, verdict: null, note: "" });
  assert.equal(e[1].verdict, "adopt");
  assert.equal(e[1].form, "test");
  assert.equal(e[1].check, TEST_PATH);
  assert.equal(e[1].note, "the reason here");
  assert.match(e[2].error, /unknown verdict "U001"/);
});

test("validateResolutions: a bare-only file is fine; a mixed file refuses the bare lines", () => {
  assert.deepEqual(validateResolutions(parseIdVerdicts(`${A}\n${B}\n`), { exists }), []);
  const p = validateResolutions(parseIdVerdicts(`${A}\n${B} refuse\n`), { exists });
  assert.equal(p.length, 1);
  assert.match(p[0], /^ids line 1: bare fingerprint in an annotated file/);
});

test("validateResolutions: adopted prose must name the code that fails without it", () => {
  const p = validateResolutions(parseIdVerdicts(`${A} adopt form=prose\n`), { exists });
  assert.equal(p.length, 1);
  assert.match(p[0], /form=prose needs check=<path>/);
  // undecidable is the explicit class — no check required
  assert.deepEqual(
    validateResolutions(parseIdVerdicts(`${A} undecidable form=prose\n`), { exists }),
    [],
  );
  // and prose pointing at code passes
  assert.deepEqual(
    validateResolutions(parseIdVerdicts(`${A} shipped form=prose check=${TEST_PATH}\n`), {
      exists,
    }),
    [],
  );
});

test("validateResolutions: check= must exist and live where its form says", () => {
  const missing = validateResolutions(
    parseIdVerdicts(`${A} adopt form=test check=nope.test.mjs\n`),
    {
      exists,
    },
  );
  assert.match(missing[0], /does not exist/);
  const wrongPlace = validateResolutions(
    parseIdVerdicts(`${A} adopt form=hook check=${TEST_PATH}\n`),
    { exists },
  );
  assert.match(wrongPlace[0], /not where a hook lives/);
  const notCode = validateResolutions(parseIdVerdicts(`${A} shipped check=${DOC_PATH}\n`), {
    exists,
  });
  assert.match(notCode[0], /is not code/);
  assert.deepEqual(
    validateResolutions(parseIdVerdicts(`${A} adopt form=hook check=${HOOK_PATH}\n`), { exists }),
    [],
  );
});

test("validateResolutions: unknown form, surface and verdict are named with the accepted list", () => {
  const p = validateResolutions(
    parseIdVerdicts(`${A} adopt form=poem\n${B} refuse surface=moon\n${C} maybe\n`),
    { exists },
  );
  assert.equal(p.length, 3);
  assert.match(p[0], /unknown form "poem" \(one of: hook, test/);
  assert.match(p[1], /unknown surface "moon" \(one of: harness, runtime\)/);
  assert.match(p[2], /unknown verdict "maybe"/);
});

test("resolutionsFrom carries only the annotated lines, with at + harvest stamped", () => {
  const m = resolutionsFrom(parseIdVerdicts(`${A}\n${B} defer surface=runtime reproduce first\n`), {
    at: "T",
    harvest: "h.ids",
  });
  assert.equal(m.has(A), false);
  assert.deepEqual(m.get(B), {
    verdict: "defer",
    surface: "runtime",
    note: "reproduce first",
    at: "T",
    harvest: "h.ids",
  });
});

const rec = (category, observation) =>
  JSON.stringify({
    ts: "2026-09-04T00:00:00.000Z",
    project: "p",
    category,
    observation,
    suggestion: "",
    severity: "minor",
    fingerprint: fingerprintInsight(category, observation),
  });

test("archiveWithIds stamps the verdict onto the moved row; the fingerprint is unchanged", () => {
  const done = rec("gotcha", "shipped thing");
  const open = rec("friction", "still open");
  const fp = JSON.parse(done).fingerprint;
  const { problems, result } = archiveWithIds(
    `${fp} shipped form=test check=${TEST_PATH} landed in dc6508c\n`,
    `${done}\n${open}\n`,
    "",
    { exists, now: () => "T", harvest: "2026-09-04.ids" },
  );
  assert.deepEqual(problems, []);
  assert.equal(result.movedCount, 1);
  assert.equal(result.activeText, `${open}\n`);
  const archived = JSON.parse(result.archiveText.trim());
  assert.equal(archived.fingerprint, fp);
  assert.equal(archived.observation, "shipped thing");
  assert.deepEqual(archived.resolution, {
    verdict: "shipped",
    form: "test",
    check: TEST_PATH,
    note: "landed in dc6508c",
    at: "T",
    harvest: "2026-09-04.ids",
  });
});

test("archiveWithIds refuses an unfit file and archives nothing", () => {
  const done = rec("gotcha", "x");
  const fp = JSON.parse(done).fingerprint;
  const r = archiveWithIds(`${fp} adopt form=prose\n`, `${done}\n`, "", { exists });
  assert.equal(r.result, undefined);
  assert.equal(r.problems.length, 1);
  assert.deepEqual(archiveWithIds("# nothing\n", `${done}\n`, "", { exists }).problems, [
    "no fingerprints parsed from the ids file",
  ]);
});

test("archiveWithIds on a bare-only file archives exactly as before (no resolution block)", () => {
  const done = rec("gotcha", "y");
  const fp = JSON.parse(done).fingerprint;
  const { result } = archiveWithIds(`${fp}\n`, `${done}\n`, "", { exists });
  assert.equal(result.archiveText, `${done}\n`);
});

test("renderResolutionTally counts verdict x form and what carries no resolution", () => {
  const rows = [
    { fingerprint: A, resolution: { verdict: "adopt", form: "test" } },
    { fingerprint: B, resolution: { verdict: "adopt", form: "test" } },
    { fingerprint: C, resolution: { verdict: "undecidable" } },
    { fingerprint: "d".repeat(40) },
  ];
  const lines = renderResolutionTally(rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
  assert.equal(lines[0], "## resolutions (archived: 4; resolved: 3; unresolved: 1)");
  assert.equal(lines[1], "  adopt/test 2 · undecidable 1");
  assert.match(renderResolutionTally("")[1], /none recorded/);
});
