// The lock's break rule: a lock is broken only after its expiry, whatever its content says, and
// two processes never both hold it. Split from sprite-studio-fs.test.mjs, which covers the
// ordinary acquire/release/fence paths and the atomic writers.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { makeTempDir, spawnEnvForTests } from "./lib/test-tmp.mjs";
import { acquireLock, LOCK_EXPIRY_MS, releaseLock } from "./sprite-studio-fs.mjs";

const lockIn = (prefix) => join(makeTempDir(prefix), "store.lock");
const age = (path, ms) => {
  const t = (Date.now() - ms) / 1000;
  utimesSync(path, t, t);
};
const code = (c, state) => (e) => e.code === c && e.lockState === state;

test("a lock whose owner has not written yet is NOT broken before its mtime expiry", () => {
  const lock = lockIn("ss-lock-unwritten-");
  writeFileSync(lock, ""); // the creator's `wx` landed; its owner record has not
  const logged = [];
  const opts = { pid: 99, waitMs: 0, log: (m) => logged.push(m) };
  assert.throws(() => acquireLock(lock, opts), code("LOCK_BUSY", "unwritten"));
  assert.equal(readFileSync(lock, "utf8"), "", "the creator's lock file is left exactly as it was");
  assert.deepEqual(logged, []);
  age(lock, LOCK_EXPIRY_MS + 5_000);
  const held = acquireLock(lock, opts);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /breaking stale lock.*unwritten/i);
  assert.equal(existsSync(`${lock}.break`), false, "the break guard does not outlive the break");
  assert.equal(releaseLock(held), "released");
});

test("a lock is broken only AFTER its expiry: at exactly the expiry it is still held", () => {
  const lock = lockIn("ss-lock-boundary-");
  const held = acquireLock(lock, { pid: 4242, now: () => 1_000 });
  assert.throws(
    () => acquireLock(lock, { pid: 99, waitMs: 0, now: () => 1_000 + LOCK_EXPIRY_MS }),
    code("LOCK_BUSY", "held"),
  );
  assert.equal(releaseLock(held), "released");
});

test("a corrupt lock is busy while young and broken once its mtime is past expiry", () => {
  for (const [text, state] of [
    ["{not json", "corrupt"],
    [JSON.stringify({ pid: 7 }), "corrupt"], // parses, but carries no start timestamp
  ]) {
    const lock = lockIn("ss-lock-corrupt-");
    writeFileSync(lock, text);
    const logged = [];
    const opts = { pid: 99, waitMs: 0, log: (m) => logged.push(m) };
    assert.throws(() => acquireLock(lock, opts), code("LOCK_BUSY", state), text);
    assert.equal(readFileSync(lock, "utf8"), text);
    age(lock, LOCK_EXPIRY_MS + 5_000);
    const held = acquireLock(lock, opts);
    assert.equal(logged.length, 1, text);
    assert.match(logged[0], new RegExp(`breaking stale lock.*${state}`, "i"));
    assert.equal(releaseLock(held), "released", text);
  }
});

test("a lock that cannot be examined is never broken, and says so distinctly", () => {
  const lock = lockIn("ss-lock-unverifiable-");
  const expired = JSON.stringify({ pid: 4242, at: 0 });
  writeFileSync(lock, expired);
  const logged = [];
  const stat = () => {
    throw Object.assign(new Error("denied"), { code: "EACCES" });
  };
  assert.throws(
    () => acquireLock(lock, { pid: 99, waitMs: 0, stat, log: (m) => logged.push(m) }),
    (e) => code("LOCK_UNVERIFIABLE", "unverifiable")(e) && /EACCES/.test(e.message),
  );
  assert.equal(readFileSync(lock, "utf8"), expired, "an unexaminable lock is not broken");
  assert.deepEqual(logged, []);
  // Something that is not a regular file is not a lock this module wrote, and no holder will ever
  // release it: refused at once rather than after the wait.
  const dirLock = lockIn("ss-lock-dir-");
  mkdirSync(dirLock);
  const started = Date.now();
  assert.throws(
    () => acquireLock(dirLock, { waitMs: 3_000 }),
    code("LOCK_UNVERIFIABLE", "unverifiable"),
  );
  assert.ok(Date.now() - started < 1_500, "not-a-file is refused without waiting");
  assert.equal(statSync(dirLock).isDirectory(), true);
});

