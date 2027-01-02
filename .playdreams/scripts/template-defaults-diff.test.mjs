import assert from "node:assert/strict";
import { test } from "node:test";
import {
  diffDefaults,
  referenceConstants,
  renderDiff,
  VERDICTS,
} from "./template-defaults-diff.mjs";

const trace = {
  claims: [
    {
      id: "RULE-002",
      field: "score.matchValue",
      value: { base: 100, increment: 25, formula: "100 + 25*(n-1)" },
      confidence: "high",
    },
    { id: "RULE-005", field: "tray.capacity", unknown: true, reason: "not readable from footage" },
    { id: "GEOM-002", field: "board.pitch", value: { pitchPx: 90 }, confidence: "medium" },
  ],
};

const templateDefaults = {
  base_match_score: 100,
  combo_score_step: 30,
  match_time: 180.0,
};

const fieldMap = {
  "score.matchValue": { path: "combo_score_step", pick: "increment" },
};

test("a disagreement is reported as a disagreement and NOTHING is resolved", () => {
  const result = diffDefaults(templateDefaults, trace, fieldMap);
  const row = result.rows.find((r) => r.claimId === "RULE-002");
  assert.equal(row.verdict, "disagree");
  assert.equal(row.templateValue, 30);
  assert.equal(row.referenceValue, 25);
  // The whole contract: no winner, no suggestion, no applied value anywhere.
  const json = JSON.stringify(result);
  for (const forbidden of ["resolved", "winner", "applied", "suggested", "chosen"]) {
    assert.ok(!json.includes(forbidden), `output must not carry a "${forbidden}" field`);
  }
});

test("a refused claim leaves the template default standing, and says so", () => {
  const result = diffDefaults({ tray_capacity: 4 }, trace, {
    "tray.capacity": { path: "tray_capacity" },
  });
  const row = result.rows.find((r) => r.claimId === "RULE-005");
  assert.equal(row.verdict, "refused");
  assert.equal(row.referenceValue, null);
  assert.match(row.note, /UNBACKED by the reference/);
});

test("a template value no claim addresses is 'unbacked' — a default, not a measurement", () => {
  const result = diffDefaults(templateDefaults, trace, fieldMap);
  const row = result.rows.find((r) => r.templatePath === "match_time");
  assert.equal(row.verdict, "unbacked");
  assert.match(row.note, /template default, not a measurement/);
});

test("an unmapped claim is LISTED, never guessed into a field", () => {
  const result = diffDefaults(templateDefaults, trace, fieldMap);
  const row = result.rows.find((r) => r.claimField === "board.pitch");
  assert.equal(row.verdict, "unmapped");
  assert.equal(row.templatePath, null);
  assert.match(row.note, /judgment/);
});

test("a mapped claim with no such template field is 'template-missing'", () => {
  const result = diffDefaults({}, trace, { "score.matchValue": { path: "nope", pick: "base" } });
  assert.equal(result.rows.find((r) => r.claimId === "RULE-002").verdict, "template-missing");
});

test("agreement within an explicit tolerance is agreement", () => {
  const r = diffDefaults({ base_match_score: 100 }, trace, {
    "score.matchValue": { path: "base_match_score", pick: "base" },
  });
  assert.equal(r.rows.find((x) => x.claimId === "RULE-002").verdict, "agree");
  const near = diffDefaults({ pitch: 92 }, trace, {
    "board.pitch": { path: "pitch", pick: "pitchPx", tolerance: 3 },
  });
  assert.equal(near.rows.find((x) => x.claimId === "GEOM-002").verdict, "agree");
});

test("counts cover every verdict and the rendering states that nothing is decided", () => {
  const result = diffDefaults(templateDefaults, trace, fieldMap);
  assert.deepEqual(Object.keys(result.counts).sort(), [...VERDICTS].sort());
  assert.match(renderDiff(result), /This tool does not make it\./);
});

test("one claim measuring several constants maps to several fields, not one", () => {
  // RULE-002 carries base AND increment. Mapping it to a single field made the
  // other measured constant read as `unbacked` — a measurement mislabelled as a
  // template default, which is exactly the error this tool exists to surface.
  const result = diffDefaults({ base_match_score: 100, combo_score_step: 30 }, trace, {
    "score.matchValue": [
      { path: "base_match_score", pick: "base" },
      { path: "combo_score_step", pick: "increment" },
    ],
  });
  const rows = result.rows.filter((r) => r.claimId === "RULE-002");
  assert.equal(rows.length, 2);
  assert.equal(rows.find((r) => r.templatePath === "base_match_score").verdict, "agree");
  assert.equal(rows.find((r) => r.templatePath === "combo_score_step").verdict, "disagree");
  assert.equal(result.counts.unbacked, 0);
});

test("an empty mapping array is 'unmapped', not silently dropped", () => {
  const r = diffDefaults({}, { claims: [{ id: "X", field: "a.b", value: 1 }] }, { "a.b": [] });
  assert.equal(r.rows[0].verdict, "unmapped");
});

test("referenceConstants keys by claim field and preserves refusals", () => {
  const c = referenceConstants(trace);
  assert.equal(c.get("score.matchValue").id, "RULE-002");
  assert.equal(c.get("tray.capacity").unknown, true);
});
