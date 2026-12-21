// Keys plan G4 / G7 units: the chat sink guard and its id checks, the one-time history sweep, the
// Claude Code deny rules (stock settings and the publisher rule written at set-up), and both read
// hooks failing CLOSED on an internal error and catching a recursive Grep whose glob reaches .env.
// Fake values only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide as secretReads } from "../../hooks/block-secret-reads.mjs";
import { globMayMatchSecret } from "../../hooks/lib/secret-glob.mjs";
import { decide as studioGate } from "../../hooks/studio-secret-gate.mjs";
import { addDenyRule, denyRuleFor } from "../lib/claude-deny-rule.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { chatPost } from "./chat-routes.mjs";
import { guardChatSink, KEY_VALUE_TEXT, sweepChatHistory } from "./chat-value-guard.mjs";
import { studioPaths } from "./studio-paths.mjs";

const REPO = new URL("../../../", import.meta.url);
const fakeValue = () => `fake_${randomBytes(12).toString("hex")}`;
// A matcher stand-in over one value (the real one is lib/env-known-values.test.mjs).
const knownOf = (value) => ({
  contains: (t) => (typeof t === "string" && t.includes(value) ? "MY_KEY" : null),
  redact: (x) => JSON.parse(JSON.stringify(x).split(value).join("[REDACTED:MY_KEY]")),
});

function recordingSink() {
  const calls = [];
  const sink = {
    accept: (m) => calls.push(["accept", m]) && { chatId: "c1" },
    reply: (id, m) => calls.push(["reply", id, m]) && { ok: true },
    ask: (id, m) => calls.push(["ask", id, m]) && { askId: "ask_1" },
    read: () => ({ messages: [{ text: calls.secret }] }),
    history: () => ({ entries: [{ text: calls.secret }] }),
    threadHistory: () => ({ entries: [{ text: calls.secret }] }),
    get: () => ({ text: calls.secret }),
    linksChanged: () => "passes through",
  };
  return { sink, calls };
}

test("chat: a known key value is refused with or without secretOk, and never stored", () => {
  const v = fakeValue();
  const { sink, calls } = recordingSink();
  const guarded = guardChatSink(sink, knownOf(v));
  for (const secretOk of [false, true]) {
    let err;
    try {
      chatPost({ tabId: "t1", text: `my key ${v}`, secretOk }, guarded);
    } catch (e) {
      err = e;
    }
    assert.equal(err?.code, "KEY_VALUE");
    assert.equal(err.message, KEY_VALUE_TEXT);
    assert.ok(!err.message.includes(v));
  }
  assert.throws(() => guarded.accept({ tabId: "t1", text: v }), { code: "KEY_VALUE" });
  assert.equal(calls.length, 0, "nothing reached the store");
  assert.deepEqual(chatPost({ tabId: "t1", text: "make it bluer" }, guarded), { chatId: "c1" });
  assert.equal(guarded.linksChanged(), "passes through");
});

test("chat: reply, ask and every read pass the matcher", () => {
  const v = fakeValue();
  const { sink, calls } = recordingSink();
  calls.secret = `stored ${v}`;
  const guarded = guardChatSink(sink, knownOf(v));
  guarded.reply("lnk_a", { chatId: "c1", text: `use ${v}` });
  guarded.ask("lnk_a", { chatId: "c1", question: v, options: [v, "no"] });
  const reads = [
    guarded.read("lnk_a"),
    guarded.history(),
    guarded.threadHistory("th_x"),
    guarded.get("c1"),
  ];
  assert.equal(calls.length, 2);
  assert.ok(!JSON.stringify(calls).includes(v), "reply and ask were redacted");
  assert.ok(!JSON.stringify(reads).includes(v), "reads were redacted");
  assert.match(JSON.stringify([calls, reads]), /REDACTED:MY_KEY/);
});

test("chat: linkId, askId and threadId must match their id formats", () => {
  const { sink } = recordingSink();
  for (const [k, bad] of [
    ["linkId", "not a link"],
    ["askId", "ask x y"],
    ["threadId", "th_NOTHEX"],
  ])
    assert.throws(() => chatPost({ tabId: "t1", text: "hi", [k]: bad }, sink), {
      code: "BAD_CHAT",
    });
  assert.deepEqual(
    chatPost({ tabId: "t1", text: "hi", linkId: "lnk_a", threadId: "th_0123456789ab" }, sink),
    { chatId: "c1" },
  );
});

