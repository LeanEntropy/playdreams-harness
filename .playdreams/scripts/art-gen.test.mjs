// art-gen.mjs, the headless entry to the studio's art actions (plan "One engine"). A caller never
// approves its own spend: an agent's --approve-usd is SELF_APPROVAL with nothing spawned; a paid
// command goes through the running host's approval card and is retried with --approval-request;
// only a proven human terminal (TTY streams, no agent env marker, the quoted amount typed back) may
// pass --approve-usd, at or above the quote. No host: exit 4. Every spend here is a stub CLI: no
// backend, $0. The TTY streams are injected fakes.
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { Readable, Writable } from "node:stream";
import { test } from "node:test";
import { AGENT_ENV_MARKERS, agentMarkers, EXIT, parseArgs, run, usdText } from "./art-gen.mjs";
import { setLimits } from "./lib/art-gen-job-testkit.mjs";
import { ctxFor as imageCtx, NO_KEYS } from "./lib/sprite-studio-api-image-testkit.mjs";
import { invoke } from "./playdreams-mcp/action-registry.mjs";
import { createApprovals } from "./playdreams-mcp/approvals.mjs";
import { withDurableSpend } from "./playdreams-mcp/spend-host-approvals.mjs";

const AGENT = { CLAUDECODE: "1" };
const JEN = { PD_ART_ACTOR: "agent:jen", CLAUDECODE: "1" };
const HUMAN = {};
const GEN = [
  "generate",
  "--subject",
  "goblin",
  "--prompt",
  "a goblin",
  "--model",
  "gpt-image-2.5-flare",
];

/** Fake terminal streams: stdin answers `typed` (null: ends with no line); stdout records text. */
function tty(typed, { stdin: inTty = true, stdout: outTty = true } = {}) {
  const stdin = Readable.from(typed == null ? [] : [`${typed}\n`]);
  stdin.isTTY = inTty;
  let text = "";
  const stdout = new Writable({
    write(chunk, _enc, cb) {
      text += chunk;
      cb();
    },
  });
  stdout.isTTY = outTty;
  return { stdin, stdout, text: () => text };
}

/** A studio with a spy CLI, a fake running host over the real registry, and call counters. */
function rig() {
  const base = imageCtx("art-gen-cli-");
  const calls = { cli: 0, connect: 0, local: 0 };
  const studio = {
    ...base,
    repoRoot: resolve(base.root, "../../../.."), // the temp repo, never this checkout
    runCli: (a) => {
      calls.cli++;
      return base.runCli(a);
    },
  };
  const approvals = createApprovals({ pageKey: "p".repeat(64) });
  const host = {
    action: (name, args) =>
      invoke(name, args, { via: "mcp", linkId: "lnk_test" }, { deps: { studio }, approvals }),
    stop() {},
  };
  const deps = (over = {}) => ({
    // The temp repo is the project AND the cwd: every write resolves into it, never this checkout.
    root: studio.repoRoot,
    connect: async () => {
      calls.connect++;
      return host;
    },
    localDeps: () => {
      calls.local++;
      return { studio };
    },
    ...over,
  });
  return { studio, approvals, calls, deps };
}

test("parseArgs maps flags to action args and keeps the approval flags apart", () => {
  const p = parseArgs([
    ...GEN,
    "--count",
    "2",
    "--from-image",
    "i-001",
    "--approval-request",
    "apr_x",
  ]);
  assert.equal(p.cmd, "generate");
  assert.equal(p.action, "art_generate_image");
  assert.deepEqual(p.args, {
    subject: "goblin",
    prompt: "a goblin",
    model: "gpt-image-2.5-flare",
    count: 2,
    fromImageId: "i-001",
  });
  assert.equal(p.approvalRequest, "apr_x");
  assert.equal(parseArgs(["generate", "--approve-usd", "0.2"]).approveUsd, 0.2);
  assert.ok(parseArgs(["nope"]).error);
  assert.ok(parseArgs(["generate", "--approve-usd", "lots"]).error);
});

