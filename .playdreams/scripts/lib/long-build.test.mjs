// A build that takes long is not a broken game. Everything here runs small node programs with very short
// made-up limits in the place of Godot; no game is built.
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { exportSmokeVerdict, runExport } from "../export-smoke.mjs";
import { SCOPE_STATE } from "../paths.mjs";
import { evaluateReleasePolicy } from "../release-policy.mjs";
import { EXPORT_SMOKE } from "./build-verify-store.mjs";
import { longRun } from "./long-run.mjs";
import { pidAlive } from "./proc-identity.mjs";
import { parsePs, parseWindows, processFamily, psTime } from "./process-family.mjs";
import { spawnSmokeChild } from "./smoke-child.mjs";
import { recordBuilt } from "./smoke-record.mjs";
import { smokeRows } from "./smoke-target.mjs";
import { makeTempDir } from "./test-tmp.mjs";
import { timeLimits } from "./time-limits.mjs";
import { zip } from "./zip-testkit.mjs";

const node = (code) => spawnSmokeChild(process.execPath, ["-e", code], { stdio: "pipe" });
const quiet = { say: () => {} };
const LONG = 600_000;

test("a build that goes on printing outlives the quiet limit", async () => {
  const code = "let n=0;const t=setInterval(()=>{console.log(n);if(++n>8)clearInterval(t)},100)";
  const table = async () => [{ pid: 1, ppid: 0, cpu: 0, born: 1, name: "x" }];
  const r = await longRun(node(code), {
    limits: { totalMs: LONG, quietMs: 600, lookMs: 100 },
    table,
  });
  assert.equal(r.code, 0);
});

test("a silent build goes on while its processes work, and is stopped when they don't", async () => {
  const run = async (step) => {
    const child = node("setTimeout(()=>{},1500)");
    let cpu = 0;
    const table = async () => {
      cpu += step;
      return [{ pid: child.pid, ppid: 1, cpu, born: 5, name: "godot" }];
    };
    return longRun(child, { limits: { totalMs: LONG, quietMs: 400, lookMs: 100 }, table });
  };
  const [working, idle] = await Promise.all([run(100), run(0)]);
  assert.equal(working.code, 0);
  assert.equal(idle.unfinished, true);
  assert.match(
    idle.reason,
    /not finished: the build showed no sign of life for 0\.4 s.*timeLimits/,
  );
});

test("when the processes can't be read, only the upper limit ends a build", async () => {
  const limits = { totalMs: 900, quietMs: 100, lookMs: 100 };
  const said = [];
  const r = await longRun(node("setInterval(()=>{},9e3)"), {
    limits,
    table: async () => [],
    say: (l) => said.push(l),
  });
  assert.match(r.reason, /reached the limit of 0\.9 s/);
  assert.match(said.join(), /Stopping it/);
});

test("stopping ends the helpers this build started, and no other program", async () => {
  const stranger = node("setInterval(()=>{},9e3)");
  const helper = `const c=require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},9e3)"],{stdio:"ignore",windowsHide:true});console.log(c.pid);setInterval(()=>{},9e3)`;
  try {
    const r = await longRun(node(helper), {
      limits: { totalMs: 2500, quietMs: LONG, lookMs: 300 },
    });
    const pid = Number(r.output.trim());
    assert.ok(pid > 0);
    for (let i = 0; i < 40 && pidAlive(pid); i++) await new Promise((d) => setTimeout(d, 50));
    assert.equal(pidAlive(pid), false);
    assert.equal(pidAlive(stranger.pid), true);
  } finally {
    stranger.kill("SIGKILL");
  }
});

test("the family: a daemon whose starter ended is ours, a reused ID and an older daemon are not", () => {
  const row = (pid, ppid, born, cpu = 0, name = "java.exe") => ({ pid, ppid, born, cpu, name });
  const f = processFamily(10);
  const old = row(90, 80, 1);
  f.working([row(10, 1, 100, 0, "godot"), row(20, 10, 110), row(30, 20, 120), old]);
  const later = [row(10, 1, 100, 0, "godot"), row(30, 20, 120), row(20, 5, 900), old];
  assert.deepEqual(
    f.live(later).map((r) => r.pid),
    [10, 30],
  );
  assert.deepEqual(
    f.live([...later, row(21, 20, 950)]).map((r) => r.pid),
    [10, 30],
    "a child of the stranger is a stranger",
  );
  later[3] = row(90, 80, 1, 9e9);
  assert.equal(f.working(later), true, "a reused daemon working is a sign of life");
  assert.equal(f.working([]), null);
});

