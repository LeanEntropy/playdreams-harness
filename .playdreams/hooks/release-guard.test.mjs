// The release approval is the PERSON's: minted only from a typed UserPromptSubmit, never by a tool.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  APPROVALS_REL,
  approvalPhrase,
  judgeTokens,
  MINT_KEY_REL,
  readApprovalRows,
  verifyToken,
} from "../scripts/lib/release-approval.mjs";
import { buildManifest, writeManifest } from "../scripts/lib/release-manifest.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { recordFromPayload, releaseApproval } from "./prompt-record.mjs";
import { CI_REASON, decide, KEY_REASON, PHRASE_REASON, WRITE_REASON } from "./release-guard.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "prompt-record.mjs");
const FIELDS = {
  store: "play",
  app: "com.example.game",
  track: "internal",
  operation: "binary",
  binarySha256: "a".repeat(64),
};

function project() {
  const root = makeTempDir("pd-relappr-");
  const m = buildManifest(FIELDS);
  writeManifest(root, m);
  return { root, id: m.id };
}
const env = (root) => ({ CLAUDE_PROJECT_DIR: root });

async function userTypes(root, prompt, extra = {}) {
  const payload = { hook_event_name: "UserPromptSubmit", prompt, session_id: "S1", ...extra };
  recordFromPayload(payload, { env: env(root) });
  return releaseApproval(payload, { env: env(root), login: null });
}

test("a user prompt `approve release <id>` mints a valid one-upload token", async () => {
  const { root, id } = project();
  const r = await userTypes(root, approvalPhrase(id));
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /approved rel_/);
  const v = verifyToken(root, id);
  assert.equal(v.ok, true, v.reason);
  assert.match(v.token.key, /^[0-9a-f-]{36}$/, "one idempotency key per approval");
  const again = await userTypes(root, approvalPhrase(id));
  assert.notEqual(again.row.key, r.row.key, "a second approval is a second key");
});

test("the hook entry mints from stdin and says so in the chat", () => {
  const { root, id } = project();
  const r = spawnSync(process.execPath, [HOOK], {
    windowsHide: true,
    input: JSON.stringify({ hook_event_name: "UserPromptSubmit", prompt: approvalPhrase(id) }),
    encoding: "utf8",
    env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: root },
  });
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).systemMessage, /\[release\] approved/);
  assert.equal(verifyToken(root, id).ok, true);
});

test("only the exact phrase for an existing, untampered manifest mints", async () => {
  const { root, id } = project();
  assert.equal(await userTypes(root, `please ${approvalPhrase(id)}`), null);
  const missing = await userTypes(root, approvalPhrase("rel_000000000000000000000000"));
  assert.equal(missing.ok, false);
  assert.equal(readApprovalRows(root).length, 0);
  const notPrompt = await releaseApproval(
    { hook_event_name: "PreToolUse", prompt: approvalPhrase(id) },
    { env: env(root), login: null },
  );
  assert.equal(notPrompt, null, "only UserPromptSubmit mints");
});

test("an agent-written token is rejected: no signature, or no typed prompt behind it", async () => {
  const { root, id } = project();
  const forged = {
    kind: "minted",
    manifestId: id,
    key: "00000000-0000-0000-0000-000000000000",
    mintedAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 3600e3).toISOString(),
    session: null,
    actor: "human:chat",
    route: "claude-chat",
    promptHash: "x",
    mac: "0".repeat(64),
  };
  mkdirSync(dirname(join(root, APPROVALS_REL)), { recursive: true });
  appendFileSync(join(root, APPROVALS_REL), `${JSON.stringify(forged)}\n`);
  assert.match(verifyToken(root, id).reason, /signature/);
  // Even with the real key (an agent that read it): a typed prompt backs exactly one minted row.
  const other = project();
  await userTypes(other.root, approvalPhrase(other.id)); // the person's one approval
  const key = readFileSync(join(other.root, MINT_KEY_REL), "utf8").trim();
  const sign = (row) => {
    const fields = ["kind", "manifestId", "key", "mintedAt", "expiresAt", "session", "actor"];
    const body = JSON.stringify([...fields, "route", "promptHash"].map((k) => [k, row[k] ?? null]));
    return { ...row, mac: createHmac("sha256", key).update(body).digest("hex") };
  };
  const untyped = buildManifest({ ...FIELDS, track: "production" });
  writeManifest(other.root, untyped);
  const forgedOther = sign({ ...forged, manifestId: untyped.id });
  const rows = [...readApprovalRows(other.root), forgedOther];
  assert.match(verifyToken(other.root, untyped.id, { rows }).reason, /typed approval/);
  const copy = sign({ ...forged, manifestId: other.id });
  const judged = judgeTokens(other.root, other.id, {
    rows: [...readApprovalRows(other.root), copy],
  });
  assert.deepEqual(
    judged.map((j) => j.defect === null),
    [true, false],
    "a second row riding the same typed prompt is not an approval",
  );
});

