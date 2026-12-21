// Output modes and run validity for the Codex review wrapper (codex integration plan §2.8, Phase 4
// acceptance). Pure fixtures: no codex binary, no model call.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkInputs, outputModeFor, rerunArgs, scopeWarnings } from "../codex-review-inputs.mjs";
import { buildArgv, sandboxPlan } from "../codex-review-launch.mjs";
import { buildPrompt } from "../codex-review-prompt.mjs";
import { assessRun } from "../codex-review-verify.mjs";
import {
  DEFAULT_OUTPUT_MODE,
  LIMITS,
  legacyRerunCommand,
  loadOutputSchema,
  OUTPUT_MODES,
  renderReport,
  resultLines,
  samePath,
  schemaFallback,
  validateSchema,
} from "./codex-review-output.mjs";

const SNAP = "C:/runs/r1/snapshot";
const EXPECTED = {
  token: "probe-token-for-tests",
  model: "m",
  sandbox: null,
  forbidSandbox: "read-only",
  witnessPath: `${SNAP}/docs/plan.md`,
  witnessBytes: 42,
  manifestHash: "a".repeat(64),
};
const MANIFEST = {
  files: { "docs/plan.md": { sha256: "x", bytes: 42, role: "target" } },
  patch: { path: "_codex-review/patch.diff" },
};
const EVENTS = '{"type":"turn.completed","usage":{"input_tokens":1}}';
const finding = (over = {}) => ({
  severity: "P2",
  confidence: "high",
  file: "docs/plan.md",
  line: 3,
  section: null,
  title: "t",
  requirement: "r",
  scenario: "s",
  fix: "f",
  ...over,
});
const out = (over = {}) => ({
  proof: {
    token: EXPECTED.token,
    witnessPath: EXPECTED.witnessPath,
    witnessBytes: 42,
    manifestHash: EXPECTED.manifestHash,
    ...over.proof,
  },
  verdict: "conditional-pass",
  summary: "ok",
  findings: [finding()],
  unconfirmed: [],
  ...over,
  ...(over.proof ? { proof: { ...out().proof, ...over.proof } } : {}),
});
const schemaRun = (report, over = {}) =>
  assessRun({
    report: typeof report === "string" ? report : JSON.stringify(report),
    stderr: "",
    events: EVENTS,
    before: "",
    after: "",
    expected: EXPECTED,
    outputMode: "schema",
    manifest: MANIFEST,
    snapshotRoot: SNAP,
    ...over,
  });
const invalid = (a, re) => {
  assert.equal(a.validity.status, "invalid", a.errors.join("\n"));
  assert.equal(a.v.status, "fail");
  assert.match(a.validity.reasons.join("\n"), re);
};

test("a well-formed, proven schema-mode run is valid and carries the reviewer's verdict", () => {
  const a = schemaRun(out());
  assert.deepEqual(a.errors, []);
  assert.equal(a.validity.status, "valid");
  assert.equal(a.reviewVerdict, "conditional-pass");
  assert.equal(a.structured.findings.length, 1);
});

test("a valid run with a fail verdict reports valid + fail: a working reviewer finding defects", () => {
  const a = schemaRun(out({ verdict: "fail", findings: [finding({ severity: "P0" })] }));
  assert.equal(a.validity.status, "valid");
  assert.equal(a.v.status, "pass");
  assert.equal(a.reviewVerdict, "fail");
});

test("malformed JSON, and legacy prose, make a schema-mode run invalid (no prose fallback)", () => {
  invalid(schemaRun('{"proof": {'), /not valid JSON/);
  invalid(
    schemaRun(
      `LOCAL-READ-PROOF: ${EXPECTED.token}\nTARGET-WITNESS: ${EXPECTED.witnessPath} bytes=42\n\nVERDICT: pass\n`,
    ),
    /no prose fallback/,
  );
  invalid(schemaRun(`\`\`\`json\n${JSON.stringify(out())}\n\`\`\``), /not valid JSON/);
});

test("a bad enum makes the run invalid", () => {
  invalid(schemaRun(out({ verdict: "ok" })), /\$\.verdict: "ok" is not one of/);
  invalid(schemaRun(out({ findings: [finding({ severity: "HIGH" })] })), /severity: "HIGH"/);
  invalid(schemaRun(out({ findings: [finding({ confidence: "sure" })] })), /confidence/);
});

