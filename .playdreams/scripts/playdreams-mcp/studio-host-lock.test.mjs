// Strict single-instance host (plan "worktree-aware gallery" Task 2), on real loopback sockets with
// `shared: true`: launches from the primary tree and two worktrees meet one lock.
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer as httpServer, request } from "node:http";
import { createServer as netServer } from "node:net";
import { dirname } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { spawn } from "../lib/env-child.mjs";
import { spawnEnvForTests } from "../lib/test-tmp.mjs";
import { writeHostFile } from "./studio-host.mjs";
import {
  acquireHostLock,
  attachToHost,
  HostLockError,
  hostLockKey,
  hostLockPort,
  PROTOCOL,
  probeHostLock,
  probePort,
} from "./studio-host-lock.mjs";
import { homeOf, launch, launchAll, serveHolder } from "./studio-host-lock-testkit.mjs";
import { holderId } from "./studio-host-proof.mjs";
import { homePaths } from "./studio-paths.mjs";
import { makeCheckouts, waitFor } from "./studio-testkit.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

// A plain listener that records every request it gets (method, url, headers).
async function recorder(port = 0, answer = (_req, res) => res.end("{}")) {
  const seen = [];
  const server = httpServer((req, res) => {
    seen.push(JSON.stringify({ url: req.url, headers: req.headers }));
    answer(req, res);
  });
  await new Promise((ok) => server.listen(port, "127.0.0.1", ok));
  const close = () => new Promise((ok) => server.close(ok));
  return { seen, port: server.address().port, close };
}

