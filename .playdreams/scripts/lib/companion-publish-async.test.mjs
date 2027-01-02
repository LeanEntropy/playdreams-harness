// The bounded, async Companion publish. No network and no wrangler: uploads go through an injected
// `run`, and the tree-kill tests spawn plain node children.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  publishLine,
  publishSiteAsync,
  runBounded,
  startBackgroundPublish,
  uploadResult,
  wranglerPutArgs,
} from "./companion-publish-async.mjs";
import { makeTempDir } from "./test-tmp.mjs";

const T = { timeout: 30_000 };
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === "EPERM";
  }
};
const until = async (pred, ms = 10_000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return pred();
};
const nodeSpawn = (script) => (_cmd, _args, opts) =>
  spawn(process.execPath, ["-e", script], { ...opts, windowsHide: true });
// The Windows hazard, in miniature: a wrapper whose child inherits its stdout/stderr pipes.
const WRAPPER = `const c=require('node:child_process').spawn(process.execPath,['-e','setInterval(()=>{},1e9)'],{stdio:'inherit'});c.unref();console.log('GRAND '+c.pid);`;

function siteFixture(n) {
  const root = makeTempDir("companion-pub-async-");
  const dir = join(root, "docs", "companion");
  mkdirSync(dir, { recursive: true });
  for (let i = 0; i < n; i++) writeFileSync(join(dir, `p${i}.html`), "<p>x</p>");
  return { root, dir };
}

test("runBounded: a normal exit resolves with status and output", T, async () => {
  const r = await runBounded("x", [], {
    spawnImpl: nodeSpawn("console.log('hi');process.exit(3)"),
  });
  assert.equal(r.status, 3);
  assert.equal(r.timedOut, false);
  assert.match(r.stdout, /hi/);
});

test("runBounded: a hung child past its timeout has its WHOLE tree killed", T, async (t) => {
  let grand = 0;
  t.after(() => grand && alive(grand) && process.kill(grand));
  const t0 = Date.now();
  const r = await runBounded("x", [], {
    timeoutMs: 1500,
    spawnImpl: nodeSpawn(`${WRAPPER}setInterval(()=>{},1e9);`),
  });
  grand = Number(/GRAND (\d+)/.exec(r.stdout)?.[1] ?? 0);
  assert.equal(r.timedOut, true);
  assert.equal(r.error.code, "ETIMEDOUT");
  assert.ok(Date.now() - t0 < 15_000, "bounded by the timeout, not by the child");
  assert.ok(grand > 0, "the grandchild reported its pid");
  assert.ok(await until(() => !alive(grand)), "the grandchild holding the pipes is killed too");
});

test("runBounded: settles on exit even while a grandchild still holds the pipes", T, async (t) => {
  let grand = 0;
  t.after(() => grand && alive(grand) && process.kill(grand));
  const t0 = Date.now();
  const r = await runBounded("x", [], { timeoutMs: 20_000, spawnImpl: nodeSpawn(WRAPPER) });
  grand = Number(/GRAND (\d+)/.exec(r.stdout)?.[1] ?? 0);
  assert.equal(r.status, 0);
  assert.equal(r.timedOut, false);
  assert.ok(Date.now() - t0 < 10_000, `waited ${Date.now() - t0} ms on a grandchild's pipes`);
});

test("runBounded: a spawn that throws (not on PATH) resolves with the error", T, async () => {
  const r = await runBounded("x", [], {
    spawnImpl: () => {
      throw Object.assign(new Error("nope"), { code: "ENOENT" });
    },
  });
  assert.equal(uploadResult(r).ok, false);
  assert.match(uploadResult(r).message, /wrangler not found/);
});

test("wranglerPutArgs: builds the argv, refuses flag-shaped values", () => {
  assert.deepEqual(wranglerPutArgs({ absPath: "/a.png", key: "s/a.png" }).args, [
    "r2",
    "object",
    "put",
    "companion-sites/s/a.png",
    "--file",
    "/a.png",
    "--remote",
  ]);
  assert.match(wranglerPutArgs({ absPath: "-rf", key: "s/a" }).refused, /unsafe absPath/);
});

test(
  "publishSiteAsync: uploads every file with a per-file timeout and reports progress",
  T,
  async () => {
    const { root, dir } = siteFixture(12);
    try {
      const calls = [];
      const lines = [];
      const pub = await publishSiteAsync({
        root,
        subdomain: "maj",
        companionDir: dir,
        env: {},
        fileTimeoutMs: 1234,
        log: (l) => lines.push(l),
        run: async (cmd, args, o) => {
          calls.push({ cmd, args, o });
          return { status: 0, stdout: "ok" };
        },
      });
      assert.equal(pub.ok, true);
      assert.equal(pub.total, 12);
      assert.equal(pub.uploaded, 12);
      assert.ok(calls.every((c) => c.cmd === "wrangler" && c.o.timeoutMs === 1234));
      assert.match(lines[0], /publish: 12 file\(s\)/);
      assert.match(lines.at(-1), /12\/12 done/);
      assert.match(publishLine(pub, "maj"), /published 12\/12/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);

test("publishSiteAsync: the overall deadline skips the rest and says so", T, async () => {
  const { root, dir } = siteFixture(5);
  try {
    let clock = 0;
    const pub = await publishSiteAsync({
      root,
      subdomain: "maj",
      companionDir: dir,
      env: {},
      concurrency: 1,
      totalTimeoutMs: 100,
      now: () => clock,
      run: async () => {
        clock += 60; // each upload eats 60 ms of the 100 ms budget
        return { status: 0 };
      },
    });
    assert.equal(pub.ok, false);
    assert.equal(pub.deadlineHit, true);
    assert.equal(pub.uploaded, 2);
    assert.match(pub.failed[0].message, /publish deadline/);
    assert.match(publishLine(pub, "maj"), /publish FAILED .*deadline.*local serving is unaffected/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("publishSiteAsync: a timed-out upload is a failure, never a throw", T, async () => {
  const { root, dir } = siteFixture(1);
  try {
    const pub = await publishSiteAsync({
      root,
      subdomain: "maj",
      companionDir: dir,
      env: {},
      run: async () => ({ status: null, timedOut: true, error: new Error("timed out after 60 s") }),
    });
    assert.equal(pub.ok, false);
    assert.match(pub.failed[0].message, /timed out/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("publishSiteAsync: no subdomain fails without running anything", T, async () => {
  const pub = await publishSiteAsync({
    subdomain: "",
    run: () => assert.fail("must not run"),
  });
  assert.equal(pub.ok, false);
  assert.match(pub.failed[0].message, /no subdomain/);
});

test("startBackgroundPublish: always ends with one line and never rejects", T, async () => {
  const { root, dir } = siteFixture(1);
  try {
    const out = {
      lines: [],
      log: (l) => out.lines.push(`L ${l}`),
      error: (l) => out.lines.push(`E ${l}`),
    };
    const pub = await startBackgroundPublish({
      root,
      subdomain: "maj",
      companionDir: dir,
      env: {},
      out,
      run: async () => ({ status: 1, stderr: "boom: not logged in" }),
    });
    assert.equal(pub.ok, false);
    assert.match(out.lines[0], /^L .*background — the server is already serving/);
    assert.match(out.lines.at(-1), /^E .*publish FAILED .*boom: not logged in/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