test("an agent's quote then generate --approve-usd <quote> is SELF_APPROVAL, and nothing runs", async () => {
  for (const env of [AGENT, JEN]) {
    const s = rig();
    const q = await run(["quote", "--model", "gpt-image-2.5-flare"], { env, ...s.deps() });
    assert.equal(q.code, EXIT.OK, JSON.stringify(q.out));
    assert.ok(q.out.usd > 0);
    const before = { ...s.calls };
    const r = await run([...GEN, "--approve-usd", String(q.out.usd)], {
      env,
      ...tty(usdText(q.out.usd)),
      ...s.deps(),
    });
    assert.equal(r.code, EXIT.REFUSED);
    assert.equal(r.out.code, "SELF_APPROVAL");
    assert.deepEqual(s.calls, before, "no host contacted, no local run, no CLI spawned");
    assert.equal(s.calls.cli, 0);
  }
});

const OVER = { requireApprovalAboveUsd: 0.01 };

test("above the threshold with the studio running: it runs here, the studio lists the durable ask, its Approve lets the retry run", async () => {
  const s = rig();
  setLimits(s.studio.repoRoot, OVER);
  const first = await run(GEN, { env: JEN, ...s.deps() });
  assert.equal(first.code, EXIT.APPROVAL_REQUIRED);
  assert.equal(first.out.status, "needs_confirmation", JSON.stringify(first.out));
  assert.match(first.out.requestId, /^spa_/);
  assert.equal(s.calls.cli, 0);
  assert.equal(s.calls.connect, 0, "never forwarded: this process's limits apply (sol #6)");
  const PK = "p".repeat(64);
  const studioGate = withDurableSpend(createApprovals({ pageKey: PK }), {
    store: s.studio.root,
    hostKey: () => PK,
  });
  assert.ok(studioGate.pending().some((c) => c.requestId === first.out.requestId));
  const early = await run([...GEN, "--approval-request", first.out.requestId], {
    env: JEN,
    ...s.deps(),
  });
  assert.equal(early.code, EXIT.REFUSED, "not approved yet");
  assert.equal(early.out.code, "NOT_APPROVED");
  studioGate.decide(first.out.requestId, { decision: "approve" }, PK);
  const done = await run([...GEN, "--approval-request", first.out.requestId], {
    env: JEN,
    ...s.deps(),
  });
  assert.equal(done.code, EXIT.OK, JSON.stringify(done.out));
  assert.equal(done.out.ok, true);
  assert.equal(s.calls.cli, 1);
});

test("a human terminal's --approve-usd at or above the quote, typed back, runs; below it is refused", async () => {
  const s = rig();
  const q = await run(["quote", "--model", "gpt-image-2.5-flare"], { env: HUMAN, ...s.deps() });
  const below = await run([...GEN, "--approve-usd", String(q.out.usd / 2)], {
    env: HUMAN,
    ...tty(usdText(q.out.usd)),
    ...s.deps(),
  });
  assert.equal(below.code, EXIT.REFUSED);
  assert.equal(below.out.code, "ABOVE_APPROVAL", JSON.stringify(below.out));
  assert.equal(s.calls.cli, 0);
  const term = tty(usdText(q.out.usd));
  const ok = await run([...GEN, "--approve-usd", String(q.out.usd)], {
    env: HUMAN,
    ...term,
    ...s.deps(),
  });
  assert.equal(ok.code, EXIT.OK, JSON.stringify(ok.out));
  assert.equal(ok.out.ok, true);
  assert.equal(s.calls.cli, 1);
  assert.match(term.text(), /gpt-image-2\.5-flare x1 = \$/, "the plan was shown before the prompt");
  assert.match(term.text(), /Type [0-9.]+ to approve/);
});

test("--approve-usd off a TTY is SELF_APPROVAL, even with a clean human env", async () => {
  const s = rig();
  for (const streams of [{}, tty("0.0400", { stdin: false }), tty("0.0400", { stdout: false })]) {
    const r = await run([...GEN, "--approve-usd", "5"], { env: HUMAN, ...streams, ...s.deps() });
    assert.equal(r.out.code, "SELF_APPROVAL", JSON.stringify(r.out));
    assert.match(r.out.error, /not both a terminal/);
  }
  assert.deepEqual(s.calls, { cli: 0, connect: 0, local: 0 });
});