test("a stat failure is polled until the wait runs out, so a transient one does not refuse", () => {
  const lock = lockIn("ss-lock-stat-transient-");
  writeFileSync(lock, JSON.stringify({ pid: 4242, at: 0 }));
  let calls = 0;
  const stat = (p, o) => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("busy"), { code: "EBUSY" });
    return statSync(p, o);
  };
  const held = acquireLock(lock, { pid: 99, waitMs: 2_000, stat, log: () => {} });
  assert.equal(releaseLock(held), "released");
});

test("a lock released between its stat and its read is ABSENT, not an unreadable busy lock", () => {
  const lock = lockIn("ss-lock-vanish-");
  const first = acquireLock(lock);
  const stat = (p, o) => {
    const st = statSync(p, o);
    if (p === lock) releaseLock(first); // the holder lets go in that window
    return st;
  };
  assert.equal(releaseLock(acquireLock(lock, { waitMs: 0, stat })), "released");
});

test("a break guard abandoned past the expiry is cleared and logged; a young one is respected", () => {
  const lock = lockIn("ss-lock-guard-");
  writeFileSync(lock, JSON.stringify({ pid: 1, at: 0 }));
  writeFileSync(`${lock}.break`, "");
  const logged = [];
  const opts = { pid: 99, waitMs: 0, log: (m) => logged.push(m) };
  assert.throws(() => acquireLock(lock, opts), code("LOCK_BUSY", "breaking"));
  assert.deepEqual(logged, []);
  age(`${lock}.break`, LOCK_EXPIRY_MS + 5_000);
  const held = acquireLock(lock, { ...opts, waitMs: 2_000 });
  assert.match(logged[0], /abandoned break guard/);
  assert.match(logged[1], /breaking stale lock/);
  assert.equal(releaseLock(held), "released");
});

test("a break guard that vanishes while being examined is not reported as a breaker inside", () => {
  const lock = lockIn("ss-lock-guard-vanish-");
  const guard = `${lock}.break`;
  writeFileSync(lock, JSON.stringify({ pid: 1, at: 0 }));
  writeFileSync(guard, "");
  const stat = (p, o) => {
    if (p === guard && existsSync(guard)) rmSync(guard); // the breaker inside finishes right then
    return statSync(p, o);
  };
  const held = acquireLock(lock, { pid: 99, waitMs: 0, stat, log: () => {} });
  assert.equal(releaseLock(held), "released");
});

// DETERMINISTIC INTERLEAVING, not timing: each test runs the second breaker INSIDE the first one's
// critical window through a seam, so the double hold is reproduced on every run, not by luck.
test("a second breaker inside the first one's break window does not also acquire", () => {
  const lock = lockIn("ss-lock-two-breakers-");
  writeFileSync(lock, JSON.stringify({ pid: 1, at: 0 }));
  let inner;
  const outer = acquireLock(lock, {
    pid: 111,
    log: () => {
      if (inner) return;
      try {
        inner = { held: acquireLock(lock, { pid: 222, waitMs: 50, log: () => {} }) };
      } catch (e) {
        inner = { error: e };
      }
    },
  });
  assert.equal(outer.owner, 111);
  assert.equal(inner.held, undefined, "the inner breaker must not hold the lock too");
  assert.ok(code("LOCK_BUSY", "breaking")(inner.error), "busy while another breaker is inside");
  assert.equal(JSON.parse(readFileSync(lock, "utf8")).token, outer.token);
  assert.equal(releaseLock(outer), "released");
});