test("reading the process lists of Windows and ps", () => {
  assert.deepEqual(parseWindows("12 4 1500 134000000000000000 java.exe\r\nbad\r\n"), [
    { pid: 12, ppid: 4, cpu: 1500, born: 134000000000000000, name: "java.exe" },
  ]);
  const [p] = parsePs("  12   4 01:02:03 Fri Dec 26 10:00:00 2026 /usr/bin/java\n");
  assert.deepEqual([p.pid, p.ppid, p.cpu, p.name], [12, 4, 3_723_000, "java"]);
  assert.equal(psTime("1-00:00:01"), 86_401_000);
  assert.equal(psTime("0:01.50"), 1500);
});

test("the limits come from the config; anything else there is ignored", () => {
  const root = makeTempDir("limits-");
  assert.deepEqual(timeLimits(root), {
    totalMs: 240 * 60_000,
    quietMs: 15 * 60_000,
    startMs: 10 * 60_000,
  });
  mkdirSync(join(root, ".playdreams"));
  const set = (timeLimits) =>
    writeFileSync(join(root, ".playdreams/config.json"), JSON.stringify({ timeLimits }));
  set({ totalMinutes: 600, quietMinutes: "soon", gameStartMinutes: 30 });
  assert.deepEqual(timeLimits(root), {
    totalMs: 600 * 60_000,
    quietMs: 15 * 60_000,
    startMs: 30 * 60_000,
  });
});

// ── one export ───────────────────────────────────────────────────────────────────────────────────

const CRASH = 3221225477;
/** Godot's stand-in: call n runs step n. */
function exporting(steps, name = "game.apk") {
  const projectDir = makeTempDir("long-export-");
  const out = join(projectDir, "out", name);
  const calls = [];
  const done = join(projectDir, "app.zip");
  copyFileSync(zip([{ name: "a", body: "x" }]), done);
  const spawnFn = () => {
    const step = steps[calls.length];
    calls.push(step);
    const copy = `require("node:fs").copyFileSync(${JSON.stringify(done)},${JSON.stringify(out)});`;
    const cut = `require("node:fs").writeFileSync(${JSON.stringify(out)},"PK cut");`;
    const code = { whole: copy, cut, none: "" }[step.app ?? "whole"];
    return node(
      `${code}${step.hang ? "setInterval(()=>{},9e3)" : `process.exit(${step.code ?? 0})`}`,
    );
  };
  const o = { godotBin: "godot", projectDir, preset: "Android", outPath: out, spawnFn, ...quiet };
  const limits = { totalMs: 1500, quietMs: LONG };
  return runExport({ ...o, limits: steps[0].hang ? limits : undefined }).then((r) => ({
    r,
    calls,
  }));
}

test("a build stopped at the limit is not finished, never failed", async () => {
  const { r } = await exporting([{ hang: true, app: "none" }]);
  assert.equal(r.ok, null);
  const results = [{ target: "android", ...r }];
  const v = exportSmokeVerdict({ declared: ["android"], results });
  assert.equal(v.status, "unverifiable");
  assert.equal(v.failed, undefined);
  const row = smokeRows(["android"], results).android;
  assert.equal(row.status, "unverifiable");
  assert.match(row.reason, /not finished: the Android build reached the limit/);
});

// Windows alone gives such an exit code; elsewhere 139 stands for a crash.
const crash = process.platform === "win32" ? CRASH : 139;
test("a crash of Godot while closing: once more, then the app itself decides", async () => {
  const second = await exporting([{ code: crash }, {}]);
  assert.equal(second.r.ok, true);
  assert.match(second.r.note, /at the first try/);
  const twice = await exporting([{ code: crash }, { code: crash }]);
  assert.equal(twice.r.ok, true);
  assert.match(twice.r.note, /crashed twice while closing.*complete/);
  assert.equal(twice.calls.length, 2);
  const cut = await exporting([{ code: crash }, { code: crash, app: "cut" }]);
  assert.equal(cut.r.ok, false);
  assert.match(cut.r.reason, /cut off/);
});

