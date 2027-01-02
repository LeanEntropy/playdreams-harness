import assert from "node:assert/strict";
import { test } from "node:test";
import {
  appendInsight,
  fingerprintInsight,
  makeInsight,
  reportInsights,
} from "./harness-insights.mjs";
import {
  DEFAULT_SCOPE,
  FAILURE_CATEGORIES,
  FIX_MIN_CHARS,
  fieldTags,
  parseBoolField,
  parseInsightFlags,
  SCOPES,
  validateInsightFields,
} from "./insights-schema.mjs";

test("scope defaults to any-project and rejects a value outside the enum", () => {
  assert.equal(
    validateInsightFields({ category: "friction", observation: "x" }).scope,
    "any-project",
  );
  assert.equal(DEFAULT_SCOPE, "any-project");
  assert.deepEqual(SCOPES, ["this-project", "any-project"]);
  assert.equal(
    validateInsightFields({ category: "friction", observation: "x", scope: "this-project" }).scope,
    "this-project",
  );
  assert.throws(
    () => validateInsightFields({ category: "friction", observation: "x", scope: "global" }),
    /scope must be one of/,
  );
});

test("resolved/reproduced accept booleans and yes|no, reject anything else, omit when absent", () => {
  const f = validateInsightFields({
    category: "friction",
    observation: "x",
    resolved: "yes",
    reproduced: false,
  });
  assert.equal(f.resolved, true);
  assert.equal(f.reproduced, false);
  const bare = validateInsightFields({ category: "friction", observation: "x" });
  assert.equal("resolved" in bare, false);
  assert.equal("reproduced" in bare, false);
  assert.equal(parseBoolField("resolved", true), true);
  assert.throws(
    () => validateInsightFields({ category: "gotcha", observation: "x", resolved: "maybe" }),
    /resolved must be yes\|no/,
  );
});

test("fix is required exactly for a RESOLVED failure category", () => {
  // `runtime` is a failure category by construction: its only harness-side value is the workaround.
  assert.ok(FAILURE_CATEGORIES.includes("runtime"), "runtime must stay in FAILURE_CATEGORIES");
  for (const category of FAILURE_CATEGORIES)
    assert.throws(
      () => validateInsightFields({ category, observation: "it broke", resolved: true }),
      /fix is required/,
      `${category} + resolved must require a fix`,
    );
  // unresolved (or absent) -> optional, in the same categories
  assert.equal(
    "fix" in validateInsightFields({ category: "installer", observation: "b", resolved: false }),
    false,
  );
  assert.equal("fix" in validateInsightFields({ category: "installer", observation: "b" }), false);
  // a non-failure category never requires one, even when resolved
  assert.equal(
    validateInsightFields({ category: "friction", observation: "b", resolved: true }).scope,
    "any-project",
  );
});

test("fix must name a working step: length, placeholder and echo-the-observation are rejected", () => {
  const base = { category: "gotcha", observation: "the engine gate never fired", resolved: true };
  // too short to name a step
  assert.throws(
    () => validateInsightFields({ ...base, fix: "restarted" }),
    /at least 12 characters/,
  );
  // a placeholder, regardless of length — filler words are stripped before the match
  assert.throws(
    () => validateInsightFields({ ...base, fix: "it was already fixed" }),
    /placeholder/,
  );
  assert.throws(() => validateInsightFields({ ...base, fix: "  N/A.  " }), /placeholder/);
  assert.throws(() => validateInsightFields({ ...base, fix: "see above" }), /placeholder/);
  assert.throws(
    () => validateInsightFields({ ...base, fix: "The engine gate never fired!" }),
    /repeat the observation/,
  );
  assert.equal(FIX_MIN_CHARS, 12);
  const ok = validateInsightFields({
    ...base,
    fix: "stamp engineGate=resolved via scope-state.mjs",
  });
  assert.equal(ok.fix, "stamp engineGate=resolved via scope-state.mjs");
});