test("a breaker re-verifies the file it judged stale, so it never deletes a newer holder's lock", () => {
  const lock = lockIn("ss-lock-identity-");
  writeFileSync(lock, JSON.stringify({ pid: 1, at: 0 }));
  let other;
  const onStale = () => {
    if (!other) other = acquireLock(lock, { pid: 222, log: () => {} }); // breaks it and holds
  };
  assert.throws(
    () => acquireLock(lock, { pid: 111, waitMs: 0, onStale, log: () => {} }),
    code("LOCK_BUSY", "held"),
  );
  assert.equal(other?.owner, 222);
  assert.equal(
    JSON.parse(readFileSync(lock, "utf8")).token,
    other.token,
    "the newer lock survives",
  );
  assert.equal(releaseLock(other), "released");
  assert.equal(existsSync(lock), false);
});

// Real processes on the real clock. It is a smoke check of the same property, not the proof of it:
// whether the two actually interleave is up to the scheduler. The seam tests above are the proof.
// A file handshake, not a wall-clock rendezvous, so a slow box cannot make it flake: both children
// report ready before GO, and the winner holds until the parent has BOTH verdicts in hand.
test("two processes breaking one expired lock: exactly one acquires", {
  timeout: 180_000,
}, async () => {
  const dir = makeTempDir("ss-lock-procs-");
  const lock = join(dir, "store.lock");
  writeFileSync(lock, JSON.stringify({ pid: 1, at: 0 }));
  const at = (name) => JSON.stringify(join(dir, name));
  const fsUrl = pathToFileURL(join(import.meta.dirname, "sprite-studio-fs.mjs")).href;
  const sleepUrl = pathToFileURL(join(import.meta.dirname, "lib", "memory-lock.mjs")).href;
  const child = (n) => `
    import { existsSync, writeFileSync } from "node:fs";
    import { acquireLock, releaseLock } from ${JSON.stringify(fsUrl)};
    import { sleepSync } from ${JSON.stringify(sleepUrl)};
    const until = (p) => {
      for (const end = Date.now() + 60_000; !existsSync(p); sleepSync(5))
        if (Date.now() > end) { console.log("HANDSHAKE-TIMEOUT"); process.exit(3); }
    };
    writeFileSync(${at(`ready-${n}`)}, "");
    until(${at("go")});
    let held;
    try {
      held = acquireLock(${JSON.stringify(lock)}, { waitMs: 0, log: () => {} });
      console.log("HELD");
    } catch (e) { console.log(e.code); process.exit(0); }
    until(${at("release")});
    console.log(releaseLock(held));`;
  const waitFor = async (check, what) => {
    for (const end = Date.now() + 60_000; !check(); await new Promise((r) => setTimeout(r, 10)))
      if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
  };
  const kids = [0, 1].map((n) => {
    const kid = { out: "", exited: false };
    kid.proc = spawn(process.execPath, ["--input-type=module", "-e", child(n)], {
      windowsHide: true,
      env: spawnEnvForTests(),
    });
    kid.proc.stdout.on("data", (d) => {
      kid.out += d;
    });
    kid.proc.on("exit", () => {
      kid.exited = true;
    });
    return kid;
  });
  const lines = (k) => k.out.split(/\r?\n/).filter(Boolean);
  try {
    await waitFor(
      () => existsSync(join(dir, "ready-0")) && existsSync(join(dir, "ready-1")),
      "ready",
    );
    writeFileSync(join(dir, "go"), "");
    await waitFor(() => kids.every((k) => lines(k).length > 0), "both verdicts");
    writeFileSync(join(dir, "release"), "");
    await waitFor(() => kids.every((k) => k.exited), "both exits");
  } finally {
    for (const k of kids) if (!k.exited) k.proc.kill();
  }
  const verdicts = kids.map((k) => lines(k)[0]).sort();
  assert.deepEqual(verdicts, ["HELD", "LOCK_BUSY"]);
  assert.equal(lines(kids.find((k) => lines(k)[0] === "HELD"))[1], "released");
});
