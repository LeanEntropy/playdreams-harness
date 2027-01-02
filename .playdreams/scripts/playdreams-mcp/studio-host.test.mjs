// The host record (host.json) and its helpers, protocol 2. The lock itself is
// studio-host-lock.test.mjs (real sockets); the lifecycle is link-client / studio-worker tests.
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { assertContained } from "../sprite-studio-ids.mjs";
import { studioRunRoot } from "../sprite-studio-paths.mjs";
import {
  hostUrl,
  nodeFs,
  PROTOCOL,
  readHostFile,
  removeHostFile,
  removeLegacyHostFiles,
  studioPaths,
  writeHostFile,
} from "./studio-host.mjs";
import { hostLockKey, hostLockPort } from "./studio-host-lock.mjs";
import { makeCheckouts, makeProject, memFs } from "./studio-testkit.mjs";

test("protocol 2: the generation election is gone", async () => {
  assert.equal(PROTOCOL, 2);
  const mod = await import("./studio-host.mjs");
  for (const gone of ["claim", "judge", "reclaim", "isSuperseded", "cleanupLower"])
    assert.equal(mod[gone], undefined, `${gone} still exported`);
});

test("host.json is written atomically with the protocol and read back", async () => {
  const mem = memFs();
  const steps = [];
  const fs = mem.view(async (op, p) => steps.push([op, p]));
  const dir = join("/p", "studio");
  await writeHostFile(dir, { nonce: "n1", url: hostUrl(4321), port: 4321, pid: 9 }, fs);
  const ops = steps.map(([op]) => op);
  assert.deepEqual(ops.slice(-2), ["write", "rename"], "temp file, then rename");
  assert.match(steps.at(-2)[1], /\.host\.[0-9a-f]{8}\.tmp$/);
  assert.equal(steps.at(-1)[1], steps.at(-2)[1], "the temp file is what is renamed");
  const rec = await readHostFile(dir, fs);
  assert.deepEqual(rec, {
    nonce: "n1",
    url: "http://127.0.0.1:4321/",
    port: 4321,
    pid: 9,
    protocol: 2,
  });
});

test("another protocol, no nonce, or bad json reads as no host", async () => {
  const mem = memFs();
  const fs = mem.view();
  const dir = join("/p", "studio");
  const put = (v) => mem.files.set(join(dir, "host.json"), v);
  put(JSON.stringify({ protocol: 1, nonce: "n", port: 1 }));
  assert.equal(await readHostFile(dir, fs), null);
  put(JSON.stringify({ protocol: 2, port: 1 }));
  assert.equal(await readHostFile(dir, fs), null);
  put("{ nope");
  assert.equal(await readHostFile(dir, fs), null);
  mem.files.clear();
  assert.equal(await readHostFile(dir, fs), null);
});

test("removeHostFile removes only this holder's record", async () => {
  const mem = memFs();
  const fs = mem.view();
  const dir = join("/p", "studio");
  await writeHostFile(dir, { nonce: "mine", port: 1 }, fs);
  await removeHostFile(dir, "theirs", fs);
  assert.ok(mem.files.has(join(dir, "host.json")), "another nonce leaves it");
  await removeHostFile(dir, "mine", fs);
  assert.ok(!mem.files.has(join(dir, "host.json")));
});

test("removeLegacyHostFiles drops only host.gen-* files (real fs)", async () => {
  const root = makeProject();
  const dir = studioPaths(root).dir;
  mkdirSync(dir, { recursive: true });
  for (const n of ["host.gen-1.lock", "host.gen-2.json", ".host.gen-2.0a1b2c3d.tmp", "host.json"])
    writeFileSync(join(dir, n), "{}");
  mkdirSync(join(dir, "chat"));
  await removeLegacyHostFiles(dir, nodeFs);
  assert.deepEqual(readdirSync(dir).sort(), ["chat", "host.json"]);
  await removeLegacyHostFiles(join(root, "missing"), nodeFs); // a missing dir is fine
});

test("all studio paths are inside the project", () => {
  const root = makeProject();
  const p = studioPaths(root);
  const values = Object.values(p).filter((v) => typeof v === "string" && v !== p.home);
  assert.equal(p.home, root);
  assert.ok(values.length >= 8, `studioPaths returned ${values.length} paths`);
  for (const v of values) assertContained(root, v);
  for (const v of values)
    assert.ok(v.replaceAll("\\", "/").includes("/.playdreams/var/"), `${v} is under var/`);
});

test("writeHostFile retries a Windows EPERM rename (a reader has host.json open)", async () => {
  let fails = 2;
  const written = new Map();
  const fs = {
    async mkdir() {},
    async writeFile(p, s) {
      written.set(p, s);
    },
    async rename(from, to) {
      if (fails-- > 0) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      written.set(to, written.get(from));
      written.delete(from);
    },
  };
  await writeHostFile("/d", { nonce: "n" }, fs);
  assert.match(written.get(join("/d", "host.json")), /"nonce":"n"/);
  fails = 99;
  await assert.rejects(writeHostFile("/d", { nonce: "n" }, fs), /EPERM/, "gives up eventually");
});

test("the lock port: in 20000-31999, stable per key, overridden by lock-port", () => {
  const { main, wt1 } = makeCheckouts();
  const key = hostLockKey(studioRunRoot(wt1, { shared: true }));
  const port = hostLockPort(key);
  assert.ok(port >= 20000 && port < 32000);
  assert.equal(hostLockPort(key), port);
  assert.equal(
    key,
    join(studioRunRoot(main, { shared: true }), ".playdreams", "var", "state", "studio"),
  );
  mkdirSync(key, { recursive: true });
  writeFileSync(join(key, "lock-port"), "45123\n");
  assert.equal(hostLockPort(key), 45123);
  writeFileSync(join(key, "lock-port"), "80");
  assert.equal(hostLockPort(key), port, "a privileged or junk port is ignored");
});
