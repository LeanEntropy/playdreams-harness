import assert from "node:assert/strict";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { makeCheckouts } from "../playdreams-mcp/studio-testkit.mjs";
import { HOST_NAME_RE, liveHostSync, pidAlive, studioHomeOf } from "./studio-host-live.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const DIR = ".playdreams/var/state/studio";
function project(files) {
  const root = makeTempDir("pd-host-live-");
  mkdirSync(join(root, DIR), { recursive: true });
  for (const [name, body] of Object.entries(files))
    writeFileSync(join(root, DIR, name), typeof body === "string" ? body : JSON.stringify(body));
  return root;
}
const rec = (pid, over = {}) => ({
  "host.json": { protocol: 2, nonce: "n1", pid, port: 1, ...over },
});

test("a protocol-2 host.json with a live pid is the live host", () => {
  assert.deepEqual(liveHostSync(project(rec(process.pid))), { nonce: "n1", pid: process.pid });
});

test("no dir, a dead pid, another protocol, no nonce or bad json is no host", () => {
  assert.equal(liveHostSync(makeTempDir("pd-host-live-")), null);
  assert.equal(liveHostSync(project(rec(4_000_000_001))), null);
  assert.equal(liveHostSync(project(rec(process.pid, { protocol: 1 }))), null);
  assert.equal(liveHostSync(project(rec(process.pid, { nonce: 7 }))), null);
  assert.equal(liveHostSync(project({ "host.json": "{ not json" })), null);
  const legacy = {
    "host.gen-2.lock": { generation: 2, pid: process.pid },
    "host.gen-2.json": { generation: 2, pid: process.pid, port: 1 },
  };
  assert.equal(liveHostSync(project(legacy)), null, "generation files are not a host");
});

test("one studio: a session rooted in any worktree sees the primary tree's host; a vanished one sees none", () => {
  const { main, wt1, wt2 } = makeCheckouts();
  mkdirSync(join(main, DIR), { recursive: true });
  writeFileSync(join(main, DIR, "host.json"), JSON.stringify(rec(process.pid)["host.json"]));
  for (const root of [main, wt1, wt2]) {
    assert.equal(studioHomeOf(root), main, root);
    assert.deepEqual(liveHostSync(root), { nonce: "n1", pid: process.pid }, root);
  }
  rmSync(wt2, { recursive: true, force: true });
  assert.equal(studioHomeOf(wt2), wt2, "a vanished worktree is its own (empty) root");
  assert.equal(liveHostSync(wt2), null, "no host, no throw");
});

test("pidAlive and the legacy name pattern", () => {
  assert.equal(pidAlive(process.pid), true);
  assert.equal(pidAlive(0), false);
  assert.equal(pidAlive("1"), false);
  assert.ok(HOST_NAME_RE.test("host.gen-12.json"));
  assert.ok(HOST_NAME_RE.test("host.gen-3.lock"));
  assert.ok(HOST_NAME_RE.test(".host.gen-3.ab12cd34.tmp"));
  assert.ok(!HOST_NAME_RE.test("host.gen-0.lock"));
  assert.ok(!HOST_NAME_RE.test("host.json"));
});

test("node builtins only", () => {
  const src = readFileSync(
    join(dirname(fileURLToPath(import.meta.url)), "studio-host-live.mjs"),
    "utf8",
  );
  for (const [, s] of src.matchAll(/from "([^"]+)"/g))
    assert.ok(s.startsWith("node:") && builtinModules.includes(s.slice(5)), s);
});
