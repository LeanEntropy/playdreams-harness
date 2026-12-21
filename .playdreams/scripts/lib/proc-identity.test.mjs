// Process identity parsers per OS, the Linux checked signal (one synchronous call, no await between
// the identity read and the signal), and the Windows compare-and-kill script refusing a start-time
// mismatch against a real process.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { test } from "node:test";
import {
  linuxIdentityFrom,
  pidAlive,
  posixSignalIfOurs,
  psIdentityFrom,
  readIdentity,
  winIdentityFrom,
  winKillIfOurs,
  winKillScript,
} from "./proc-identity.mjs";

const STAT = "4242 (node (x) y) S 1 4242 4242 0 -1 4194560 1 0 0 0 0 0 0 0 20 0 1 0 98765 1 1";
const BOOT = "0b5e1c2d-aaaa-bbbb-cccc-111122223333\n";

test("linux identity: boot id + start ticks, parsed past a comm with spaces and parens", () => {
  assert.equal(linuxIdentityFrom(BOOT, STAT), "linux:0b5e1c2d-aaaa-bbbb-cccc-111122223333:98765");
  assert.equal(linuxIdentityFrom("", STAT), null, "no boot id → unreadable");
  assert.equal(linuxIdentityFrom(BOOT, "garbage"), null);
});

test("windows identity: a UTC FILETIME line, else null", () => {
  assert.equal(winIdentityFrom("134095512345678901\r\n"), "win:134095512345678901");
  assert.equal(winIdentityFrom("Get-Process : Cannot find a process"), null);
  assert.equal(winIdentityFrom(""), null);
});

test("macOS identity: ps start time plus command, whitespace-normalised", () => {
  assert.equal(
    psIdentityFrom("Thu Dec  4 10:00:00 2026     node /x/server.js --port 1\n"),
    "ps:Thu Dec 4 10:00:00 2026|node /x/server.js --port 1",
  );
  assert.equal(psIdentityFrom(""), null, "no row → unreadable");
});

test("linux checked signal: identity read and signal run in ONE synchronous call", () => {
  const calls = [];
  const readFile = (p) => {
    calls.push(`read ${p}`);
    return p.endsWith("boot_id") ? BOOT : STAT;
  };
  const kill = (target, sig) => calls.push(`kill ${target} ${sig}`);
  const lease = { pid: 4242, identity: linuxIdentityFrom(BOOT, STAT), group: true };
  const r = posixSignalIfOurs(lease, "SIGTERM", { platform: "linux", readFile, kill });
  assert.equal(typeof r, "string", "a plain value, not a promise: nothing can await in between");
  assert.equal(r, "signalled");
  assert.deepEqual(calls, [
    "read /proc/sys/kernel/random/boot_id",
    "read /proc/4242/stat",
    "kill -4242 SIGTERM",
  ]);
});

test("linux checked signal: a reused pid (other start ticks) is not-ours and never signalled", () => {
  const kills = [];
  const r = posixSignalIfOurs(
    { pid: 4242, identity: "linux:0b5e1c2d-aaaa-bbbb-cccc-111122223333:11111" },
    "SIGTERM",
    {
      platform: "linux",
      readFile: (p) => (p.endsWith("boot_id") ? BOOT : STAT),
      kill: (...a) => kills.push(a),
    },
  );
  assert.equal(r, "not-ours");
  assert.deepEqual(kills, []);
});

test("checked signal: unreadable identity on either side is unverifiable, never signalled", () => {
  const kills = [];
  const kill = (_pid, sig) => {
    if (sig !== 0) kills.push(sig);
  };
  const unreadable = () => {
    throw Object.assign(new Error("EACCES"), { code: "EACCES" });
  };
  const now = posixSignalIfOurs({ pid: 4242, identity: "linux:b:1" }, "SIGTERM", {
    platform: "linux",
    readFile: unreadable,
    kill,
  });
  assert.equal(now, "unverifiable", "the live identity cannot be read");
  const recorded = posixSignalIfOurs({ pid: 4242, identity: null }, "SIGTERM", {
    platform: "linux",
    readFile: (p) => (p.endsWith("boot_id") ? BOOT : STAT),
    kill,
  });
  assert.equal(recorded, "unverifiable", "the lease never captured one");
  assert.deepEqual(kills, []);
});

test("macOS checked signal: one ps read, then the signal", () => {
  const calls = [];
  const out = "Thu Dec  4 10:00:00 2026 node srv.js\n";
  const r = posixSignalIfOurs({ pid: 77, identity: psIdentityFrom(out) }, "SIGTERM", {
    platform: "darwin",
    exec: (f, a) => {
      calls.push(`${f} ${a.join(" ")}`);
      return out;
    },
    kill: (t, s) => calls.push(`kill ${t} ${s}`),
  });
  assert.equal(r, "signalled");
  assert.deepEqual(calls, ["ps -o lstart= -o command= -p 77", "kill 77 SIGTERM"]);
});

test("the Windows script refuses malformed lease data before building a command line", () => {
  assert.throws(() => winKillScript(12, "1; Remove-Item x"), /bad lease identity/);
  assert.throws(() => winKillScript(-1, "1"), /bad lease identity/);
  assert.match(winKillScript(12, "134"), /if \(\$st -ne 134\) \{ 'not-ours'/);
});

test("the Windows script refuses a real process whose start time differs", async (t) => {
  if (process.platform !== "win32") return t.skip("Windows-only script");
  const child = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
    stdio: "ignore",
    windowsHide: true,
  });
  t.after(() => child.kill());
  const real = await readIdentity(child.pid);
  assert.match(real ?? "", /^win:\d+$/);
  const wrong = `win:${BigInt(real.slice(4)) - 10_000_000n}`;
  assert.equal(winKillIfOurs({ pid: child.pid, identity: wrong }), "not-ours");
  assert.equal(pidAlive(child.pid), true, "the stranger survives");
});
