import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { hashContent } from "./install-into.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { POST_STEPS } from "./lib/update-post-steps.mjs";
import { postStepsPending, runInstalledPostSteps, STAMP_REL } from "./post-update.mjs";

const VERSION_REL = ".playdreams/harness-version.json";

function project({ version = { version: "2.0.0", commit: "c2" }, stamp } = {}) {
  const root = makeTempDir("post-update-");
  const put = (rel, obj) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof obj === "string" ? obj : JSON.stringify(obj));
  };
  if (version) put(VERSION_REL, version);
  if (stamp) put(STAMP_REL, stamp);
  return { root, put };
}
const readStamp = (root) => JSON.parse(readFileSync(join(root, STAMP_REL), "utf8"));
const recorder = () => {
  const calls = [];
  const run = (cmd, args, opts) => calls.push({ cmd, args, opts });
  return { calls, run };
};

test("no harness-version.json: nothing runs", async () => {
  const { root } = project({ version: null });
  const { calls, run } = recorder();
  const res = await runInstalledPostSteps({ root, run });
  assert.equal(res.ran, false);
  assert.equal(res.skipped, "no-version");
  assert.equal(calls.length, 0);
  assert.equal(existsSync(join(root, STAMP_REL)), false);
});

test("the run moves a legacy config engineVersion under its engine, once", async () => {
  const { root, put } = project();
  put(".playdreams/config.json", '{\n  "engine": "web",\n  "engineVersion": "4.7"\n}\n');
  await runInstalledPostSteps({ root, run: recorder().run });
  const text = readFileSync(join(root, ".playdreams/config.json"), "utf8");
  assert.equal(text, '{\n  "engine": "web",\n  "engineVersions": {}\n}\n');
  await runInstalledPostSteps({ root, run: recorder().run, force: true });
  assert.equal(readFileSync(join(root, ".playdreams/config.json"), "utf8"), text);
});

test("a legacy forward godot engineVersion 4.8 migrates under godot, unchanged", async () => {
  const { root, put } = project();
  put(".playdreams/config.json", '{\n  "engine": "godot",\n  "engineVersion": "4.8"\n}\n');
  await runInstalledPostSteps({ root, run: recorder().run });
  const cfg = JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8"));
  assert.deepEqual(cfg.engineVersions, { godot: "4.8" });
  assert.equal(cfg.engineVersion, undefined);
});

test("a successful stamp for the installed commit skips the steps", async () => {
  const { root } = project({ stamp: { commit: "c2", ok: true } });
  const { calls, run } = recorder();
  const res = await runInstalledPostSteps({ root, run });
  assert.deepEqual(res, { ran: false, ok: true, skipped: "already-ran" });
  assert.equal(calls.length, 0);
});

test("--force reruns past a matching stamp; a stale or failed stamp reruns without it", async () => {
  for (const [stamp, force] of [
    [{ commit: "c2", ok: true }, true],
    [{ commit: "c1", ok: true }, false],
    [{ commit: "c2", ok: false }, false],
  ]) {
    const { root } = project({ stamp });
    const { calls, run } = recorder();
    const res = await runInstalledPostSteps({ root, run, force });
    assert.equal(res.ran, true, JSON.stringify(stamp));
    assert.equal(calls.length, POST_STEPS.length);
  }
});

test("each step runs as node <step> in the root, marked PD_POST_STEPS_CHILD=1, and is stamped", async () => {
  const { root } = project();
  const { calls, run } = recorder();
  const res = await runInstalledPostSteps({ root, run });
  assert.deepEqual(res, { ran: true, ok: true });
  assert.deepEqual(
    calls.map((c) => [c.cmd, ...c.args]),
    POST_STEPS.map((a) => ["node", ...a]),
  );
  for (const c of calls) {
    assert.equal(c.opts.cwd, root);
    assert.equal(c.opts.env.PD_POST_STEPS_CHILD, "1");
  }
  const s = readStamp(root);
  assert.equal(s.version, "2.0.0");
  assert.equal(s.commit, "c2");
  assert.equal(s.ok, true);
  assert.ok(!Number.isNaN(Date.parse(s.at)));
  assert.deepEqual(s.touched, {}); // not a git repo: nothing provable
  assert.equal(postStepsPending(root).pending, false);
});