test("an ordinary failure is not tried again, and always has a reason", async () => {
  const { r, calls } = await exporting([{ code: 1, app: "none" }]);
  assert.equal(calls.length, 1);
  assert.equal(r.ok, false);
  assert.match(r.reason, /exit code 1/);
});

// ── what the release rules make of it ────────────────────────────────────────────────────────────

function game({ smoke, files = {} }) {
  const root = makeTempDir("long-release-");
  const put = (rel, body) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), typeof body === "string" ? body : JSON.stringify(body));
  };
  put(".playdreams/config.json", { engine: "godot", gameDir: "." });
  put(SCOPE_STATE, { targets: ["web", "android", "ios"] });
  if (smoke) put(EXPORT_SMOKE, smoke);
  for (const [rel, body] of Object.entries(files)) put(rel, body);
  const answer = (platform) => {
    const record = { artifactHash: `sha256:${"a".repeat(64)}`, platform };
    const v = evaluateReleasePolicy({ root, record, stage: "upload", track: "production" });
    return v.missing.find((m) => m.id === "exportSmoke")?.reason ?? "ok";
  };
  return { root, answer };
}
const declared = ["web", "android", "ios"];
const LIVE = { "docs/release-log.md": "- 0.6.0 (39) is live on Google Play\n" };
// What 1.222.1 saved after its 180 seconds were over.
const STOPPED = {
  declared,
  verdict: {
    status: "unverifiable",
    reason: "incomplete export (ios: not-buildable-here)",
    detail: "failed: android — skipped here: ios",
    failed: ["android"],
  },
  targets: { web: { status: "pass" }, android: { status: "fail", at: "2026-12-26T00:00:00Z" } },
};

test("a live game with a saved 'failed' without a reason is not refused", () => {
  assert.equal(game({ smoke: STOPPED, files: LIVE }).answer("android"), "ok");
  const { targets: _, ...older } = STOPPED;
  assert.equal(game({ smoke: older, files: LIVE }).answer("android"), "ok");
  assert.match(
    game({ smoke: STOPPED }).answer("android"),
    /did not finish/,
    "a new game as before",
  );
});

test("a failure with a reason still refuses, also a live game", () => {
  const targets = { android: { status: "fail", reason: "ERROR: Parse Error" } };
  const g = game({ smoke: { ...STOPPED, targets }, files: LIVE });
  assert.match(g.answer("android"), /Parse Error/);
});

test("a failure of another platform says nothing about one the run did not list", () => {
  const smoke = {
    declared: ["web"],
    verdict: { status: "fail", failed: ["web"], reason: "web broke" },
  };
  assert.doesNotMatch(game({ smoke }).answer("android"), /web/);
  assert.equal(game({ smoke, files: LIVE }).answer("android"), "ok");
});

test("a real build counts as the test build and replaces an older failure, for its platform only", () => {
  const broken = { status: "fail", reason: "ERROR: Parse Error" };
  const g = game({ smoke: { ...STOPPED, targets: { android: broken, web: broken } } });
  assert.equal(recordBuilt(g.root, "android", "export-android.mjs"), true);
  assert.equal(g.answer("android"), "ok");
  assert.match(g.answer("web"), /Parse Error/);
  const saved = JSON.parse(readFileSync(join(g.root, EXPORT_SMOKE), "utf8"));
  assert.equal(saved.targets.android.by, "export-android.mjs");
  const first = game({});
  assert.equal(recordBuilt(first.root, "ios", "export-ios.mjs"), true);
  assert.equal(first.answer("ios"), "ok");
  assert.match(first.answer("android"), /no test build yet/);
  assert.equal(recordBuilt(first.root, "windows", "x"), false, "not a platform of this project");
});

test("a run that did not finish keeps the result the platform had", () => {
  const before = { android: { status: "pass" } };
  const stopped = [{ target: "android", ok: null, unfinished: true, reason: "not finished" }];
  assert.equal(smokeRows(["android"], stopped, { before }).android.status, "pass");
});
