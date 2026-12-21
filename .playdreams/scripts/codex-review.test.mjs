import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { outcomeFor, parseArgs } from "./codex-review.mjs";
import {
  backendEnabled,
  buildArgv,
  DEFAULT_MODEL,
  PERMISSION_TEXT,
  resolveBin,
  sandboxPlan,
  vendorExeCandidates,
} from "./codex-review-launch.mjs";
import { buildPrompt, PROOF_FORMAT } from "./codex-review-prompt.mjs";
import { resolveModel } from "./codex-review-run.mjs";
import {
  assessRun,
  bannerMismatches,
  parseBanner,
  parseEvents,
  porcelainDelta,
  proofOfLocalRead,
} from "./codex-review-verify.mjs";
import { authMode, authText, backendState } from "./lib/codex-doctor.mjs";
import { familyTierOf, loadModelsPolicy } from "./lib/codex-models.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

// ── fixtures ─────────────────────────────────────────────────────────────────
// A recorded shape of each artefact a real run leaves behind. No Codex call is made by this
// suite: the failure modes under test are all "the CLI exited 0 and produced the wrong thing",
// which is exactly what a fixture reproduces faithfully and a live call would cost minutes to.
const TOKEN = "probe-token-for-tests";
const EXPECTED = {
  token: TOKEN,
  model: "gpt-5.6-terra",
  sandbox: null,
  forbidSandbox: "read-only",
  witnessPath: "C:/repo/plan.md",
  witnessBytes: 4211,
};
const GOOD_REPORT = `LOCAL-READ-PROOF: ${TOKEN}
TARGET-WITNESS: C:/repo/plan.md bytes=4211

### 1. HIGH - the stamp certifies a tree that was never tested
${"x".repeat(300)}

VERDICT: conditional-pass
`;
const BANNER = `--------
workdir: C:\\repo
model: gpt-5.6-terra
provider: openai
approval: never
sandbox: danger-full-access
reasoning effort: high
--------
codex-cli 0.153.4
`;
const EVENTS = [
  '{"type":"thread.started","thread_id":"t1"}',
  '{"type":"turn.started"}',
  '{"type":"turn.completed","usage":{"input_tokens":65317,"cached_input_tokens":48384,"output_tokens":512}}',
].join("\n");
const PORCELAIN =
  " M .playdreams/var/memory/session-notes.md\n?? .playdreams/var/memory/2026-09-03.md\n";
const ok = (over = {}) =>
  assessRun({
    report: GOOD_REPORT,
    stderr: BANNER,
    events: EVENTS,
    before: PORCELAIN,
    after: PORCELAIN,
    expected: EXPECTED,
    ...over,
  });

// ── the proof of a local read ────────────────────────────────────────────────
test("proofOfLocalRead accepts a report that echoes the token and the witness size", () => {
  const p = proofOfLocalRead(GOOD_REPORT, EXPECTED);
  assert.equal(p.ok, true);
  assert.equal(p.token, TOKEN);
  assert.equal(p.bytes, 4211);
});

test("proofOfLocalRead rejects a review with no proof lines at all — the GitHub-remote fallback", () => {
  const p = proofOfLocalRead(
    "## Findings\n\nThe router defines 4 tiers.\n\nVERDICT: pass\n",
    EXPECTED,
  );
  assert.equal(p.ok, false);
  assert.equal(p.errors.length, 2);
  assert.match(p.errors[0], /no LOCAL-READ-PROOF/);
});

test("proofOfLocalRead rejects a fabricated token", () => {
  const p = proofOfLocalRead(GOOD_REPORT.replace(TOKEN, "a-different-token"), EXPECTED);
  assert.equal(p.ok, false);
  assert.match(p.errors[0], /token mismatch/);
});

test("proofOfLocalRead rejects a witness size that does not match the local file", () => {
  const p = proofOfLocalRead(GOOD_REPORT.replace("bytes=4211", "bytes=4096"), EXPECTED);
  assert.equal(p.ok, false);
  assert.match(p.errors[0], /byte size mismatch/);
});

