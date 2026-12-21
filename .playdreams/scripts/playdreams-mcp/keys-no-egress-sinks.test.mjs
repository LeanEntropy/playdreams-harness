// Keys canary sweep, the sinks half (studio Keys plan §6 steps 1, 4–7; keys-no-egress.test.mjs holds
// the route, markup and capture half). Random canaries per run in every env layer (project .env,
// .env.local, a linked publisher file whose own PATH carries a canary, the OS snapshot, the PD key
// file) and a detected path. Then every tool through registry.call (with canaries injected into a
// success and a failure), the chat sink (post, reply, ask, read, history, a pre-upgrade record and
// the sweep), the env diagnostics, the read hooks and every file under .playdreams/var/ are searched
// for any canary and its 4-character tail. Fake values only; no allowlist can satisfy it.
import assert from "node:assert/strict";
import { randomBytes, randomInt } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { decide as secretReads } from "../../hooks/block-secret-reads.mjs";
import { decide as studioGate } from "../../hooks/studio-secret-gate.mjs";
import { missingKeyMessage } from "../lib/env-keys.mjs";
import { createKnownValues, forgetDetected, rememberDetected } from "../lib/env-known-values.mjs";
import { resolveEnv } from "../lib/env-layers.mjs";
import { makeTempDir } from "../lib/test-tmp.mjs";
import { invoke, toolsFor } from "./action-registry.mjs";
import { ENV_ROUTE } from "./approvals.mjs";
import { createChatFiles } from "./chat-files.mjs";
import { chatPost, linkChatOp } from "./chat-routes.mjs";
import { createChatStore } from "./chat-store.mjs";
import { chatTools } from "./chat-tools.mjs";
import { guardChatSink, sweepChatHistory } from "./chat-value-guard.mjs";
import { createLinkHub } from "./link-hub.mjs";
import { pdTools } from "./pd-tools.mjs";
import { studioPaths } from "./studio-paths.mjs";
import { createRegistry } from "./tool-registry.mjs";

const UP = "GHIJKLMNOPQRSTUVWXYZ";
const LO = "ghijklmnopqrstuvwxyz";
const pick = (s) => s[randomInt(s.length)];
const tail = () => `${pick(UP)}${pick(LO)}${pick(UP)}${pick(LO)}`;
const canary = () => `pdcanary_${randomBytes(16).toString("hex")}${tail()}`;
const C = {
  secret: canary(),
  custom: canary(),
  publisherKey: canary(),
  alias: canary(),
  path: canary(),
  local: canary(),
  os: canary(),
  pubDir: canary(),
  detected: canary(),
  pd: `pdk_${randomBytes(19).toString("hex")}${tail()}x`,
};
const ALL = Object.values(C);
const TAILS = ALL.map((c) => c.slice(-4));
const PATH_CTX = { platform: process.platform, home: "/no-such-home-dir", osEnv: {} };

function assertClean(text, where) {
  const s = String(text);
  for (const c of ALL) assert.ok(!s.includes(c), `${where} carries a canary`);
  for (const t of TAILS) assert.ok(!s.includes(t), `${where} carries a canary tail`);
}

function project() {
  const root = makeTempDir("keys-sinks-");
  const pubDir = join(makeTempDir("keys-sinks-pub-"), C.pubDir);
  mkdirSync(pubDir, { recursive: true });
  const pub = join(pubDir, ".env.publisher");
  writeFileSync(pub, `GEMINI_API_KEY=${C.publisherKey}\n`, { mode: 0o600 });
  mkdirSync(join(root, ".playdreams", "var", "state"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), "{}\n");
  const lines = [
    `PUBLISHER_ENV_FILE=${pub}`,
    `OPENAI_API_KEY=${C.secret}`,
    `MY_CUSTOM_PARAM=${C.custom}`,
    `RUNCOMFY_API_KEY=${C.alias}`,
    `GODOT_BIN=C:/${C.path}/godot.exe`,
  ];
  writeFileSync(join(root, ".env"), `${lines.join("\n")}\n`);
  writeFileSync(join(root, ".env.local"), `FIGMA_PAT=${C.local}\n`);
  const keyFile = join(makeTempDir("keys-sinks-key-"), "pd-key.json");
  writeFileSync(keyFile, JSON.stringify({ key: C.pd }));
  const osEnv = { TELEGRAM_BOT_TOKEN: C.os };
  const known = createKnownValues({ root, osEnv, keyFile, pathCtx: PATH_CTX });
  return { root, pub, osEnv, known };
}

