// smoke-child timeout kills the WHOLE process tree (Windows: taskkill /T; POSIX: process group), and
// the timeout verdict resolves only after the child has closed. A real node child spawns a
// long-sleeping node grandchild that inherits its stdout pipe; after the timeout the grandchild must
// be dead (with `child.kill()` alone it survives on Windows, and its pipe keeps `close` from firing).
import assert from "node:assert/strict";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { spawnSmokeChild, superviseChild } from "./smoke-child.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const PARENT = `
const { spawn } = require("node:child_process");
const { writeFileSync } = require("node:fs");
const g = spawn(process.execPath, ["-e", "setTimeout(() => {}, 120000)"], { windowsHide: true, stdio: "inherit" });
writeFileSync(process.argv[2], String(g.pid));
console.log("parent up");
setTimeout(() => {}, 120000);
`;

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};

async function waitFor(fn, ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return fn();
}

test("timeout kills the child's descendants and waits for close", async () => {
  const dir = makeTempDir("smoke-child-tree-");
  const script = join(dir, "parent.cjs");
  const pidFile = join(dir, "grandchild.pid");
  writeFileSync(script, PARENT);
  let gpid = null;
  try {
    const child = spawnSmokeChild(process.execPath, [script, pidFile], {
      stdio: ["ignore", "pipe", "pipe"],
    });
    let closedBeforeResolve = false;
    child.on("close", () => {
      closedBeforeResolve = true;
    });
    const p = superviseChild(child, { timeoutMs: 4000, onClose: () => ({ status: "closed" }) });
    assert.ok(await waitFor(() => existsSync(pidFile), 3500), "grandchild never started");
    gpid = Number(readFileSync(pidFile, "utf8"));
    assert.ok(alive(gpid), "grandchild should be running before the timeout");
    const r = await p;
    assert.equal(r.status, "timeout");
    assert.equal(closedBeforeResolve, true, "the timeout verdict must wait for the child's close");
    assert.ok(await waitFor(() => !alive(gpid), 3000), `grandchild ${gpid} survived the timeout`);
  } finally {
    if (gpid && alive(gpid)) process.kill(gpid);
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the tree is ended by Windows' own taskkill, by its full path", () => {
  const source = readFileSync(new URL("./smoke-child.mjs", import.meta.url), "utf8");
  assert.match(source, /systemTool\("taskkill"\)/);
  assert.doesNotMatch(source, /spawnCmd\("taskkill"/);
});