test("proofOfLocalRead reports an honest CANNOT-READ-LOCALLY as its own failure", () => {
  const p = proofOfLocalRead("CANNOT-READ-LOCALLY\n", EXPECTED);
  assert.equal(p.ok, false);
  assert.equal(p.refused, true);
});

// ── parsing ──────────────────────────────────────────────────────────────────
test("parseBanner reads the model, sandbox, effort and version off STDERR", () => {
  const b = parseBanner(BANNER);
  assert.equal(b.model, "gpt-5.6-terra");
  assert.equal(b.sandbox, "danger-full-access");
  assert.equal(b.reasoningEffort, "high");
  assert.equal(b.version, "0.153.4");
});

test("parseBanner returns nulls rather than throwing on an unrecognised banner", () => {
  assert.deepEqual(parseBanner("something else entirely"), {
    version: null,
    workdir: null,
    model: null,
    sandbox: null,
    reasoningEffort: null,
  });
});

test("parseEvents extracts turn.completed usage and tolerates a truncated tail", () => {
  const e = parseEvents(`${EVENTS}\n{"type":"item.st`);
  assert.equal(e.turnCompleted, true);
  assert.equal(e.usage.cached_input_tokens, 48384);
});

test("parseEvents reports no completed turn for a stream that stops early", () => {
  assert.equal(parseEvents('{"type":"thread.started"}').turnCompleted, false);
});

test("porcelainDelta ignores reordering but catches an added entry", () => {
  const reordered = PORCELAIN.split("\n").reverse().join("\n");
  assert.equal(porcelainDelta(PORCELAIN, reordered).changed, false);
  const d = porcelainDelta(PORCELAIN, `${PORCELAIN}?? notes.md\n`);
  assert.equal(d.changed, true);
  assert.deepEqual(d.added, ["?? notes.md"]);
});

test("bannerMismatches catches a substituted model and a silent sandbox downgrade", () => {
  assert.match(
    bannerMismatches({ model: "gpt-6-astra", sandbox: null }, EXPECTED)[0],
    /substituted a model/,
  );
  assert.match(
    bannerMismatches({ model: null, sandbox: "read-only" }, EXPECTED)[0],
    /blocks every local read/,
  );
  assert.deepEqual(bannerMismatches(parseBanner(BANNER), EXPECTED), []);
});

// ── the whole assessment ─────────────────────────────────────────────────────
test("assessRun passes a complete, proven, contained run", () => {
  const a = ok();
  assert.equal(a.v.status, "pass");
  assert.equal(a.v.checked, a.v.of);
  assert.deepEqual(a.errors, []);
  assert.equal(a.reviewVerdict, "conditional-pass");
  assert.equal(a.events.usage.input_tokens, 65317);
});

test("assessRun rejects conflicting verdict lines and accepts repeats", () => {
  const report = GOOD_REPORT.replace("conditional-pass", "pass");
  const assess = (tail) => ok({ report: report + tail }).reviewVerdict;
  assert.equal(assess("More findings\nVERDICT: fail"), "fail");
  assert.equal(assess("VERDICT: conditional-pass"), "fail");
  assert.equal(assess("verdict: PASS\r\n"), "pass");
  assert.equal(assess("overall the verdict: fail"), "pass");
  assert.equal(assess("VERDICT:\nfail"), "pass");
});

test("assessRun fails an empty review even though codex exited 0", () => {
  const a = ok({ report: "" });
  assert.equal(a.v.status, "fail");
  assert.match(a.errors.join("\n"), /empty or truncated/);
});

test("assessRun fails a run whose event stream never completed a turn", () => {
  const a = ok({ events: '{"type":"thread.started"}' });
  assert.equal(a.v.status, "fail");
  assert.match(a.errors.join("\n"), /did not finish a turn/);
});

test("assessRun fails a confident review that never proved it read the local tree", () => {
  const a = ok({ report: `## Findings\n${"x".repeat(400)}\nVERDICT: pass\n` });
  assert.equal(a.v.status, "fail");
  assert.match(a.errors.join("\n"), /no LOCAL-READ-PROOF/);
});