function walk(dir) {
  let out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    out = statSync(p).isDirectory() ? out.concat(walk(p)) : out.concat(p);
  }
  return out;
}

const fakeHub = () => ({
  focusedTab: () => null,
  hasTab: () => false,
  sendTo: () => 0,
  broadcast: () => {},
  requestState: async () => ({ tabs: [] }),
});

const CONFIGS = [
  {},
  { engine: "godot", installProfile: "full" },
  { engine: "unity", installProfile: "full" },
  { engine: "web" },
  { installProfile: "art" },
];

test("every tool through registry.call, under each group config: no canary, tail or path", async () => {
  const { root, pub, osEnv, known } = project();
  const detectedPath = `/opt/${C.detected}/blender`;
  rememberDetected({ BLENDER_BIN: [{ path: detectedPath, source: "Steam" }] });
  const deps = {
    studio: { repoRoot: root, cfg: {} },
    env: { ...osEnv },
    envSnapshot: osEnv,
    hub: fakeHub(),
    ctx: { port: 9, token: "t".repeat(64), pageKey: "k".repeat(64) },
    bootstrap: { issue: () => "code" },
    opener: () => {},
  };
  const forward = (name, args, meta) => invoke(name, args, { via: "mcp", ...meta }, { deps });
  const registry = createRegistry({ config: {}, redact: known.redact });
  for (const t of toolsFor({ forward, git: false })) registry.register(t);
  for (const t of pdTools({ env: { ...osEnv } })) registry.register(t);
  // Each value as it sits in its layer: a path canary is a segment of the whole path value.
  const segments = [C.path, C.pubDir, C.detected];
  const values = ALL.filter((c) => !segments.includes(c));
  const leak = [...values, `C:/${C.path}/godot.exe`, pub, detectedPath, JSON.stringify(pub)].join(
    " ",
  );
  registry.register({ name: "pd_canary_ok", handler: () => ({ text: leak, nested: [leak] }) });
  registry.register({
    name: "pd_canary_fail",
    handler: () => {
      throw new Error(`failed near ${leak}`);
    },
  });
  const logs = [];
  const answers = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => {
    throw new Error("offline sweep");
  };
  try {
    for (const config of CONFIGS) {
      registry.setConfig(config);
      const names = registry.list().map((t) => t.name);
      const full = config === CONFIGS[0];
      for (const name of full ? names : ["pd_canary_ok", "pd_canary_fail", "pd_status"]) {
        const run = registry.call(name, {}, { log: (l) => logs.push(l) });
        const timeout = new Promise((r) => setTimeout(() => r("timeout"), 5000).unref());
        answers.push([name, JSON.stringify(await Promise.race([run, timeout]))]);
      }
    }
  } finally {
    globalThis.fetch = realFetch;
    forgetDetected();
  }
  assert.ok(answers.length > 25, "the sweep reached the tool list");
  for (const [name, text] of answers) assertClean(text, name);
  assert.match(answers.find(([n]) => n === "pd_canary_ok")[1], /REDACTED:OPENAI_API_KEY/);
  assertClean(logs.join("\n"), "the registry log");
  for (const f of walk(join(root, ".playdreams", "var"))) assertClean(readFileSync(f), f);
});