test("parseInsightFlags splits positionals from the field flags and fails loudly", () => {
  const r = parseInsightFlags([
    "an observation",
    "a suggestion",
    "minor",
    "--resolved",
    "yes",
    "--fix",
    "run android-doctor.mjs --fix first",
    "--scope",
    "this-project",
  ]);
  assert.deepEqual(r.positional, ["an observation", "a suggestion", "minor"]);
  assert.deepEqual(r.fields, {
    resolved: "yes",
    fix: "run android-doctor.mjs --fix first",
    scope: "this-project",
  });
  assert.deepEqual(parseInsightFlags(["obs"]), { positional: ["obs"], fields: {} });
  assert.throws(() => parseInsightFlags(["obs", "--fix"]), /--fix requires a value/);
  assert.throws(() => parseInsightFlags(["obs", "--fix", "--scope"]), /--fix requires a value/);
  assert.throws(() => parseInsightFlags(["obs", "--nope", "x"]), /unknown flag --nope/);
});

test("makeInsight carries the fields; the positional form is unchanged apart from scope", () => {
  const rec = makeInsight({
    category: "installer",
    observation: "seed clobbered settings.local.json",
    resolved: true,
    reproduced: true,
    fix: "merge the seed instead of overwriting it",
    scope: "any-project",
    now: () => "T",
  });
  assert.equal(rec.resolved, true);
  assert.equal(rec.reproduced, true);
  assert.equal(rec.fix, "merge the seed instead of overwriting it");
  assert.equal(rec.scope, "any-project");
  const plain = makeInsight({ category: "friction", observation: "y", now: () => "T" });
  assert.deepEqual(Object.keys(plain), [
    "ts",
    "project",
    "harnessVersion",
    "category",
    "observation",
    "suggestion",
    "severity",
    "scope",
  ]);
});

test("the new fields never disturb the fingerprint (category + observation only)", () => {
  const a = makeInsight({ category: "gotcha", observation: "x", now: () => "T" });
  const b = makeInsight({
    category: "gotcha",
    observation: "x",
    resolved: true,
    reproduced: true,
    fix: "a genuinely working step here",
    scope: "this-project",
    now: () => "T",
  });
  assert.notEqual(a.scope, b.scope);
  assert.equal(
    fingerprintInsight(a.category, a.observation),
    fingerprintInsight(b.category, b.observation),
  );
  // and the fingerprint an append stamps is identical with or without the fields
  const files = {};
  const norm = (p) => p.replaceAll("\\", "/");
  const fsLike = {
    mkdirSync: () => {},
    existsSync: (p) => norm(p) in files,
    readFileSync: (p) => files[norm(p)] ?? "",
    appendFileSync: (p, d) => {
      files[norm(p)] = (files[norm(p)] || "") + d;
    },
  };
  const w = appendInsight(
    { category: "gotcha", observation: "x", resolved: false, now: () => "T" },
    { fsLike, root: "." },
  );
  assert.equal(w.fingerprint, fingerprintInsight("gotcha", "x"));
});

test("appendInsight rejects an invalid field value rather than writing a bad line", () => {
  const fsLike = {
    mkdirSync: () => {},
    appendFileSync: () => assert.fail("must not write"),
  };
  assert.throws(
    () => appendInsight({ category: "gotcha", observation: "x", scope: "everywhere" }, { fsLike }),
    /scope must be one of/,
  );
  assert.throws(
    () => appendInsight({ category: "gotcha", observation: "x", resolved: true }, { fsLike }),
    /fix is required/,
  );
});

test("fieldTags renders compactly and says nothing when there is nothing to say", () => {
  assert.equal(fieldTags({}), "");
  assert.equal(fieldTags({ resolved: true, fix: "a working step" }), " [resolved, fix]");
  assert.equal(fieldTags({ resolved: false }), " [unresolved]");
  assert.equal(fieldTags({ reproduced: true }), " [reproduced]");
});

test("reportInsights preserves the new fields for the report renderer", () => {
  const text =
    [
      JSON.stringify({
        category: "installer",
        observation: "a",
        severity: "minor",
        scope: "this-project",
        resolved: true,
        fix: "a working step here",
      }),
      JSON.stringify({ category: "gotcha", observation: "b", severity: "info" }),
    ].join("\n") + "\n";
  const by = reportInsights(text);
  assert.equal(by.installer[0].scope, "this-project");
  assert.equal(fieldTags(by.installer[0]), " [resolved, fix]");
  assert.equal(fieldTags(by.gotcha[0]), "");
});
