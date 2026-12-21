// Owned-process leases: an observed exit writes no lease; a reused pid (different identity) is
// not-ours and survives close; an unreadable identity is unverifiable and never killed; a corrupt
// lease file is skipped; and a real sleeper pair on this platform — one leased, one a stranger
// behind a tampered lease — loses only the leased one.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pidAlive, readIdentity } from "./proc-identity.mjs";
import {
  captureLease,
  checkLease,
  closeOwned,
  LEASES_REL,
  leasePath,
  listLeases,
  readLeases,
  writeLease,
} from "./proc-lease.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const sleeper = () =>
  spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
const waitGone = async (pid, ms = 10_000) => {
  for (const until = Date.now() + ms; Date.now() < until; )
    if (!pidAlive(pid)) return true;
    else await new Promise((r) => setTimeout(r, 100));
  return !pidAlive(pid);
};

test("a child that exits before capture writes no lease", async () => {
  const root = makeTempDir("lease-");
  const child = spawn(process.execPath, ["-e", ""], { stdio: "ignore", windowsHide: true });
  await once(child, "exit");
  const r = await captureLease(child, { root, kind: "t", id: "early" });
  assert.deepEqual(r, { written: false, reason: "exited" });
  assert.equal(existsSync(leasePath(root, "t", "early")), false);
});

test("an exit observed while the identity is being read writes no lease", async () => {
  const root = makeTempDir("lease-");
  const child = sleeper();
  const readIdentityFn = async () => {
    child.kill();
    await once(child, "exit");
    return "win:1";
  };
  const r = await captureLease(child, { root, kind: "t", id: "racy", readIdentityFn });
  assert.equal(r.written, false);
  assert.equal(existsSync(leasePath(root, "t", "racy")), false);
});

test("a lease the launcher sees exit is spent (removed)", async () => {
  const root = makeTempDir("lease-");
  const child = sleeper();
  const r = await captureLease(child, { root, kind: "t", id: "spent" });
  assert.equal(r.written, true);
  assert.equal(existsSync(leasePath(root, "t", "spent")), true);
  child.kill();
  await once(child, "exit");
  assert.equal(existsSync(leasePath(root, "t", "spent")), false);
});

test("pid reuse: a live pid with a different identity is not-ours and survives close", async (t) => {
  const root = makeTempDir("lease-");
  const stranger = sleeper();
  t.after(() => stranger.kill());
  const real = await readIdentity(stranger.pid);
  assert.ok(real, "this platform can read an identity");
  writeLease(root, { v: 1, kind: "t", id: "reused", pid: stranger.pid, identity: `${real}0` });
  const lease = readLeases(root).leases[0];
  assert.equal(checkLease(lease), "not-ours");
  const { results } = await closeOwned(root, { kind: "t" });
  assert.equal(results[0].verdict, "not-ours");
  assert.equal(results[0].killed, false);
  assert.equal(pidAlive(stranger.pid), true, "the stranger is never killed");
  assert.equal(existsSync(leasePath(root, "t", "reused")), false, "the stale lease is dropped");
});

test("unreadable identity is unverifiable: reported, never killed, lease kept", async (t) => {
  const root = makeTempDir("lease-");
  const child = sleeper();
  t.after(() => child.kill());
  const r = await captureLease(child, {
    root,
    kind: "t",
    id: "blind",
    readIdentityFn: async () => null,
  });
  assert.equal(r.written, true);
  assert.equal(r.lease.identity, null);
  assert.equal(listLeases(root).leases[0].verdict, "unverifiable");
  const { results } = await closeOwned(root);
  assert.equal(results[0].verdict, "unverifiable");
  assert.equal(pidAlive(child.pid), true);
  assert.equal(existsSync(leasePath(root, "t", "blind")), true);
});

test("a corrupt or foreign lease file is skipped and named", async () => {
  const root = makeTempDir("lease-");
  const dir = join(root, LEASES_REL, "t");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "bad.json"), "{not json");
  writeFileSync(join(dir, "liar.json"), JSON.stringify({ kind: "t", id: "other", pid: 5 }));
  const { leases, skipped } = readLeases(root);
  assert.deepEqual(leases, []);
  assert.equal(skipped.length, 2);
  const closed = await closeOwned(root);
  assert.deepEqual(closed.results, []);
  assert.equal(closed.skipped.length, 2);
});

test("real sleeper pair: close --owned-only kills the leased one, spares the stranger", async (t) => {
  const root = makeTempDir("lease-");
  const ours = sleeper();
  const theirs = sleeper();
  t.after(() => {
    ours.kill();
    theirs.kill();
  });
  const r = await captureLease(ours, { root, kind: "pair", id: "ours" });
  assert.equal(r.written, true);
  assert.ok(r.lease.identity, "a real identity was captured");
  const real = await readIdentity(theirs.pid);
  writeLease(root, { v: 1, kind: "pair", id: "theirs", pid: theirs.pid, identity: `${real}9` });
  assert.equal(checkLease(r.lease), "owned");
  const { results } = await closeOwned(root, { kind: "pair", graceMs: 2_000 });
  const by = Object.fromEntries(results.map((x) => [x.id, x]));
  assert.equal(by.ours.verdict, "owned");
  assert.equal(by.ours.killed, true);
  assert.equal(by.theirs.verdict, "not-ours");
  assert.equal(await waitGone(ours.pid), true, "the owned sleeper is gone");
  assert.equal(pidAlive(theirs.pid), true, "the stranger survives");
});

test("the CLI refuses close without --owned-only", async () => {
  const { main } = await import("../proc-lease.mjs");
  const errs = [];
  const io = { root: makeTempDir("lease-"), out: () => {}, err: (m) => errs.push(m) };
  assert.equal(await main(["close"], io), 2);
  assert.match(errs.join("\n"), /--owned-only/);
});