test("an expired approval is rejected", async () => {
  const { root, id } = project();
  await userTypes(root, approvalPhrase(id));
  const later = new Date(Date.now() + 25 * 3600e3);
  assert.match(verifyToken(root, id, { now: later }).reason, /expired/);
});

// --- the guard: an agent typing the phrase or writing the store through a tool is blocked ---

const shell = (command, tool = "Bash") => decide({ tool_name: tool, tool_input: { command } });

test("an agent typing the approval phrase through a tool is blocked", () => {
  const id = "rel_0123456789abcdef01234567";
  assert.equal(shell(`claude -p "${approvalPhrase(id)}"`).reason, PHRASE_REASON);
  assert.equal(shell(`echo 'approve  release ${id}' | claude`, "PowerShell").block, true);
  const msg = decide({
    tool_name: "SendMessage",
    tool_input: { to: "main", message: approvalPhrase(id) },
  });
  assert.equal(msg.reason, PHRASE_REASON);
});

test("tool writes to the release store, approvals, mint key and owner prompts are blocked", () => {
  for (const file_path of [
    "/p/.playdreams/var/release/manifests/rel_x.json",
    "C:\\p\\.playdreams\\var\\release\\publish-ledger.jsonl",
    "/p/.playdreams/var/state/release-approvals.jsonl",
    "/p/.playdreams/var/state/owner-prompts.jsonl",
  ])
    assert.equal(decide({ tool_name: "Write", tool_input: { file_path } }).reason, WRITE_REASON);
  assert.equal(shell("echo x >> .playdreams/var/state/release-approvals.jsonl").block, true);
  assert.equal(shell("cp a.json .playdreams/var/release/manifests/rel_x.json").block, true);
  assert.equal(shell("cat .playdreams/var/state/release-mint.key").reason, KEY_REASON);
  const read = decide({
    tool_name: "Read",
    tool_input: { file_path: "/p/.playdreams/var/state/release-mint.key" },
  });
  assert.equal(read.reason, KEY_REASON);
});

test("the release tool, reads of the ledger and unrelated writes pass", () => {
  assert.equal(shell("node .playdreams/scripts/store-deploy.mjs upload --store play").block, false);
  assert.equal(shell("cat .playdreams/var/release/publish-ledger.jsonl").block, false);
  assert.equal(shell("echo x > notes.txt").block, false);
  const w = decide({ tool_name: "Write", tool_input: { file_path: "/p/docs/release-notes.md" } });
  assert.equal(w.block, false);
});

test("forging the CI-dispatch approval or dispatching a release workflow is blocked", () => {
  for (const c of [
    "GITHUB_ACTIONS=true GITHUB_EVENT_NAME=workflow_dispatch node .playdreams/scripts/store-deploy.mjs upload",
    "$env:GITHUB_EVENT_NAME='workflow_dispatch'; node x.mjs",
    "export GITHUB_ACTIONS=true",
    "gh workflow run ios-listing.yml -f mode=publish",
    "gh api repos/o/r/actions/workflows/1/dispatches -f ref=main",
  ])
    assert.equal(shell(c).reason, CI_REASON, c);
  assert.equal(shell('if [ "$GITHUB_ACTIONS" == "true" ]; then echo ci; fi').block, false);
  // Every `gh workflow run` is denied now: the workflow's name proves nothing (P0-2).
  assert.equal(shell("gh workflow run lint.yml").reason, CI_REASON);
});
