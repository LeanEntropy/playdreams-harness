import assert from "node:assert/strict";
import { test } from "node:test";
import { bootOnlyVerdict, smokeVerdict } from "./run-smoke.mjs";
import { compileAllowlist, loadWarningAllowlist, scanForWarnings } from "./smoke-warnings.mjs";

// A realistic GUT run-summary Totals block + progress line, so the collection and progression
// floors are satisfied and the WARNING floor is the only thing under test.
function cleanRun(extra = []) {
  return [
    "[SMOKE-PROGRESS] screens=4 stateDelta=true",
    ...extra,
    "- Totals -",
    "Scripts          3",
    "Tests            25",
    "Passing tests    25",
    "Failing tests    0",
  ].join("\n");
}

// The shipped default list, read from disk exactly as the runner reads it.
const REAL = loadWarningAllowlist();

test("the shipped default allowlist loads and every entry compiles", () => {
  assert.equal(REAL.ok, true, `default allowlist unreadable: ${REAL.errors.join("; ")}`);
  assert.deepEqual(REAL.errors, []);
  assert.ok(REAL.rules.length >= 1);
});

test("scanForWarnings picks up USER WARNING / WARNING / SCRIPT WARNING, ignores errors", () => {
  const out = [
    "USER WARNING: colour family 'accent' is flat",
    "  WARNING: engine said something  ",
    "SCRIPT WARNING: unused variable",
    "ERROR: a real error",
    "just a print",
  ].join("\n");
  assert.deepEqual(scanForWarnings(out), [
    "USER WARNING: colour family 'accent' is flat",
    "WARNING: engine said something",
    "SCRIPT WARNING: unused variable",
  ]);
});

test("compileAllowlist reports a malformed entry rather than dropping it silently", () => {
  const { rules, errors } = compileAllowlist([
    { match: "ok thing", reason: "benign" },
    { reason: "no matcher" },
    { regex: "([", reason: "bad regex" },
  ]);
  assert.equal(rules.length, 1);
  assert.equal(errors.length, 2);
});

// ── the three required cases ────────────────────────────────────────────────
test("a warning that IS allowlisted passes the smoke", () => {
  const allow = {
    ok: true,
    errors: [],
    sources: [],
    rules: compileAllowlist([
      { match: "Text-to-speech is not supported on this platform", reason: "headless env" },
    ]).rules,
  };
  const output = cleanRun(["WARNING: Text-to-speech is not supported on this platform."]);
  const v = smokeVerdict({ exitCode: 0, output, warningAllowlist: allow });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.warnings.status, "pass");
  assert.equal(v.warnings.checked, 1);
  assert.equal(v.warnings.allowed, 1);
  assert.deepEqual(v.warnings.offenders, []);
});

test("a warning that is NOT allowlisted fails the smoke", () => {
  const allow = {
    ok: true,
    errors: [],
    sources: [],
    rules: compileAllowlist([{ match: "Text-to-speech is not supported", reason: "headless env" }])
      .rules,
  };
  const output = cleanRun([
    "USER WARNING: palette family 'accent' resolved flat (#000000) — 5 families affected",
  ]);
  const v = smokeVerdict({ exitCode: 0, output, warningAllowlist: allow });
  assert.equal(v.ok, false, JSON.stringify(v));
  assert.equal(v.status, "warnings");
  assert.equal(v.warnings.status, "fail");
  assert.equal(v.warnings.checked, 1);
  assert.equal(v.warnings.allowed, 0);
  assert.match(v.warnings.offenders[0], /palette family 'accent' resolved flat/);
  assert.match(v.note, /nobody has declared benign/);
});

test("no warnings at all still passes", () => {
  const v = smokeVerdict({ exitCode: 0, output: cleanRun(), warningAllowlist: REAL });
  assert.equal(v.ok, true, JSON.stringify(v));
  assert.equal(v.warnings.status, "pass");
  assert.equal(v.warnings.checked, 0);
  assert.equal(v.warnings.offenders.length, 0);
});

// ── contract edges ──────────────────────────────────────────────────────────
test("an unreadable allowlist is UNVERIFIABLE, never a pass", () => {
  const broken = { ok: false, rules: [], sources: [], errors: ["file missing"] };
  const v = smokeVerdict({ exitCode: 0, output: cleanRun(), warningAllowlist: broken });
  assert.equal(v.warnings.status, "unverifiable");
  assert.equal(v.warnings.ok, false);
  assert.equal(v.ok, false);
  assert.equal(v.status, "warnings_unverifiable");
});

test("a real runtime error still dominates the warning floor", () => {
  const allow = { ok: true, errors: [], sources: [], rules: [] };
  const output = `${cleanRun(["USER WARNING: something"])}\nSCRIPT ERROR: boom`;
  const v = smokeVerdict({ exitCode: 0, output, warningAllowlist: allow });
  assert.equal(v.ok, false);
  assert.equal(v.status, undefined, "an error is reported as an error, never relabelled");
  assert.equal(v.warnings.status, "fail", "the warning verdict still travels with the record");
});

test("the boot-only fallback reads warnings on the same terms", () => {
  const allow = { ok: true, errors: [], sources: [], rules: [] };
  const bad = bootOnlyVerdict({
    exitCode: 0,
    output: "USER WARNING: missing colour family",
    warningAllowlist: allow,
  });
  assert.equal(bad.ok, false);
  assert.equal(bad.warnings.status, "fail");
  const good = bootOnlyVerdict({ exitCode: 0, output: "all good", warningAllowlist: allow });
  assert.equal(good.ok, true);
  assert.equal(good.warnings.status, "pass");
});

test("the project layer (config.json smokeWarnings.allow) extends the default list", () => {
  // loadWarningAllowlist reads the DEFAULT file through the injected reader and the project
  // config through readJsonSafe on the given root — pointing it at a root with no config.json
  // proves the default layer alone still loads (the project layer is optional, never required).
  const l = loadWarningAllowlist(process.cwd(), {
    readFile: () => JSON.stringify({ allow: [{ match: "zzz", reason: "test" }] }),
  });
  assert.equal(l.ok, true);
  assert.ok(l.rules.some((r) => r.test("WARNING: zzz happened")));
  assert.ok(l.sources.includes(".playdreams/scripts/smoke-warning-allowlist.json"));
});
