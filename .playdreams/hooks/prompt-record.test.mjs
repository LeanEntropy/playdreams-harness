import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { NOTICE_STAMP } from "../scripts/lib/notice-stamp.mjs";
import { OWNER_PROMPTS_REL, textPieces } from "../scripts/lib/owner-prompts.mjs";
import { INBOX_INDEX_REL, STUDIO_PRELOAD_HINT } from "../scripts/lib/studio-inbox-context.mjs";
import { makeTempDir, spawnEnvForTests } from "../scripts/lib/test-tmp.mjs";
import { recordFromPayload } from "./prompt-record.mjs";

const HOOK = join(dirname(fileURLToPath(import.meta.url)), "prompt-record.mjs");

test("UserPromptSubmit entry: records hashes in the project, prints nothing, exits 0", () => {
  const root = makeTempDir("pd-pr-");
  const run = (input) =>
    spawnSync(process.execPath, [HOOK], {
      windowsHide: true,
      input,
      encoding: "utf8",
      env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: root },
    });
  const r = run(JSON.stringify({ prompt: "Ship the brighter flame.", session_id: "S9" }));
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
  const row = JSON.parse(readFileSync(join(root, OWNER_PROMPTS_REL), "utf8"));
  assert.equal(row.session, "S9");
  assert.ok(row.hashes.every((h) => /^[0-9a-f]{64}$/.test(h)));
  assert.doesNotMatch(JSON.stringify(row), /flame/i);
  const bad = run("{not json");
  assert.equal(bad.status, 0, "a malformed payload never blocks the prompt");
  assert.equal(bad.stdout, "");
});

test("recordFromPayload records prompt activity in the project's notice stamp", () => {
  const dir = makeTempDir("pd-pr-ns-");
  recordFromPayload({ cwd: dir }, { env: { CLAUDE_PROJECT_DIR: dir } });
  const stamp = JSON.parse(readFileSync(join(dir, NOTICE_STAMP), "utf8"));
  assert.equal(typeof stamp.lastActivityAt, "number");
});

// --- the studio unread hint (contract: "Prompt-hook hint") ---

function hookRun(root, payload) {
  return spawnSync(process.execPath, [HOOK], {
    windowsHide: true,
    input: typeof payload === "string" ? payload : JSON.stringify(payload),
    encoding: "utf8",
    env: { ...spawnEnvForTests(), CLAUDE_PROJECT_DIR: root },
  });
}

function withIndex(index) {
  const root = makeTempDir("pd-pr-");
  const file = join(root, INBOX_INDEX_REL);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, typeof index === "string" ? index : JSON.stringify(index));
  return { root, file };
}

test("a claimable message for this session yields one hint line", () => {
  const { root } = withIndex({
    claimable: [{ chatId: "c1", targetLinkId: "lnk_a", targetSession: "S1" }],
    boundSessions: ["S1"],
    note: "fixture-secret-text",
  });
  const r = hookRun(root, { prompt: "hello", session_id: "S1" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim().split("\n").length, 1);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out, {
    hookSpecificOutput: {
      hookEventName: "UserPromptSubmit",
      additionalContext: `studio: unread artist message, call chat_read {session: S1}; ${STUDIO_PRELOAD_HINT}`,
    },
  });
  assert.doesNotMatch(r.stdout, /fixture-secret-text/);
});

test("a message bound to another session yields no hint", () => {
  const { root } = withIndex({
    claimable: [{ chatId: "c1", targetSession: "S2" }],
    boundSessions: ["S2"],
  });
  const r = hookRun(root, { prompt: "hello", session_id: "S1" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, "");
});

test("an unbound message hints an unbound session and not a bound one", () => {
  const { root } = withIndex({ claimable: [{ chatId: "c1" }], boundSessions: ["S2"] });
  assert.match(hookRun(root, { prompt: "a", session_id: "S1" }).stdout, /chat_read {session: S1}/);
  assert.equal(hookRun(root, { prompt: "a", session_id: "S2" }).stdout, "");
  assert.equal(hookRun(root, { prompt: "a" }).stdout, "", "no session_id, no hint");
});

test("the hook never writes the index", () => {
  const { root, file } = withIndex({
    claimable: [{ chatId: "c1", targetSession: "S1" }],
    boundSessions: [],
  });
  const before = readFileSync(file);
  const mtime = statSync(file).mtimeMs;
  assert.notEqual(hookRun(root, { prompt: "a", session_id: "S1" }).stdout, "");
  assert.deepEqual(readFileSync(file), before);
  assert.equal(statSync(file).mtimeMs, mtime);
});

test("a missing or half-written index prints nothing and never throws", () => {
  const missing = hookRun(makeTempDir("pd-pr-"), { prompt: "a", session_id: "S1" });
  assert.equal(missing.status, 0);
  assert.equal(missing.stdout, "");
  const { root } = withIndex('{"claimable": [{"chatId": "c1", "targ');
  const half = hookRun(root, { prompt: "a", session_id: "S1" });
  assert.equal(half.status, 0);
  assert.equal(half.stdout, "");
  assert.equal(half.stderr, "");
});

test("no hint prints nothing, and prompt-record's prompt hashing is unchanged", () => {
  for (const index of [null, { claimable: [{ chatId: "c1" }], boundSessions: [] }]) {
    const root = index ? withIndex(index).root : makeTempDir("pd-pr-");
    const r = hookRun(root, { prompt: "Ship the brighter flame.", session_id: "S9", cwd: root });
    assert.equal(r.status, 0);
    if (!index) assert.equal(r.stdout, "");
    const row = JSON.parse(readFileSync(join(root, OWNER_PROMPTS_REL), "utf8"));
    assert.equal(row.session, "S9");
    const want = textPieces("Ship the brighter flame.").map((p) =>
      createHash("sha256").update(p).digest("hex"),
    );
    assert.deepEqual(row.hashes, want);
  }
});

test("one prompt both stamps the notice activity and prints the hint as ONE JSON object", () => {
  const { root } = withIndex({
    claimable: [{ chatId: "c1", targetSession: "S1" }],
    boundSessions: [],
  });
  const r = hookRun(root, { prompt: "hello", session_id: "S1" });
  assert.equal(r.status, 0);
  assert.equal(r.stdout.trim().split("\n").length, 1);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /chat_read/);
  const stamp = JSON.parse(readFileSync(join(root, NOTICE_STAMP), "utf8"));
  assert.equal(typeof stamp.lastActivityAt, "number");
});