test("a non-integer or non-positive line makes the run invalid; null is allowed", () => {
  invalid(schemaRun(out({ findings: [finding({ line: 2.5 })] })), /line: expected integer\|null/);
  invalid(schemaRun(out({ findings: [finding({ line: "12" })] })), /line: expected/);
  invalid(schemaRun(out({ findings: [finding({ line: 0 })] })), /below the minimum 1/);
  assert.equal(schemaRun(out({ findings: [finding({ line: null })] })).validity.status, "valid");
});

test("a missing or unexpected property makes the run invalid", () => {
  const o = out();
  delete o.unconfirmed;
  invalid(schemaRun(o), /missing required property "unconfirmed"/);
  invalid(schemaRun({ ...out(), notes: "x" }), /unexpected property "notes"/);
});

test("a wrong witness path, token, byte count or manifest hash each make the run invalid", () => {
  invalid(schemaRun(out({ proof: { witnessPath: `${SNAP}/other.md` } })), /witnessPath mismatch/);
  invalid(schemaRun(out({ proof: { token: "some-other-probe" } })), /proof\.token mismatch/);
  invalid(schemaRun(out({ proof: { witnessBytes: 41 } })), /witnessBytes mismatch/);
  invalid(schemaRun(out({ proof: { manifestHash: "b".repeat(64) } })), /manifestHash mismatch/);
  invalid(schemaRun(out({ proof: { manifestHash: null } })), /manifestHash mismatch/);
  const a = schemaRun(out({ proof: { witnessPath: EXPECTED.witnessPath.replace(/\//g, "\\") } }));
  assert.equal(
    a.validity.status,
    process.platform === "win32" ? "valid" : "invalid",
    "separators are normalised on Windows",
  );
});

test("an honest CANNOT-READ-LOCALLY is invalid and flagged as a refusal", () => {
  const a = schemaRun(out({ proof: { token: "CANNOT-READ-LOCALLY" }, findings: [] }));
  invalid(a, /CANNOT-READ-LOCALLY/);
  assert.equal(a.proof.refused, true);
});

test("each contradiction makes the run invalid", () => {
  invalid(schemaRun(out({ verdict: "pass", findings: [finding({ severity: "P0" })] })), /P0\/P1/);
  invalid(schemaRun(out({ verdict: "pass", findings: [finding({ severity: "P1" })] })), /P0\/P1/);
  invalid(schemaRun(out({ verdict: "fail", findings: [] })), /"fail" with no findings/);
  const ok = schemaRun(out({ verdict: "pass", findings: [finding({ severity: "P3" })] }));
  assert.equal(ok.validity.status, "valid");
  const cond = schemaRun(out({ findings: [finding({ severity: "P1" })] }));
  assert.equal(cond.validity.status, "valid", "conditional-pass with a P1 is not a contradiction");
});

test("each cited file must be in the snapshot manifest", () => {
  invalid(schemaRun(out({ findings: [finding({ file: "src/elsewhere.mjs" })] })), /not in the/);
  invalid(schemaRun(out({ findings: [finding({ file: "C:/other/docs/plan.md" })] })), /not in/);
  for (const file of [`${SNAP}/docs/plan.md`, "./docs/plan.md", "_codex-review/patch.diff", null])
    assert.equal(schemaRun(out({ findings: [finding({ file })] })).validity.status, "valid", file);
  const live = schemaRun(out({ findings: [finding({ file: "src/any.mjs" })] }), { manifest: null });
  assert.equal(live.validity.status, "valid", "a live review has no manifest to bind files to");
});

test("string and array limits make the run invalid", () => {
  const long = "x".repeat(LIMITS.strings.title + 1);
  invalid(schemaRun(out({ findings: [finding({ title: long })] })), /title: 301 chars exceeds/);
  invalid(schemaRun(out({ unconfirmed: ["a", "b", "c", "d", "e", "f"] })), /unconfirmed: 6/);
});

test("run validity is incomplete, never valid, while running or when no turn completed", () => {
  assert.equal(schemaRun(out(), { finished: false }).validity.status, "incomplete");
  const a = schemaRun(out(), { events: '{"type":"thread.started"}' });
  assert.equal(a.validity.status, "incomplete");
});

test("legacy mode still works, and now compares the returned witness path", () => {
  const legacy = (w) =>
    assessRun({
      report: `LOCAL-READ-PROOF: ${EXPECTED.token}\nTARGET-WITNESS: ${w} bytes=42\n\n${"x".repeat(300)}\n\nVERDICT: fail\n`,
      stderr: "",
      events: EVENTS,
      before: "",
      after: "",
      expected: EXPECTED,
    });
  const good = legacy(EXPECTED.witnessPath);
  assert.equal(good.validity.status, "valid");
  assert.equal(good.reviewVerdict, "fail");
  assert.equal(good.outputMode, "legacy");
  invalid(legacy(`${SNAP}/docs/other.md`), /TARGET-WITNESS path mismatch/);
});

test("samePath ignores separators and trailing slashes, and case only on Windows", () => {
  assert.ok(samePath("C:\\a\\B.md", "c:/a/b.md", "win32"));
  assert.ok(!samePath("/a/B.md", "/a/b.md", "linux"));
  assert.ok(samePath("/a/b/", "/a/b", "linux"));
  assert.ok(!samePath(null, "/a", "linux"));
});

test("the schema stays in the strict structured-output subset (every property required, closed)", () => {
  const walk = (s, at) => {
    if (s.type === "object" || (Array.isArray(s.type) && s.type.includes("object"))) {
      assert.equal(s.additionalProperties, false, `${at} must be closed`);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), `${at} required`);
      for (const [k, v] of Object.entries(s.properties)) walk(v, `${at}.${k}`);
    }
    if (s.items) walk(s.items, `${at}[]`);
    for (const k of ["maxLength", "minLength", "maxItems", "pattern", "format"])
      assert.ok(!(k in s), `${at} uses ${k}, which strict mode may reject (limits live in LIMITS)`);
  };
  walk(loadOutputSchema(), "$");
  assert.deepEqual(validateSchema(out(), loadOutputSchema()), []);
});

test("the default output mode is schema (Probe A passed), and --output-mode legacy overrides it", () => {
  assert.equal(DEFAULT_OUTPUT_MODE, "schema");
  assert.ok(OUTPUT_MODES.includes(DEFAULT_OUTPUT_MODE));
  assert.equal(outputModeFor({}), "schema");
  assert.equal(outputModeFor({ "output-mode": "legacy" }), "legacy");
  const o = { mode: "plan", targets: ["package.json"], "output-mode": "prose" };
  assert.throws(() => checkInputs(o, process.cwd()), /--output-mode must be one of/);
});

const P = {
  mode: "plan",
  repoRoot: "C:/repo",
  probePath: `${SNAP}/_codex-review/probe.txt`,
  witness: { path: EXPECTED.witnessPath, bytes: 42 },
  targets: [EXPECTED.witnessPath],
  snapshot: { root: SNAP, manifestPath: "m", manifestHash: EXPECTED.manifestHash, refs: {} },
};
const prefix = (p) => p.split("── THIS RUN")[0];

test("schema instructions sit in the stable prefix; one canonical prefix per output mode", () => {
  const a = buildPrompt({ ...P, outputMode: "schema" });
  const b = buildPrompt({ ...P, outputMode: "schema", witness: { path: "C:/x", bytes: 1 } });
  assert.equal(prefix(a), prefix(b));
  assert.match(prefix(a), /OUTPUT FORMAT: ONE JSON OBJECT/);
  assert.ok(prefix(a).includes(`title ${LIMITS.strings.title}`));
  assert.ok(!prefix(a).includes(EXPECTED.manifestHash), "no run value above the divider");
  const legacy = buildPrompt(P);
  assert.match(prefix(legacy), /OUTPUT FORMAT: PROSE REPORT/);
  assert.notEqual(prefix(legacy), prefix(a));
  assert.throws(() => buildPrompt({ ...P, outputMode: "xml" }), /unknown output mode/);
});

test("a plan review is told exactly what the snapshot holds, never to check the repository", () => {
  const p = buildPrompt(P);
  assert.doesNotMatch(p, /check the repository/);
  assert.match(p, /This snapshot contains ONLY: 1 file\(s\) under review; the manifest/);
  const c = buildPrompt({ ...P, contexts: [`${SNAP}/src/a.mjs`] });
  assert.match(c, /1 file\(s\) under review; 1 context file\(s\)/);
});

test("a plan review with no --context and no --live warns; code, --context and --live do not", () => {
  assert.match(scopeWarnings({ mode: "plan", contexts: [] }).join(""), /no --context/);
  assert.deepEqual(scopeWarnings({ mode: "plan", contexts: ["src/a.mjs"] }), []);
  assert.deepEqual(scopeWarnings({ mode: "plan", live: true }), []);
  assert.deepEqual(scopeWarnings({ mode: "code" }), []);
});

test("buildArgv passes --output-schema only for a schema-mode run", () => {
  const base = {
    model: "m",
    plan: sandboxPlan("win32", { allowBypass: true }),
    repoRoot: SNAP,
    lastPath: "C:/r/last.md",
  };
  assert.ok(!buildArgv(base).includes("--output-schema"));
  const a = buildArgv({ ...base, outputSchema: "C:/h/schema.json" });
  assert.equal(a[a.indexOf("--output-schema") + 1], "C:/h/schema.json");
  assert.equal(a[a.length - 1], "-");
});

test("an output-FORMAT failure flags the legacy fallback; proof and contradiction failures do not", () => {
  assert.equal(schemaRun('{"proof": {').outputFormatInvalid, true);
  assert.equal(schemaRun("VERDICT: pass\n").outputFormatInvalid, true);
  assert.equal(schemaRun(out({ verdict: "ok" })).outputFormatInvalid, true);
  assert.equal(schemaRun(out()).outputFormatInvalid, false);
  assert.equal(schemaRun(out({ proof: { token: "x" } })).outputFormatInvalid, false);
  assert.equal(schemaRun(out({ verdict: "fail", findings: [] })).outputFormatInvalid, false);
  assert.equal(
    schemaRun(out({ proof: { token: "CANNOT-READ-LOCALLY" } })).outputFormatInvalid,
    false,
  );
  assert.equal(schemaRun("", { outputMode: "legacy" }).outputFormatInvalid, false);
});

test("the fallback prints the exact legacy rerun of the same review, and never reruns itself", () => {
  const o = {
    mode: "plan",
    targets: ["docs/a plan.md"],
    contexts: ["src/x.mjs"],
    focus: "it's risky",
    authoredBy: "opus",
    "allow-bypass": true,
    "output-mode": "schema",
    "out-dir": "C:/runs/r1",
    wait: true,
    json: true,
  };
  const args = rerunArgs(o);
  assert.deepEqual(args, [
    "plan",
    "--target",
    "docs/a plan.md",
    "--context",
    "src/x.mjs",
    "--focus",
    "it's risky",
    "--authoredBy",
    "opus",
    "--allow-bypass",
  ]);
  const f = schemaFallback({ rerunArgs: args });
  assert.match(f.reason, /schema output invalid.*Not rerun automatically.*legacy mode/);
  assert.equal(
    f.command,
    "node .playdreams/scripts/codex-review.mjs plan --target 'docs/a plan.md' --context src/x.mjs --focus 'it'\\''s risky' --authoredBy opus --allow-bypass --output-mode legacy --wait",
  );
  assert.equal(
    legacyRerunCommand(["code", "--base", "main"]).endsWith(
      "code --base main --output-mode legacy --wait",
    ),
    true,
  );
  assert.match(schemaFallback({}).command, /<the same arguments> --output-mode legacy --wait/);
});

test("a valid schema run prints compact, severity-ordered findings; an invalid one prints none", () => {
  const report = out({
    verdict: "fail",
    findings: [
      finding({ severity: "P2", title: "minor" }),
      finding({ severity: "P0", title: "big", line: null }),
    ],
  });
  const lines = renderReport(report);
  assert.equal(lines[0], "  summary: ok");
  assert.equal(lines[1], "  - P0/high docs/plan.md: big");
  assert.deepEqual(lines.slice(2, 5), [
    "      violates: r",
    "      failure:  s",
    "      fix:      f",
  ]);
  assert.equal(lines[5], "  - P2/high docs/plan.md:3: minor");
  const r = { meta: { outputMode: "schema" }, structured: report, reviewVerdict: "fail" };
  const valid = resultLines({ ...r, validity: { status: "valid" } }, "[X]");
  assert.equal(valid[0], "  run:     valid (schema output), 2 finding(s)");
  assert.ok(valid.includes("      fix:      f"));
  const bad = resultLines(
    { ...r, validity: { status: "invalid" }, fallback: { reason: "R", command: "CMD" } },
    "[X]",
  );
  assert.deepEqual(bad.slice(2), ["  [X] R", "    CMD"]);
});
