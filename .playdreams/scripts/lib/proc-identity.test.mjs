// Process identity parsers per OS, the Linux checked signal (one synchronous call, no await between
// the identity read and the signal), and the Windows compare-and-kill script refusing a start-time
// mismatch against a real process.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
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

// The real script against real processes, with only the process LIST replaced: it names `child` as the
// root's descendant and gives it a creation time `early` units (100 ns) before the exact one.
async function killWithListedChild(t, early) {
  const start = () => {
    const c = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    t.after(() => c.kill());
    return c;
  };
  const root = start();
  const identity = await readIdentity(root.pid);
  const child = start();
  const exact = BigInt((await readIdentity(child.pid)).slice(4));
  const list = `function Get-CimInstance { [pscustomobject]@{ ProcessId=${child.pid}; ParentProcessId=${root.pid}; CreationDate=[DateTime]::FromFileTimeUtc(${exact - BigInt(early)}) } }; `;
  const exec = (file, args, opts) =>
    execFileSync(file, [...args.slice(0, -1), list + args.at(-1)], { windowsHide: true, ...opts });
  const word = winKillIfOurs({ pid: root.pid, identity }, { exec });
  return { word, child: pidAlive(child.pid), root: pidAlive(root.pid) };
}
const windowsOnly = { skip: process.platform !== "win32" && "Windows-only script" };

for (const early of [0, 9])
  test(
    `a descendant whose listed start time is cut off by ${early} units is killed`,
    windowsOnly,
    async (t) => {
      const r = await killWithListedChild(t, early);
      assert.deepEqual(r, { word: "signalled", child: false, root: false });
    },
  );

for (const early of [10, -1, 10_000_000])
  test(`a reused pid is spared: its start time is ${early} units off`, windowsOnly, async (t) => {
    const r = await killWithListedChild(t, early);
    assert.equal(r.child, true, "the stranger survives");
    assert.equal(r.root, false);
  });

test(
  "a tree that cannot be listed is reported as survivors, not as ended",
  windowsOnly,
  async (t) => {
    const root = spawn(process.execPath, ["-e", "setTimeout(()=>{},60000)"], {
      stdio: "ignore",
      windowsHide: true,
    });
    t.after(() => root.kill());
    const identity = await readIdentity(root.pid);
    const exec = (file, args, opts) =>
      execFileSync(file, [...args.slice(0, -1), `function Get-CimInstance {}; ${args.at(-1)}`], {
        windowsHide: true,
        ...opts,
      });
    assert.equal(winKillIfOurs({ pid: root.pid, identity }, { exec }), "survivors");
  },
);