test("every agent env marker refuses --approve-usd on a TTY, with nothing contacted", async () => {
  const s = rig();
  assert.ok(AGENT_ENV_MARKERS.length >= 3);
  for (const env of [
    { CLAUDECODE: "1" },
    { CODEX_THREAD_ID: "abc" },
    { CLAUDE_CODE_ENTRYPOINT: "cli" },
    { CODEX_HOME: "/x" },
    { CODEX_SANDBOX: "seatbelt" },
    { PD_ART_ACTOR: "agent:jen" },
    { PD_ART_ACTOR: "human:studio-ui" },
    { PD_ART_ACTOR: "orchestrator" },
  ]) {
    const r = await run([...GEN, "--approve-usd", "5"], { env, ...tty("5"), ...s.deps() });
    assert.equal(r.code, EXIT.REFUSED, JSON.stringify(env));
    assert.equal(r.out.code, "SELF_APPROVAL", JSON.stringify(env));
  }
  assert.deepEqual(agentMarkers({ PD_ART_ACTOR: "human:cli" }), []);
  assert.deepEqual(s.calls, { cli: 0, connect: 0, local: 0 });
});

test("a typed amount that does not match the quote is refused, and nothing is spent", async () => {
  const s = rig();
  const q = await run(["quote", "--model", "gpt-image-2.5-flare"], { env: HUMAN, ...s.deps() });
  for (const typed of ["", "5", "yes", usdText(q.out.usd * 2), null]) {
    const r = await run([...GEN, "--approve-usd", "5"], { env: HUMAN, ...tty(typed), ...s.deps() });
    assert.equal(r.code, EXIT.REFUSED, String(typed));
    assert.equal(r.out.code, "SELF_APPROVAL", JSON.stringify(r.out));
  }
  assert.equal(s.calls.cli, 0);
});

test("with no studio running: under the threshold runs headless (never NO_HOST); above it is APPROVAL_REQUIRED with the chat phrase", async () => {
  const s = rig();
  const noHost = s.deps({ connect: async () => null });
  const r = await run(GEN, { env: JEN, ...noHost });
  assert.equal(r.code, EXIT.OK, JSON.stringify(r.out));
  assert.notEqual(r.out.code, "NO_HOST");
  assert.equal(r.out.ok, true);
  assert.equal(s.calls.cli, 1, "ran in process, no studio");
  setLimits(s.studio.repoRoot, OVER);
  const over = await run(GEN, { env: JEN, ...noHost });
  assert.equal(over.code, EXIT.APPROVAL_REQUIRED, JSON.stringify(over.out));
  assert.equal(over.out.code, "APPROVAL_REQUIRED");
  assert.match(over.out.error, /Ask the human/);
  assert.match(over.out.error, /Never pass --approve-usd yourself/);
  assert.ok(over.out.quote.usd > OVER.requireApprovalAboveUsd);
  assert.equal(s.calls.cli, 1, "nothing spent above the threshold");
  assert.match(over.out.error, /own terminal with --approve-usd/, "no studio needed");
  const retry = await run([...GEN, "--approval-request", "apr_x"], { env: JEN, ...noHost });
  assert.equal(retry.out.code, "UNKNOWN_APPROVAL", "an unknown id approves nothing");
  const q = await run(["quote"], { env: JEN, ...noHost });
  assert.equal(q.code, EXIT.OK);
  assert.ok(q.out.usd > 0);
});

test("no provider key is exit 3", async () => {
  const s = rig();
  const q = await run(["quote", "--model", "gpt-image-2.5-flare"], { env: HUMAN, ...s.deps() });
  const r = await run([...GEN, "--approve-usd", "5"], {
    env: HUMAN,
    ...tty(usdText(q.out.usd)),
    ...s.deps({ localDeps: () => ({ studio: { ...s.studio, cfg: NO_KEYS } }) }),
  });
  assert.equal(r.code, EXIT.NO_BACKEND, JSON.stringify(r.out));
  assert.equal(r.out.code, "NO_BACKEND");
  assert.equal(s.calls.cli, 0);
});
