// @policy-test
// The playdreams MCP server keeps every file it writes inside the project (plan Global constraints,
// "Project-only storage"), proven at RUNTIME: a full server cycle and a full-page capture with
// TEMP/TMP/TMPDIR on a sentinel leave it empty. The static side (no shipped module reaches for OS
// temp or the home dir) is the repo-wide ../no-out-of-project-storage.test.mjs, which scans every
// module in the server closure, the Godot bundle included.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fakeChrome } from "../lib/fake-cdp-chrome.mjs";
import { makeTempDir, spawnEnvForTests } from "../lib/test-tmp.mjs";
import { escapesDir } from "../lib/win-cmd.mjs";
import { encodePng } from "../png-codec.mjs";
import { createStudioApp } from "./studio-app.mjs";
import { studioPaths } from "./studio-paths.mjs";
import { ignoredStoreDeps, makeProject } from "./studio-testkit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

const replyLines = (out) =>
  out
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));

// One server cycle. Later tasks append chat and action steps here (Tasks 1.2, 1.3, 2.x).
const CYCLE = [
  {
    id: 1,
    method: "initialize",
    params: {
      protocolVersion: "2025-11-25",
      capabilities: {},
      clientInfo: { name: "claude-code" },
    },
  },
  { method: "notifications/initialized" },
  { id: 2, method: "tools/list" },
  { id: 3, method: "tools/call", params: { name: "pd_status", arguments: {} } },
];

// Task 1.2: the project is a git repo whose .gitignore covers the studio, so the cycle also runs
// the studio host: claim, worker start (Companion + Sprite Studio mount, link token mint), host
// file, own-link register and long-poll. The cycle ends only once pd_status reports the host.
// Each wait is a wall-clock deadline, not an attempt count: the server's boot alone (~1 s of module
// load when idle) runs several times longer when the release guard runs 15 files at once.
const WAIT_MS = 30_000;