test("assessRun fails loudly when the working tree changed during a live review", () => {
  const a = ok({ after: `${PORCELAIN} M .playdreams/scripts/model-router.mjs\n`, review: "live" });
  assert.equal(a.v.status, "fail");
  assert.match(a.errors.join("\n"), /working tree changed during the review/);
  assert.equal(a.treeChanged, null);
});

test("assessRun only warns when the working tree changed during a snapshot review", () => {
  const after = `?? .playdreams/var/memory/2026-09-03.md\nMM .playdreams/var/memory/session-notes.md\n?? x.md\n`;
  const a = ok({ after, review: "snapshot" });
  assert.deepEqual(a.errors, []);
  assert.equal(a.validity.status, "valid");
  assert.deepEqual(a.treeChanged, {
    added: ["x.md"],
    removed: [],
    modified: [".playdreams/var/memory/session-notes.md"],
  });
  assert.match(a.warnings[0], /TREE CHANGED .*check whether Codex wrote any.* added: x\.md\./);
});

test("assessRun fails when the banner shows a model other than the one requested", () => {
  const a = ok({ stderr: BANNER.replace("gpt-5.6-terra", "gpt-6-astra") });
  assert.equal(a.v.status, "fail");
  assert.match(a.errors.join("\n"), /substituted a model/);
});

test("assessRun fails when a bypass run was silently downgraded to read-only", () => {
  const a = ok({ stderr: BANNER.replace("danger-full-access", "read-only") });
  assert.equal(a.v.status, "fail");
  assert.match(a.errors.join("\n"), /blocks every local read/);
});

test("assessRun warns, but does not fail, on an unparseable banner", () => {
  const a = ok({ stderr: "no banner here" });
  assert.equal(a.v.status, "pass");
  assert.match(a.warnings.join("\n"), /no codex session banner on STDERR/);
});

test("assessRun is unverifiable, never a pass, while the run is still in flight", () => {
  const a = ok({ finished: false, report: "" });
  assert.equal(a.v.status, "unverifiable");
  assert.ok(a.v.reason);
});

// ── prompt construction ──────────────────────────────────────────────────────
const promptArgs = {
  mode: "plan",
  repoRoot: "C:/repo",
  probePath: "C:/tmp/probe.txt",
  witness: { path: "C:/repo/plan.md", bytes: 4211 },
};
const DIVIDER = "── THIS RUN";

test("buildPrompt keeps one byte-identical cacheable prefix and puts run specifics last", () => {
  const a = buildPrompt({
    ...promptArgs,
    targets: ["C:/repo/plan.md"],
    focus: "is step 3 sequenced right?",
  });
  const b = buildPrompt({
    ...promptArgs,
    witness: { path: "C:/repo/other.md", bytes: 9 },
    targets: ["C:/repo/other.md"],
  });
  assert.equal(a.split(DIVIDER)[0], b.split(DIVIDER)[0]);
  assert.ok(a.indexOf("C:/tmp/probe.txt") > a.indexOf(DIVIDER));
  assert.ok(a.indexOf("is step 3 sequenced right?") > a.indexOf("C:/tmp/probe.txt"));
  assert.ok(a.includes(PROOF_FORMAT));
});

test("buildPrompt frames plan and code reviews differently", () => {
  assert.match(buildPrompt(promptArgs), /REVIEW SHAPE: PLAN/);
  assert.match(buildPrompt({ ...promptArgs, mode: "code", base: "main" }), /REVIEW SHAPE: CODE/);
  assert.match(
    buildPrompt({ ...promptArgs, mode: "code", base: "main" }),
    /git diff main\.\.\.HEAD/,
  );
});

test("buildPrompt refuses an unknown mode or a missing witness", () => {
  assert.throws(() => buildPrompt({ ...promptArgs, mode: "vibes" }), /unknown review mode/);
  assert.throws(() => buildPrompt({ ...promptArgs, witness: undefined }), /witness/);
});

test("buildPrompt states the read-only clause and the containment check", () => {
  assert.match(buildPrompt(promptArgs), /git status --porcelain/);
});