const get = (url, token) =>
  new Promise((resolve, reject) => {
    const req = request(`${url}api`, { headers: { "x-sprite-studio-token": token } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on("error", reject);
    req.end();
  });

test("concurrent launches from Main and two worktrees: one host, two attach, one token", async () => {
  const { main, wt1, wt2 } = makeCheckouts();
  const hosts = [];
  try {
    const runs = await launchAll([main, wt1, wt2], hosts);
    assert.deepEqual(runs.map((r) => r.role).sort(), ["attached", "attached", "host"]);
    assert.equal(new Set(runs.map((r) => r.url)).size, 1, "every launch returns the host's URL");
    for (const r of runs) assert.equal(await get(r.url, r.token), 200, "authenticated request");
    // Later launches change nothing: the token file keeps its bytes and its mtime.
    const tokenFile = homePaths(homeOf(main)).linkToken;
    const before = { bytes: readFileSync(tokenFile, "utf8"), mtime: statSync(tokenFile).mtimeMs };
    const more = await launchAll([wt2, wt1], hosts);
    assert.deepEqual(
      more.map((r) => r.role),
      ["attached", "attached"],
    );
    assert.equal(readFileSync(tokenFile, "utf8"), before.bytes);
    assert.equal(statSync(tokenFile).mtimeMs, before.mtime);
    for (const r of more) assert.equal(await get(r.url, r.token), 200);
    for (const wt of [wt1, wt2])
      assert.deepEqual(readdirSync(wt), [".git"], "nothing in a worktree");
  } finally {
    for (const h of hosts) await h.close();
  }
});

test("the host process is killed: the port is free with no cleanup, and the next launch hosts", async () => {
  const { main, wt1 } = makeCheckouts();
  const home = homeOf(main);
  const lockUrl = new URL("./studio-host-lock.mjs", import.meta.url).href;
  const code = `const { acquireHostLock } = await import(${JSON.stringify(lockUrl)});
    const r = await acquireHostLock(process.argv[1]);
    process.stdout.write(r.held ? "held\\n" : "not\\n");
    setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ["--input-type=module", "-e", code, home], {
    env: spawnEnvForTests(process.env),
    cwd: HERE,
    windowsHide: true,
  });
  try {
    let out = "";
    child.stdout.on("data", (c) => {
      out += c;
    });
    await waitFor(() => out.includes("\n"), 10000, "child took the lock");
    assert.equal(out.trim(), "held");
    const holder = await probeHostLock(home);
    assert.ok(holder, "the child answers on the lock port");
    const busy = await acquireHostLock(homeOf(wt1));
    assert.equal(busy.held, false);
    assert.equal(busy.holder.id, holder.id);
  } finally {
    child.kill("SIGKILL");
  }
  await waitFor(async () => (await probeHostLock(home)) === null, 10000, "port freed by the OS");
  const next = await launch(wt1);
  try {
    assert.equal(next.role, "host");
  } finally {
    await next.close();
  }
});

test("an unrelated listener on the lock port is LOCK_PORT_FOREIGN and nothing is written", async () => {
  const { main } = makeCheckouts();
  const home = homeOf(main);
  const port = hostLockPort(hostLockKey(home));
  const before = readdirSync(main).sort();
  for (const answer of [null, "HTTP/1.1 400 Bad Request\r\n\r\n"]) {
    const other = netServer((s) => {
      s.on("error", () => {});
      if (answer) s.end(answer);
    });
    await new Promise((ok) => other.listen(port, "127.0.0.1", ok));
    try {
      await assert.rejects(
        acquireHostLock(home, { timeoutMs: 300 }),
        (e) =>
          e instanceof HostLockError &&
          e.code === "LOCK_PORT_FOREIGN" &&
          e.message.includes(String(port)) &&
          e.message.includes("lock-port"),
      );
    } finally {
      await new Promise((ok) => other.close(ok));
    }
  }
  assert.deepEqual(readdirSync(main).sort(), before, "nothing written");
});

test("the lock port answers the holder id, never the nonce; a stale nonce is never used", async () => {
  const { main, wt1 } = makeCheckouts();
  const home = homeOf(main);
  const lock = await acquireHostLock(home);
  const h = await serveHolder(home, lock);
  try {
    const answer = await probePort(lock.port);
    assert.equal(answer.holder.id, holderId(lock.nonce));
    assert.ok(!JSON.stringify(answer).includes(lock.nonce), "the raw nonce went over the wire");
    const r = await acquireHostLock(homeOf(wt1));
    await writeHostFile(homePaths(home).dir, { ...h.rec, nonce: "stale" });
    await assert.rejects(attachToHost(home, r.holder, { waitMs: 300 }), {
      code: "ATTACH_TIMEOUT",
    });
    await writeHostFile(homePaths(home).dir, h.rec);
    const a = await attachToHost(home, r.holder, { waitMs: 2000 });
    assert.equal(a.port, h.port);
    assert.equal(a.token, h.token);
  } finally {
    await h.close();
  }
});

test("a stale host.json with a dead pid is refused even when its endpoint proves itself", async () => {
  const { main, wt1 } = makeCheckouts();
  const home = homeOf(main);
  const lock = await acquireHostLock(home);
  const h = await serveHolder(home, lock);
  try {
    await writeHostFile(homePaths(home).dir, { ...h.rec, pid: 4_000_000_001 });
    const r = await acquireHostLock(homeOf(wt1));
    await assert.rejects(attachToHost(home, r.holder, { waitMs: 400 }), {
      code: "ATTACH_TIMEOUT",
    });
  } finally {
    await h.close();
  }
});

test("a squatter replaying the crashed host's id on both freed ports gets no token", async () => {
  const { main, wt1 } = makeCheckouts();
  const home = homeOf(main);
  const lock = await acquireHostLock(home);
  const h = await serveHolder(home, lock);
  // The host "crashes": both ports free, host.json and the token stay behind (its pid here is
  // this test process, so it reads as alive: the pid check alone cannot catch it).
  await h.stopHttp();
  await lock.release();
  const key = hostLockKey(home);
  const replay = `${JSON.stringify({ protocol: 2, key, id: holderId(h.rec.nonce) })}\n`;
  const lockSquat = netServer((s) => {
    s.on("error", () => {});
    s.end(replay);
  });
  await new Promise((ok) => lockSquat.listen(lock.port, "127.0.0.1", ok));
  const hello = (_req, res) =>
    res.end(JSON.stringify({ hostLinkId: "lnk_host", id: holderId(h.rec.nonce), mac: "0" }));
  let httpSquat;
  try {
    httpSquat = await recorder(h.port, hello);
    const r = await acquireHostLock(homeOf(wt1));
    assert.equal(r.held, false, "the replayed answer looks like a holder");
    await assert.rejects(attachToHost(home, r.holder, { waitMs: 600 }), {
      code: "ATTACH_TIMEOUT",
    });
    assert.ok(httpSquat.seen.length > 0, "the squatter was challenged");
    for (const req of httpSquat.seen) assert.ok(!req.includes(h.token), "the token leaked");
  } finally {
    await httpSquat?.close();
    await new Promise((ok) => lockSquat.close(ok));
  }
});

test("a foreign listener on host.port behind a genuine lock gets no token", async () => {
  const { main, wt1 } = makeCheckouts();
  const home = homeOf(main);
  const lock = await acquireHostLock(home);
  const h = await serveHolder(home, lock);
  const other = await recorder();
  try {
    await writeHostFile(homePaths(home).dir, { ...h.rec, port: other.port });
    const r = await acquireHostLock(homeOf(wt1));
    await assert.rejects(attachToHost(home, r.holder, { waitMs: 400 }), {
      code: "ATTACH_TIMEOUT",
    });
    assert.ok(other.seen.length > 0);
    for (const req of other.seen) assert.ok(!req.includes(h.token), "the token leaked");
  } finally {
    await other.close();
    await h.close();
  }
});

test("an attacher that finds no lock holder takes the lock itself", async () => {
  const { main, wt2 } = makeCheckouts();
  const first = await acquireHostLock(homeOf(main));
  const seen = await acquireHostLock(homeOf(wt2));
  assert.equal(seen.held, false);
  await first.release();
  const a = await attachToHost(homeOf(wt2), seen.holder, { waitMs: 3000, probeEveryMs: 20 });
  try {
    assert.ok(a.lock?.held, "the attacher became the holder");
    assert.notEqual(holderId(a.lock.nonce), seen.holder.id);
  } finally {
    await a.lock?.release();
  }
});

test("a holder that misses one probe window is still a holder, not LOCK_PORT_FOREIGN", async () => {
  const { main } = makeCheckouts();
  const home = homeOf(main);
  const key = hostLockKey(home);
  const port = hostLockPort(key);
  let hits = 0;
  const slow = netServer((s) => {
    s.on("error", () => {});
    if (hits++ === 0) return; // the first probe times out: a loaded box
    s.end(`${JSON.stringify({ protocol: PROTOCOL, key, id: "h1" })}\n`);
  });
  await new Promise((ok) => slow.listen(port, "127.0.0.1", ok));
  try {
    const r = await acquireHostLock(home, { timeoutMs: 300 });
    assert.equal(r.held, false);
    assert.equal(r.holder.id, "h1");
    assert.ok(hits >= 2, "probed again after the silent window");
  } finally {
    await new Promise((ok) => slow.close(ok));
  }
});
