// @policy-test
// On Codex typed words approve nothing: an agent there could answer as the person. prompt-record.mjs
// keeps an ordinary prompt only for memory quotes, and the terminal question is not asked there.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { createRequest, pendingRequests } from "../scripts/budget-requests.mjs";
import { spawnSync } from "../scripts/lib/env-child.mjs";
import {
  MEMORY_PROMPTS_REL,
  matchPrompt,
  OWNER_PROMPTS_REL,
} from "../scripts/lib/owner-prompts.mjs";
import {
  approvalPhrase,
  approveInTerminal,
  readApprovalRows,
} from "../scripts/lib/release-approval.mjs";
import { buildManifest, writeManifest } from "../scripts/lib/release-manifest.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { HARNESS_ROOT } from "../scripts/paths.mjs";
import { createSpendApproval, getSpendApproval } from "../scripts/spend-approvals.mjs";
import { storeRoot } from "../scripts/sprite-studio-paths.mjs";

const HOOK = join(HARNESS_ROOT, ".playdreams/hooks/prompt-record.mjs");

/** A project with one open request of each kind. */
function project() {
  const root = makeTempDir("codex-approve-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  const config = { costLedger: { perDayUsd: 5 } };
  writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify(config));
  const store = storeRoot(root);
  mkdirSync(store, { recursive: true });
  const spend = createSpendApproval(store, {
    name: "art_generate_image",
    digest: "d".repeat(64),
    planDigest: null,
    quote: { usd: 1, model: "gpt-image-2", count: 1 },
  });
  const manifest = buildManifest({
    store: "play",
    app: "com.example.game",
    track: "internal",
    operation: "binary",
    binarySha256: "a".repeat(64),
  });
  writeManifest(root, manifest);
  const budget = createRequest(root, {
    changes: { monthlyBudgetUsd: 20 },
    reason: "a test",
    env: {},
  });
  return { root, store, spend, manifest, budget };
}

/** prompt-record.mjs started directly, as a hook. The markers of the session that runs this test go. */
function type(root, prompt) {
  const env = { ...spawnEnvForTests(), HARNESS_PROJECT_DIR: root };
  for (const name of Object.keys(env)) if (name.startsWith("CODEX_")) delete env[name];
  const r = spawnSync(process.execPath, [HOOK], {
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "S1", prompt }),
    encoding: "utf8",
    env,
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout ? JSON.parse(r.stdout) : null;
}

test("nothing typed is approved, and the answer names the real ways", () => {
  const p = project();
  const state = join(p.root, ".playdreams/var/state");
  const before = existsSync(state) ? readdirSync(state).sort() : [];
  assert.equal(type(p.root, "Make the flame brighter."), null);
  assert.ok(matchPrompt(p.root, "make the flame brighter", MEMORY_PROMPTS_REL));
  const torn = spawnSync(process.execPath, [HOOK], { input: "{not json", encoding: "utf8" });
  assert.deepEqual([torn.status, torn.stdout], [0, ""], "a malformed payload blocks nothing");
  assert.match(
    type(p.root, `approve budget ${p.budget.id}`).systemMessage,
    /Nothing was approved.*Studio.*budget\.mjs apply/,
  );
  assert.match(type(p.root, `approve spend ${p.spend.id}`).systemMessage, /card.*terminal/);
  assert.match(
    type(p.root, approvalPhrase(p.manifest.id)).systemMessage,
    /own terminal: .*store-deploy\.mjs approve --manifest/,
  );
  const code = type(p.root, "approve abcdefgh");
  assert.equal(code.decision, "block", "the agent never sees a budget code");
  assert.doesNotMatch(code.reason, /abcdefgh/);

  assert.equal(getSpendApproval(p.store, p.spend.id).state, "pending");
  assert.equal(pendingRequests(p.root).length, 1);
  assert.equal(readApprovalRows(p.root).length, 0);
  assert.equal(existsSync(join(p.root, OWNER_PROMPTS_REL)), false, "no approval reads it");
  for (const typed of [`approve budget ${p.budget.id}`, "approve abcdefgh"])
    assert.equal(matchPrompt(p.root, typed, MEMORY_PROMPTS_REL), null);
  assert.deepEqual(readdirSync(state).sort(), [...before, "memory-prompts.jsonl"].sort());
});

test("the terminal question is not asked inside Codex, and is asked in the person's own", async () => {
  const { root, manifest } = project();
  const ask = async (env) => {
    const input = Object.assign(new PassThrough(), { isTTY: true });
    const output = Object.assign(new PassThrough(), { isTTY: true });
    input.write(`${approvalPhrase(manifest.id)}\n`);
    const said = await approveInTerminal(root, manifest, { input, output, env });
    return [said, String(output.read() ?? "")];
  };
  const [no, why] = await ask({ CODEX_THREAD_ID: "made-up" });
  assert.equal(no, "no-terminal");
  assert.match(why, /not asked for: .*CODEX_THREAD_ID/);
  assert.equal(readApprovalRows(root).length, 0);
  assert.equal((await ask({}))[0], "approved");
});