test("the one-time sweep redacts stored chat in place, then never runs again", () => {
  const v = fakeValue();
  const root = makeTempDir("keys-sweep-");
  const p = studioPaths(root);
  mkdirSync(join(p.chatDir, "threads"), { recursive: true });
  writeFileSync(p.transcript, `${JSON.stringify({ kind: "message", text: `k ${v}` })}\n`);
  writeFileSync(p.messages, `${JSON.stringify({ chatId: "c1", text: v })}\nnot json ${v}\n`);
  const thread = join(p.chatDir, "threads", "th_0123456789ab.jsonl");
  writeFileSync(thread, `${JSON.stringify({ text: v })}\n`);
  assert.deepEqual(sweepChatHistory(root, knownOf(v)), { swept: true, changed: 3 });
  for (const f of [p.transcript, p.messages, thread]) {
    const text = readFileSync(f, "utf8");
    assert.ok(!text.includes(v), `${f} still carries the value`);
    assert.match(text, /REDACTED:MY_KEY/);
  }
  writeFileSync(p.transcript, `${JSON.stringify({ text: v })}\n`);
  assert.deepEqual(sweepChatHistory(root, knownOf(v)), { swept: false, changed: 0 });
});

test("stock settings deny Read(./.env) and Read(./.env.local); templates stay readable", () => {
  for (const rel of [
    ".claude/settings.json",
    ".playdreams/engines/web/settings.json",
    ".playdreams/profiles/art/settings.json",
  ]) {
    const s = JSON.parse(readFileSync(new URL(rel, REPO), "utf8"));
    const deny = s.permissions?.deny ?? [];
    for (const r of ["Read(./.env)", "Read(./.env.local)"])
      assert.ok(deny.includes(r), `${rel}: ${r}`);
    assert.ok(!deny.some((r) => /example/.test(r)), `${rel} never denies a template`);
  }
});

test("the publisher deny rule: absolute paths per system, merged into settings.local.json", () => {
  assert.equal(
    denyRuleFor("C:\\studio\\pub\\.env.publisher"),
    "Read(//c/studio/pub/.env.publisher)",
  );
  assert.equal(denyRuleFor("/srv/studio/.env.publisher"), "Read(//srv/studio/.env.publisher)");
  assert.equal(denyRuleFor("\\\\server\\share\\.env.publisher"), null);
  const root = makeTempDir("keys-deny-");
  mkdirSync(join(root, ".claude"));
  const file = join(root, ".claude", "settings.local.json");
  writeFileSync(file, JSON.stringify({ env: { A: "1" }, permissions: { allow: ["X"] } }));
  const rule = denyRuleFor("/srv/studio/.env.publisher");
  assert.deepEqual(addDenyRule(root, rule), { ok: true, changed: true });
  assert.deepEqual(addDenyRule(root, rule), { ok: true, changed: false });
  const s = JSON.parse(readFileSync(file, "utf8"));
  assert.deepEqual(s, { env: { A: "1" }, permissions: { allow: ["X"], deny: [rule] } });
  writeFileSync(file, "{ broken");
  assert.equal(addDenyRule(root, rule).ok, false);
  assert.equal(readFileSync(file, "utf8"), "{ broken", "an unreadable file is left alone");
});

test("a recursive Grep whose glob reaches .env or the publisher file is denied", () => {
  const cwd = makeTempDir("keys-grep-");
  for (const glob of [".env*", "*", "*.*", "{.env,x}", "**/.env.local", "*.publisher"])
    assert.equal(
      secretReads({ tool_name: "Grep", cwd, tool_input: { pattern: "x", glob } }).block,
      true,
      glob,
    );
  for (const glob of ["*.ts", "*.json", "*.mjs", ".env.example", "!.env"])
    assert.equal(globMayMatchSecret(glob), false, glob);
  assert.equal(globMayMatchSecret("studio.*", ["studio.keys"]), true, "the publisher basename");
  // A plain recursive Grep skips hidden, git-ignored files: allowed (the deny rules cover the rest).
  assert.equal(secretReads({ tool_name: "Grep", cwd, tool_input: { pattern: "x" } }).block, false);
});

test("both read hooks fail CLOSED on an internal error for secret-ish input", () => {
  const boom = () => {
    throw new Error("internal");
  };
  const cwd = makeTempDir("keys-failclosed-");
  const read = (file_path) => ({ tool_name: "Read", cwd, tool_input: { file_path } });
  assert.equal(secretReads(read(".env"), { guard: boom }).block, true);
  assert.equal(secretReads(read("/srv/s/.env.publisher"), { guard: boom }).block, true);
  assert.equal(
    secretReads(
      { tool_name: "Grep", cwd, tool_input: { pattern: "x", glob: "*.ts" } },
      { guard: boom },
    ).block,
    true,
  );
  assert.equal(secretReads(read("src/app.ts"), { guard: boom }).block, false);
  const bash = (command) => ({ tool_name: "Bash", cwd, tool_input: { command } });
  assert.equal(studioGate(read("x/sprite-studio/session-token"), { matchers: boom }).block, true);
  assert.equal(studioGate(bash("curl http://127.0.0.1:1/api/x"), { matchers: boom }).block, true);
  assert.equal(studioGate(read("src/app.ts"), { matchers: boom }).block, false);
});