test("a failing step: every step still runs, one line names the commands, stamp ok:false", async () => {
  const { root } = project();
  const calls = [];
  const warned = [];
  const res = await runInstalledPostSteps({
    root,
    run: (_cmd, args) => {
      calls.push(args);
      if (calls.length === 1) throw new Error("boom");
    },
    warn: (l) => warned.push(l),
  });
  assert.deepEqual(res, { ran: true, ok: false });
  assert.equal(calls.length, POST_STEPS.length);
  assert.equal(warned.length, 1);
  assert.ok(warned[0].includes(`node ${POST_STEPS[0].join(" ")}`), warned[0]);
  assert.equal(readStamp(root).ok, false);
  assert.equal(postStepsPending(root).pending, true);
});

test("touched records only the paths the steps created or changed", async () => {
  const { root, put } = project();
  const git = (...a) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...a], {
      windowsHide: true,
      cwd: root,
      stdio: "ignore",
    });
  git("init", "-q");
  put(".gitignore", ".playdreams/var/\n");
  put("tracked.txt", "one\n");
  put("pre-dirty.txt", "a\n");
  put("pre-dirty-changed.txt", "a\n");
  git("add", "-A");
  git("commit", "-q", "-m", "init");
  put("pre-dirty.txt", "user edit\n"); // the user's — the steps leave it alone
  put("pre-dirty-changed.txt", "user edit\n");
  put("untracked-before.txt", "x\n");
  const res = await runInstalledPostSteps({
    root,
    run: (_cmd, args) => {
      if (args[0] !== POST_STEPS[0][0]) return;
      put("tracked.txt", "two\n");
      put("pre-dirty-changed.txt", "step edit\n");
      put("new/dir/made.json", "{}\n");
    },
  });
  assert.equal(res.ok, true);
  assert.deepEqual(readStamp(root).touched, {
    "new/dir/made.json": hashContent("{}\n"),
    "pre-dirty-changed.txt": hashContent("step edit\n"),
    "tracked.txt": hashContent("two\n"),
  });
});

test("postStepsPending: absent version is never pending; a missing or stale stamp is", () => {
  assert.deepEqual(postStepsPending(project({ version: null }).root), {
    pending: false,
    version: null,
    commit: null,
  });
  assert.deepEqual(postStepsPending(project().root), {
    pending: true,
    version: "2.0.0",
    commit: "c2",
  });
  assert.equal(postStepsPending(project({ stamp: { commit: "c1", ok: true } }).root).pending, true);
  assert.equal(
    postStepsPending(project({ stamp: { commit: "c2", ok: true } }).root).pending,
    false,
  );
});

test("CLI --status reports, and the CLI exits 0 even when a step fails", () => {
  const { root } = project();
  const cli = join(import.meta.dirname, "post-update.mjs");
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  const status = execFileSync(process.execPath, [cli, "--root", root, "--status"], {
    windowsHide: true,
    encoding: "utf8",
    env,
  });
  assert.match(status, /pending/);
  // The temp root has none of the step scripts: every step fails, the CLI still exits 0.
  execFileSync(process.execPath, [cli, "--root", root], {
    windowsHide: true,
    cwd: root,
    stdio: "ignore",
    env,
  });
  assert.equal(readStamp(root).ok, false);
});

test("the post steps merge an installed persona's absent model role into config.json (U7)", async () => {
  const { root, put } = project();
  put(".playdreams/personas/dani/agent.md", "---\nname: dani\n---\n");
  put(".playdreams/config.json", '{\n  "models": {\n    "game-designer": "sonnet"\n  }\n}\n');
  await runInstalledPostSteps({ root, run: recorder().run });
  const models = JSON.parse(readFileSync(join(root, ".playdreams/config.json"), "utf8")).models;
  assert.deepEqual(models, { "game-designer": "sonnet", "growth-lead": "opus" });
});