test("chat: post refused, reply / ask / read / history redacted, old records swept", async () => {
  const { root, known } = project();
  const p = studioPaths(root);
  mkdirSync(p.chatDir, { recursive: true });
  const old = { kind: "message", chatId: "chat_old", tabId: "t1", text: `old ${C.secret}` };
  writeFileSync(p.transcript, `${JSON.stringify(old)}\n`);
  writeFileSync(p.messages, `${JSON.stringify({ ...old, state: "answered" })}\n`);
  sweepChatHistory(root, known);
  const hub = createLinkHub({ onChange: () => {} });
  const files = createChatFiles(root);
  const raw = createChatStore({ hub, hostLinkId: "lnk_host", files, isAlive: () => true });
  const store = guardChatSink(raw, known);
  hub.register({ linkId: "lnk_a", pid: 100, client: "claude-code", channel: false });
  for (const secretOk of [false, true])
    assert.throws(() => chatPost({ tabId: "t1", text: `key ${C.custom}`, secretOk }, store), {
      code: "KEY_VALUE",
    });
  const { chatId } = chatPost({ tabId: "t1", text: "make it pop", linkId: "lnk_a" }, store);
  const registry = createRegistry({ config: {}, redact: known.redact });
  const runtime = { chat: async (op, body) => linkChatOp("lnk_a", op, body, store) };
  for (const t of chatTools({ runtime })) registry.register(t);
  const out = [JSON.stringify(await registry.call("chat_read", {}))];
  out.push(
    JSON.stringify(linkChatOp("lnk_a", "reply", { chatId, text: `here ${C.local}` }, store)),
  );
  const { chatId: c2 } = chatPost({ tabId: "t1", text: "and again", linkId: "lnk_a" }, store);
  linkChatOp("lnk_a", "read", {}, store);
  const opts = [`${C.alias}`, { deep: C.pd }];
  out.push(
    JSON.stringify(
      linkChatOp("lnk_a", "ask", { chatId: c2, question: C.os, options: opts.map(String) }, store),
    ),
  );
  out.push(JSON.stringify(store.history()), JSON.stringify(store.get(chatId)));
  for (const t of out) assertClean(t, "a chat answer");
  for (const f of walk(p.chatDir)) assertClean(readFileSync(f), f);
});

test("env diagnostics name the publisher file by role, never its path", () => {
  const { root, pub } = project();
  assertClean(
    missingKeyMessage("OPENAI_API_KEY", { root, publisherFile: pub }),
    "missingKeyMessage",
  );
  const gone = join(makeTempDir("keys-sinks-gone-"), C.pubDir, ".env.publisher");
  writeFileSync(join(root, ".env"), `PUBLISHER_ENV_FILE=${gone}\n`);
  const warnings = [];
  let err;
  try {
    resolveEnv({ root, osEnv: {}, pathCtx: PATH_CTX, warn: (m) => warnings.push(m) });
  } catch (e) {
    err = e;
  }
  assert.equal(err?.code, "PUBLISHER_MISSING");
  assertClean(err.message, "the missing-publisher message");
  assertClean(warnings.join("\n"), "resolver warnings");
});

test("the read hooks deny .env, the publisher file, a reaching Grep glob and the Keys route", () => {
  const { root, pub } = project();
  const ask = (tool_name, tool_input, deps) => ({ tool_name, cwd: root, tool_input, deps });
  const cases = [
    ask("Bash", { command: "cat .env" }),
    ask("Read", { file_path: join(root, ".env.local") }),
    ask("Read", { file_path: pub }),
    ask("Grep", { pattern: "pdcanary", glob: ".env*" }),
  ];
  for (const c of cases) assert.equal(secretReads(c).block, true, JSON.stringify(c.tool_input));
  const curl = ask("Bash", { command: `curl http://127.0.0.1:9${ENV_ROUTE}` });
  assert.equal(studioGate(curl).block, true);
  const boom = () => {
    throw new Error("forced");
  };
  assert.equal(secretReads(ask("Read", { file_path: pub }), { guard: boom }).block, true);
  assert.equal(studioGate(curl, { matchers: boom }).block, true);
});