// ── model + sandbox resolution ───────────────────────────────────────────────
// Fixtures only: the policy is the bundled one, the selection and catalog are injected, so no
// test reads ~/.codex or writes this checkout's selection file.
const POLICY = loadModelsPolicy(REPO_ROOT);
const catalogOf = (...slugs) => ({
  state: "fresh",
  models: slugs.map((slug) => ({ slug, reasoningLevels: ["low", "medium", "high"] })),
});
const SELECTION = {
  accepted: { "reviewer-strong": { model: DEFAULT_MODEL, from: "migration" } },
  attestations: {},
};
const resolve0 = (o = {}) =>
  resolveModel({
    root: REPO_ROOT,
    policy: POLICY,
    selection: SELECTION,
    catalog: catalogOf(DEFAULT_MODEL, "gpt-5.6-sol", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-9-nova"),
    ...o,
  });

test("resolveModel runs the accepted model at its family's tier and never leaves the model to the CLI", () => {
  // The bundled default moves with the owner's policy data, so assert the rule, not one model.
  const r = resolve0({ authoredBy: "sonnet" });
  assert.equal(r.ok, true);
  assert.equal(r.model, DEFAULT_MODEL);
  assert.equal(r.tier, familyTierOf(DEFAULT_MODEL, POLICY.families).tier);
  assert.match(
    resolve0({ model: "gpt-6.1-terra" }).reason,
    /reviewer floor: gpt-6\.1-terra is family terra -> sonnet, weaker than the author \(opus\)/,
    "terra -> sonnet (owner family rule, 2026-12-13)",
  );
});

test("every Codex model is approved: an id with no policy entry runs at its family's tier", () => {
  assert.equal(resolve0({ model: "gpt-6.2-sol" }).tier, "opus");
  const terra = resolve0({ model: "gpt-6.1-terra", authoredBy: "sonnet" });
  assert.deepEqual([terra.ok, terra.tier, terra.costClass], [true, "sonnet", "low"]);
  const nova = resolve0({ model: "gpt-9-nova", authoredBy: "sonnet" });
  assert.deepEqual([nova.ok, nova.tier], [true, "sonnet"], "an unknown family still runs");
});

test("resolveModel refuses a typo'd author tier and accepts either peer for opus-authored work", () => {
  assert.throws(() => resolve0({ authoredBy: "opuss" }), /unknown model tier/);
  assert.equal(resolve0({ model: "gpt-5.6-sol", authoredBy: "opus" }).tier, "opus");
});

const SEATBELT = "      sandbox backend          seatbelt\n";

test("a Windows run without --allow-bypass refuses before spending, with the permission text", () => {
  const p = sandboxPlan("win32");
  assert.equal(p.bypass, false);
  assert.match(p.refuse, /no confirmed sandbox/);
  assert.ok(p.refuse.includes(PERMISSION_TEXT));
});

test("--allow-bypass is explicit on every platform and carries the plain permission statement", () => {
  for (const os of ["win32", "linux", "darwin"]) {
    const p = sandboxPlan(os, { allowBypass: true, doctor: SEATBELT });
    assert.equal(p.bypass, true, os);
    assert.equal(p.permission, PERMISSION_TEXT);
  }
  assert.match(PERMISSION_TEXT, /full access: it can read any file you can \(including `\.env`/);
  assert.match(PERMISSION_TEXT, /it cannot prevent them\.$/);
  const posix = sandboxPlan("linux", { doctor: SEATBELT });
  assert.equal(posix.bypass, false);
  assert.equal(posix.sandbox, "read-only");
});

test("buildArgv always passes --model, --json and the stdin marker", () => {
  const a = buildArgv({
    model: "gpt-5.6-terra",
    plan: sandboxPlan("win32", { allowBypass: true }),
    repoRoot: "C:/repo",
    lastPath: "C:/tmp/last.md",
  });
  assert.equal(a[a.indexOf("--model") + 1], "gpt-5.6-terra");
  assert.ok(a.includes("--dangerously-bypass-approvals-and-sandbox"));
  assert.ok(a.includes("--json") && a.includes("--ephemeral"));
  assert.equal(a[a.length - 1], "-");
  const p = buildArgv({
    model: "gpt-5.6-sol",
    plan: sandboxPlan("linux", { doctor: SEATBELT }),
    repoRoot: "/repo",
    lastPath: "/tmp/last.md",
    reasoning: "medium",
  });
  assert.equal(p[p.indexOf("--sandbox") + 1], "read-only");
  assert.ok(p.includes('model_reasoning_effort="medium"'));
});

test("buildArgv pins the confirmed execution settings only on a CLI at least as new as 0.164.0", () => {
  const argv = (cliVersion) =>
    buildArgv({
      model: "m",
      plan: sandboxPlan("win32", { allowBypass: true }),
      repoRoot: "C:/r",
      lastPath: "C:/l",
      cliVersion,
    });
  const pinned = argv("0.164.0");
  assert.ok(pinned.includes("--ignore-user-config"));
  assert.equal(pinned.filter((x) => x === "--disable").length, 2);
  assert.ok(pinned.includes("fast_mode") && pinned.includes("ultrafast_mode"));
  assert.ok(argv("0.167.1").includes("--ignore-user-config"));
  for (const v of ["0.163.9", null])
    assert.ok(
      !argv(v).includes("--ignore-user-config") && !argv(v).includes("--disable"),
      String(v),
    );
  assert.ok(
    !pinned.some((x) => /service_tier/.test(x)),
    "service_tier is not confirmable, never pinned",
  );
});

test("authMode reports the billing mode from codex doctor and never a secret", () => {
  const t = "  stored auth mode         chatgpt\n  stored API key           false\n";
  assert.deepEqual(authMode(t, {}), { mode: "chatgpt", apiKeyEnv: false });
  assert.equal(authMode("  auth mode  apikey\n", { OPENAI_API_KEY: "sk-x" }).mode, "apikey");
  assert.equal(authMode("  auth mode  apikey\n", { OPENAI_API_KEY: "sk-x" }).apiKeyEnv, true);
  assert.equal(authMode(null, {}).mode, "unknown");
  assert.ok(!authText(authMode(t, { OPENAI_API_KEY: "sk-secret" })).includes("sk-secret"));
  assert.match(authText(authMode(t, {})), /ChatGPT login/);
});

// ── CLI parsing ──────────────────────────────────────────────────────────────
test("parseArgs collects repeated targets and boolean flags", () => {
  const o = parseArgs([
    "plan",
    "--target",
    "a.md",
    "--target",
    "b.md",
    "--wait",
    "--authoredBy",
    "opus",
  ]);
  assert.equal(o.mode, "plan");
  assert.deepEqual(o.targets, ["a.md", "b.md"]);
  assert.equal(o.wait, true);
  assert.equal(o.authoredBy, "opus");
});

test("parseArgs rejects an unknown flag and a flag with no value", () => {
  assert.throws(() => parseArgs(["plan", "--sandbox", "off"]), /unknown flag/);
  assert.throws(() => parseArgs(["plan", "--target", "--wait"]), /missing value/);
});

test("outcomeFor lets the wrapper's verdict dominate the review's own prose", () => {
  assert.equal(outcomeFor({ wrapper: "fail", reviewVerdict: "pass" }), "fail");
  assert.equal(outcomeFor({ wrapper: "pass", reviewVerdict: "pass" }), "pass");
  assert.equal(outcomeFor({ wrapper: "pass", reviewVerdict: "fail" }), "fail");
  assert.equal(outcomeFor({ wrapper: "pass", reviewVerdict: null }), "partial");
});

// ── binary + backend detection ───────────────────────────────────────────────
test("backendEnabled reads codex doctor rather than guessing from the platform", () => {
  assert.equal(backendEnabled("      sandbox backend          disabled\n"), false);
  assert.equal(backendEnabled("      sandbox backend          seatbelt\n"), true);
  assert.equal(backendEnabled("nothing about sandboxes here"), null);
  assert.equal(backendEnabled(null), null);
  // Only a KNOWN name counts: an unrecognised backend is unknown, never enabled.
  assert.equal(backendEnabled("      sandbox backend          magic-v2\n"), null);
  assert.equal(backendState("      sandbox backend          magic-v2\n"), "unknown");
  assert.equal(backendState("      sandbox backend          Landlock\n"), "enabled");
});

test("sandboxPlan refuses to launch on a posix box whose sandbox backend is disabled", () => {
  const p = sandboxPlan("linux", { doctor: () => "sandbox backend disabled" });
  assert.match(p.refuse, /would block every local read/i);
  assert.equal(
    sandboxPlan("linux", { doctor: () => "sandbox backend seatbelt" }).refuse,
    undefined,
  );
});

test("sandboxPlan refuses, never guesses, when the backend is unknown or doctor cannot be read", () => {
  assert.match(sandboxPlan("darwin", { doctor: () => null }).refuse, /could not read/);
  assert.match(
    sandboxPlan("linux", { doctor: () => "sandbox backend magic-v2" }).refuse,
    /does not recognise/,
  );
});

test("sandboxPlan never spawns the doctor on windows", () => {
  let calls = 0;
  sandboxPlan("win32", {
    doctor: () => {
      calls++;
      return "sandbox backend disabled";
    },
  });
  assert.equal(calls, 0);
});

test("vendorExeCandidates points at the real vendored codex.exe, not the shell shim", () => {
  const slash = (p) => p.split("\\").join("/");
  assert.match(
    slash(vendorExeCandidates("C:/shims", "x64")[0]),
    /@openai\/codex-win32-x64\/vendor\/x86_64-pc-windows-msvc\/bin\/codex\.exe$/,
  );
  assert.match(slash(vendorExeCandidates("C:/shims", "arm64")[0]), /codex-win32-arm64/);
});

test("resolveBin honours CODEX_BIN and leaves posix on the PATH name", () => {
  assert.equal(resolveBin("win32", { CODEX_BIN: "C:/x/codex.exe" }), "C:/x/codex.exe");
  assert.equal(resolveBin("linux", {}), "codex");
});

// Codex is the one child that may need an OpenAI credential. On a `codex login` machine it
// authenticates from its own store under the home directory (HOME/USERPROFILE/CODEX_HOME are never
// scrubbed); on an API-key machine it reads OPENAI_API_KEY from its environment. CODEX_KEEP lets
// exactly that key through lib/env-child.mjs's scrub, and nothing else.
test("the codex child keeps OPENAI_API_KEY and loses every other secret (CODEX_KEEP)", async () => {
  const { CODEX_KEEP, isAlive, launch, sleep } = await import("./codex-review-launch.mjs");
  const { writeFileSync } = await import("node:fs");
  const { makeTempDir } = await import("./lib/test-tmp.mjs");
  assert.deepEqual(CODEX_KEEP, ["OPENAI_API_KEY"]);
  const src = readFileSync(new URL("./codex-review-launch.mjs", import.meta.url), "utf8");
  assert.equal(src.match(/keepEnv: CODEX_KEEP/g)?.length, 3, "doctor probe + both launch branches");
  // The POSIX branch for real (a detached spawn works on every OS): fake values only.
  const dir = makeTempDir("codex-keep-");
  const promptPath = join(dir, "prompt.txt");
  const outPath = join(dir, "out.txt");
  writeFileSync(promptPath, "");
  const probe =
    "process.stdout.write(JSON.stringify({o: process.env.OPENAI_API_KEY ?? null, s: process.env.SLACK_BOT_TOKEN ?? null}))";
  const saved = { o: process.env.OPENAI_API_KEY, s: process.env.SLACK_BOT_TOKEN };
  process.env.OPENAI_API_KEY = "fake-openai-for-codex";
  process.env.SLACK_BOT_TOKEN = "fake-slack";
  let pid;
  try {
    pid = launch({
      bin: process.execPath,
      argv: ["-e", probe],
      cwd: dir,
      promptPath,
      outPath,
      errPath: join(dir, "err.txt"),
      platform: "linux",
    });
  } finally {
    for (const [k, v] of [
      ["OPENAI_API_KEY", saved.o],
      ["SLACK_BOT_TOKEN", saved.s],
    ])
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
  }
  for (let i = 0; i < 200 && isAlive(pid); i++) await sleep(50);
  assert.deepEqual(JSON.parse(readFileSync(outPath, "utf8")), {
    o: "fake-openai-for-codex",
    s: null,
  });
});