test("runtime: a start, call and stop cycle leaves a TEMP/TMP/TMPDIR sentinel empty", async (t) => {
  let child = null;
  // A failed step must not leave the server holding this process open: that turns a failed wait
  // into a hang until the runner's --test-timeout.
  t.after(() => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
  });
  const sentinel = makeTempDir("pd-mcp-sentinel-");
  const root = makeTempDir("pd-mcp-proj-");
  mkdirSync(join(root, ".playdreams"), { recursive: true });
  writeFileSync(join(root, ".playdreams", "config.json"), JSON.stringify({ engine: "godot" }));
  writeFileSync(
    join(root, ".gitignore"),
    "**/.playdreams/var/state/\n**/.playdreams/var/jen/sprite-studio/\n",
  );
  assert.equal(spawnSync("git", ["init", "-q", root], { windowsHide: true }).status, 0);
  child = spawn(process.execPath, [join(HERE, "server.mjs")], {
    env: spawnEnvForTests({
      ...process.env,
      TEMP: sentinel,
      TMP: sentinel,
      TMPDIR: sentinel,
      HARNESS_PROJECT_DIR: root,
    }),
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  let out = "";
  child.stdout.on("data", (c) => {
    out += c;
  });
  child.stderr.resume();
  for (const m of CYCLE) child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...m })}\n`);
  const hostSeen = () =>
    out
      .split("\n")
      .filter(Boolean)
      .some((l) => JSON.parse(l).result?.structuredContent?.role === "host");
  const hostBy = Date.now() + WAIT_MS;
  for (let id = 1000; Date.now() < hostBy && !hostSeen(); id++) {
    const call = { jsonrpc: "2.0", id, method: "tools/call", params: { name: "pd_status" } };
    child.stdin.write(`${JSON.stringify(call)}\n`);
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(hostSeen(), `the studio host never came up: ${out.slice(-500)}`);
  // Task 1.3 chat step: POST /api/chat as the page → the message lands → chat_read claims it.
  const host = replyLines(out).find((r) => r.result?.structuredContent?.role === "host").result
    .structuredContent;
  const token = readFileSync(studioPaths(root).linkToken, "utf8").trim();
  const origin = `http://127.0.0.1:${host.port}`;
  const posted = await fetch(`${origin}/api/chat`, {
    method: "POST",
    headers: {
      "x-sprite-studio-token": token,
      origin,
      "content-type": "application/json",
      "x-pd-generation": String(host.generation),
    },
    body: JSON.stringify({ tabId: "tab_cycle", text: "cycle message" }),
  });
  assert.equal(posted.status, 200);
  const chatRead = () => {
    const call = { jsonrpc: "2.0", id: 2000, method: "tools/call", params: { name: "chat_read" } };
    child.stdin.write(`${JSON.stringify(call)}\n`);
  };
  chatRead();
  const readReply = () => replyLines(out).find((r) => r.id === 2000);
  for (const end = Date.now() + WAIT_MS; Date.now() < end && !readReply(); )
    await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(
    readReply()?.result?.structuredContent?.messages?.map((m) => m.text),
    ["cycle message"],
  );
  child.stdin.end();
  const code = await new Promise((r) => child.on("close", r));
  assert.equal(code, 0);
  const replies = out
    .split("\n")
    .filter(Boolean)
    .map((l) => JSON.parse(l));
  for (const m of CYCLE.filter((x) => x.id))
    assert.ok(
      replies.some((r) => r.id === m.id && !r.error),
      `no reply to ${m.method}: ${out}`,
    );
  assert.deepEqual(readdirSync(sentinel), []);
  // The chat message log (what survives a takeover) lives under studioPaths(root), in the project.
  const log = studioPaths(root).messages;
  assert.ok(!escapesDir(relative(root, log)), `messages.jsonl outside the project: ${log}`);
  assert.equal(
    relative(root, log).replaceAll("\\", "/"),
    ".playdreams/var/state/studio/chat/messages.jsonl",
  );
  assert.ok(existsSync(log), "the cycle's chat step wrote the message log");
  assert.match(readFileSync(log, "utf8"), /"chatId"/);
});

// Phase 3, the cycle's full-page-capture step: the one Chrome spawn on the test-tool paths. It runs
// in-process with a fake Chrome (never a real browser in tests) while TEMP/TMP/TMPDIR point at a
// sentinel: the profile lands in .playdreams/var/tmp/studio-chrome/, is gone after the capture, and
// nothing reaches the sentinel.
test("runtime: a full-page capture leaves the TEMP sentinel empty and removes its Chrome profile", async () => {
  const sentinel = makeTempDir("pd-mcp-sentinel-");
  const root = makeProject();
  const fake = fakeChrome({ png: encodePng({ width: 2, height: 2, data: new Uint8Array(16) }) });
  const saved = { TEMP: process.env.TEMP, TMP: process.env.TMP, TMPDIR: process.env.TMPDIR };
  Object.assign(process.env, { TEMP: sentinel, TMP: sentinel, TMPDIR: sentinel });
  let app;
  let r;
  try {
    app = await createStudioApp({
      root,
      generation: 1,
      hostLinkId: "lnk_host",
      storeDeps: ignoredStoreDeps,
      chrome: fake,
    });
    r = await app.invoke("studio_screenshot", { scope: "full" }, { via: "mcp" });
  } finally {
    await app?.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
  assert.equal(r.via, "chrome", JSON.stringify(r));
  assert.deepEqual(readdirSync(sentinel), []);
  assert.equal(fake.profiles.length, 1);
  assert.equal(
    relative(root, dirname(fake.profiles[0])).replaceAll("\\", "/"),
    ".playdreams/var/tmp/studio-chrome",
  );
  assert.ok(!existsSync(fake.profiles[0]), "the Chrome profile was removed");
  assert.ok(!escapesDir(relative(root, r.pngPath)), `screenshot outside the project: ${r.pngPath}`);
});
