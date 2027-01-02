// End-to-end proof for the consolidated SessionStart hook: the resume banner
// still prints, the ownership track resets, and the process never fails
// (SessionStart must never block a session).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { INBOX_INDEX_REL } from "../scripts/lib/studio-inbox-context.mjs";
import { makeTempDir } from "../scripts/lib/test-tmp.mjs";
import { MEASUREMENT_REGISTRY } from "../scripts/measurement.mjs";
import { SESSIONSTART_INJECTION_CEILING } from "../scripts/memory-inject.mjs";
import { engineSyncEnabled, postStepsPart, sessionStartOutput } from "./session-dispatch.mjs";

// A real HARNESS_NOTICE_FORCE in the shell must not turn every spawned banner into notice JSON.
delete process.env.HARNESS_NOTICE_FORCE;

const DISPATCHER = join(dirname(fileURLToPath(import.meta.url)), "session-dispatch.mjs");

function runDispatcher(tmp) {
  return spawnSync(process.execPath, [DISPATCHER], {
    windowsHide: true,
    cwd: tmp,
    input: "{}",
    encoding: "utf8",
    // Point HARNESS_PROJECT_DIR at the sandbox, disable the engine auto-reconcile
    // so the test never execs a real Godot binary, and disable the telemetry
    // autosend so no detached child holds the temp cwd (Windows EBUSY on rm).
    env: {
      ...process.env,
      HARNESS_PROJECT_DIR: tmp,
      HARNESS_ENGINE_AUTORECONCILE: "false",
      HARNESS_TELEMETRY_AUTOSEND: "false",
    },
  });
}

test("banner prints and the ownership track resets to orchestrator", () => {
  const tmp = makeTempDir("session-dispatch-");
  try {
    writeFileSync(join(tmp, "MEMORY.md"), "- the game is a mahjong roguelike\n");
    mkdirSync(join(tmp, ".playdreams/var/state"), { recursive: true });
    writeFileSync(
      join(tmp, ".playdreams/var/state/active-track.json"),
      JSON.stringify({ track: "jen" }),
    );
    const r = runDispatcher(tmp);
    assert.equal(r.status, 0);
    assert.match(r.stdout, /GAME MEMORY/);
    assert.match(r.stdout, /mahjong roguelike/);
    const track = JSON.parse(
      readFileSync(join(tmp, ".playdreams/var/state/active-track.json"), "utf8"),
    );
    assert.equal(track.track, "orchestrator", "session start resets the active track");
  } finally {
    // The detached telemetry-sync child may briefly hold the cwd on Windows.
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("empty project: exits 0 silently (never blocks a session)", () => {
  const tmp = makeTempDir("session-dispatch-");
  try {
    const r = runDispatcher(tmp);
    assert.equal(r.status, 0);
  } finally {
    // The detached telemetry-sync child may briefly hold the cwd on Windows.
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// --- the Godot version reconcile must not run in a Unity or web project ---

test("engineSyncEnabled: godot only, and fail-closed on an undetermined engine", () => {
  assert.equal(engineSyncEnabled({}, "godot"), true);
  assert.equal(engineSyncEnabled({}, "unity"), false);
  assert.equal(engineSyncEnabled({}, "web"), false);
  assert.equal(engineSyncEnabled({}, null), false);
  // the pre-existing kill switch still wins over everything
  for (const v of ["0", "false", "no", "off", "OFF"])
    assert.equal(engineSyncEnabled({ HARNESS_ENGINE_AUTORECONCILE: v }, "godot"), false, v);
  assert.equal(engineSyncEnabled({ HARNESS_ENGINE_AUTORECONCILE: "1" }, "godot"), true);
  assert.equal(engineSyncEnabled({ HARNESS_ENGINE_AUTORECONCILE: "1" }, "unity"), false);
});

test("a Unity / web project runs the SessionStart hook without the Godot reconcile", () => {
  for (const engine of ["unity", "web"]) {
    const tmp = makeTempDir(`session-dispatch-${engine}-`);
    try {
      mkdirSync(join(tmp, ".playdreams"), { recursive: true });
      writeFileSync(join(tmp, ".playdreams/config.json"), JSON.stringify({ engine }));
      // NOTE: HARNESS_ENGINE_AUTORECONCILE is deliberately NOT set here — the engine is the gate.
      const r = spawnSync(process.execPath, [DISPATCHER], {
        windowsHide: true,
        cwd: tmp,
        input: "{}",
        encoding: "utf8",
        env: { ...process.env, HARNESS_PROJECT_DIR: tmp, HARNESS_TELEMETRY_AUTOSEND: "false" },
      });
      assert.equal(r.status, 0);
      assert.doesNotMatch(r.stdout, /godot/i, `${engine}: no Godot wording reaches the session`);
      assert.doesNotMatch(r.stdout, /export template/i, `${engine}: no Godot template advice`);
    } finally {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});

// --- the studio unread count (studio-inbox-context.mjs, read-only) ---

test('session banner shows "studio: N unread" only when N > 0', () => {
  const tmp = makeTempDir("session-dispatch-studio-");
  try {
    const idx = join(tmp, INBOX_INDEX_REL);
    mkdirSync(dirname(idx), { recursive: true });
    writeFileSync(idx, JSON.stringify({ claimable: [], boundSessions: [] }));
    assert.doesNotMatch(runDispatcher(tmp).stdout, /studio:/);
    const claimable = [{ chatId: "c1", targetSession: "S1" }, { chatId: "c2" }];
    writeFileSync(idx, JSON.stringify({ claimable, boundSessions: ["S1"] }));
    assert.match(runDispatcher(tmp).stdout, /^studio: 2 unread$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// --- measure-first exits: an overdue measurement surfaces a CONCLUDE line at SessionStart ---

test("an overdue measurement prints its CONCLUDE line; a concluded one stays silent", () => {
  const tmp = makeTempDir("session-dispatch-measure-");
  try {
    const m = {
      id: "replay-ceiling",
      question: "q",
      kind: "memory-replay",
      startedAt: "2020-01-01",
      minSamples: 50,
      concludeBy: "2020-02-01",
      decision: "Set REPLAY_CEILING",
      extensions: [],
      concluded: null,
    };
    const reg = join(tmp, MEASUREMENT_REGISTRY);
    mkdirSync(dirname(reg), { recursive: true });
    writeFileSync(reg, JSON.stringify({ measurements: [m] }));
    assert.match(runDispatcher(tmp).stdout, /\[measure\] CONCLUDE replay-ceiling/);
    m.concluded = { at: "2020-02-01", decision: "keep" };
    writeFileSync(reg, JSON.stringify({ measurements: [m] }));
    assert.doesNotMatch(runDispatcher(tmp).stdout, /\[measure\]/);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// --- the whole stdout is ONE budget: banner + [measure] + [engine] under the ceiling ---

test("an oversized project still prints at most the SessionStart ceiling", () => {
  const tmp = makeTempDir("session-dispatch-ceiling-");
  try {
    const big = (tag, n) =>
      Array.from({ length: n }, (_, i) => `- ${tag} ${i} ${"x".repeat(90)}`).join("\n");
    const day = (d) => d.toISOString().slice(0, 10);
    const now = new Date();
    writeFileSync(join(tmp, "MEMORY.md"), `# Facts\n\n${big("fact", 80)}\n`);
    const mem = join(tmp, ".playdreams/var/memory");
    mkdirSync(mem, { recursive: true });
    writeFileSync(join(mem, "session-notes.md"), `## Status\n\n${big("note", 40)}\n`);
    for (const d of [now, new Date(now.getTime() - 86_400_000)])
      writeFileSync(join(mem, `${day(d)}.md`), `## Handoff\n\n${big(day(d), 60)}\n`);
    const measurements = Array.from({ length: 30 }, (_, i) => ({
      id: `overdue-measurement-${i}`,
      question: "q",
      kind: "memory-replay",
      startedAt: "2020-01-01",
      minSamples: 50,
      concludeBy: "2020-02-01",
      decision: "Set a value",
      extensions: [],
      concluded: null,
    }));
    const reg = join(tmp, MEASUREMENT_REGISTRY);
    mkdirSync(dirname(reg), { recursive: true });
    writeFileSync(reg, JSON.stringify({ measurements }));
    const r = runDispatcher(tmp);
    assert.equal(r.status, 0);
    const out = r.stdout.replace(/\r?\n$/, "");
    assert.ok(out.length <= SESSIONSTART_INJECTION_CEILING, `stdout is ${out.length} chars`);
    assert.match(out, /GAME MEMORY/);
    assert.match(out, /^\[offers\] \d+ pending \(.*measure.*\) — run \/game-status$/m);
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// --- [tools]: external tool currency, startup only, read from caches ---

test("[tools] prints on a startup SessionStart only, from the cached upstream versions", () => {
  const tmp = makeTempDir("session-dispatch-tools-");
  try {
    const put = (rel, data) => {
      mkdirSync(dirname(join(tmp, rel)), { recursive: true });
      writeFileSync(join(tmp, rel), JSON.stringify(data));
    };
    put(".playdreams/config.json", { engine: "web" });
    put(".playdreams/mcp-servers/node_modules/@upstash/context7-mcp/package.json", {
      name: "@upstash/context7-mcp",
      version: "3.2.3",
    });
    put(".playdreams/var/state/tool-latest.json", {
      tools: {
        context7: { versions: [{ version: "4.5.0", publishedAt: "2026-01-01T00:00:00Z" }] },
      },
    });
    const run = (source) =>
      spawnSync(process.execPath, [DISPATCHER], {
        windowsHide: true,
        cwd: tmp,
        input: JSON.stringify({ session_id: `s-${source}`, source }),
        encoding: "utf8",
        env: { ...process.env, HARNESS_PROJECT_DIR: tmp, HARNESS_TELEMETRY_AUTOSEND: "false" },
      });
    const resume = run("resume");
    assert.equal(resume.status, 0);
    assert.doesNotMatch(resume.stdout, /\[tools\]/);
    const start = run("startup");
    assert.equal(start.status, 0);
    assert.match(
      start.stdout,
      /^\[tools\] updates: context7 3\.2\.3 → 4\.5\.0 \(major, unverified\)/m,
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

// --- [update] backstop: post-update steps that never ran for the installed commit ---

test("pending post-update steps: a DETACHED post-update spawn and one [update] line", async () => {
  const tmp = makeTempDir("session-dispatch-post-");
  mkdirSync(join(tmp, ".playdreams"), { recursive: true });
  writeFileSync(
    join(tmp, ".playdreams/harness-version.json"),
    JSON.stringify({ version: "2.0.0", commit: "c2" }),
  );
  const spawns = [];
  let unrefs = 0;
  const spawnFn = (cmd, args, opts) => {
    spawns.push({ cmd, args, opts });
    return { unref: () => unrefs++ };
  };
  const line = await postStepsPart(tmp, { spawnFn });
  assert.equal(
    line,
    "[update] post-update steps for v2.0.0 had not run — running them now (node .playdreams/scripts/post-update.mjs --status to check)",
  );
  assert.equal(spawns.length, 1);
  assert.equal(spawns[0].cmd, process.execPath);
  assert.deepEqual(spawns[0].args, [
    join(tmp, ".playdreams", "scripts", "post-update.mjs"),
    "--root",
    tmp,
  ]);
  assert.equal(spawns[0].opts.detached, true);
  assert.equal(spawns[0].opts.stdio, "ignore");
  assert.equal(unrefs, 1);

  // Stamped for this commit: nothing to say, nothing spawned.
  mkdirSync(join(tmp, ".playdreams/var/state"), { recursive: true });
  writeFileSync(
    join(tmp, ".playdreams/var/state/post-steps.json"),
    JSON.stringify({ commit: "c2", ok: true }),
  );
  assert.equal(await postStepsPart(tmp, { spawnFn }), null);
  assert.equal(spawns.length, 1);
});

// previousVersion null = a first install: nothing was updated, so nothing is "unfinished".
const versionFile = (tmp, v) => {
  mkdirSync(join(tmp, ".playdreams"), { recursive: true });
  writeFileSync(join(tmp, ".playdreams/harness-version.json"), JSON.stringify(v));
};

test("a fresh install starts the post-update steps and says nothing", async () => {
  const tmp = makeTempDir("session-dispatch-post-");
  versionFile(tmp, { version: "2.0.0", commit: "c2", previousVersion: null });
  let spawned = 0;
  const spawnFn = () => {
    spawned++;
    return {};
  };
  assert.equal(await postStepsPart(tmp, { spawnFn }), "");
  assert.equal(spawned, 1);
});

test("first session: no [update] line and no daily notice on a fresh install; both rules keep an update's line", () => {
  for (const [previousVersion, said] of [
    [null, false],
    ["1.0.0", true],
  ]) {
    const tmp = makeTempDir("session-dispatch-post-");
    try {
      versionFile(tmp, { version: "2.0.0", commit: "c2", previousVersion });
      const r = runDispatcher(tmp);
      assert.equal(r.status, 0);
      assert.equal(/post-update steps for v2\.0\.0/.test(r.stdout), said, r.stdout);
      assert.doesNotMatch(r.stdout, /Harness update not finished/);
    } finally {
      rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  }
});

test("post-update backstop: silent in the harness dev repo and without harness-version.json", async () => {
  const spawnFn = () => assert.fail("must not spawn");
  assert.equal(await postStepsPart(makeTempDir("session-dispatch-post-"), { spawnFn }), null);
  const dev = makeTempDir("session-dispatch-post-");
  mkdirSync(join(dev, ".playdreams", "personas"), { recursive: true });
  writeFileSync(join(dev, "package.json"), JSON.stringify({ name: "playdreams-harness" }));
  writeFileSync(join(dev, ".playdreams/harness-version.json"), JSON.stringify({ commit: "c" }));
  assert.equal(await postStepsPart(dev, { spawnFn }), null);
});

// --- the daily notice: shown on screen as systemMessage; the banner stays the agent's context ---

test("sessionStartOutput: no notice keeps stdout; a notice wraps it as JSON", () => {
  assert.equal(sessionStartOutput("banner", null), "banner");
  assert.deepEqual(JSON.parse(sessionStartOutput("banner", "N")), {
    systemMessage: "N",
    hookSpecificOutput: { hookEventName: "SessionStart", additionalContext: "banner" },
  });
  assert.deepEqual(JSON.parse(sessionStartOutput("", "N")), { systemMessage: "N" });
});

test("no post-update steps while an update is cut off: the files are put back first", async () => {
  const tmp = makeTempDir("session-dispatch-post-");
  versionFile(tmp, { version: "2.0.0", commit: "c2", previousVersion: "1.0.0" });
  mkdirSync(join(tmp, ".playdreams/var/update-undo"), { recursive: true });
  const journal = join(tmp, ".playdreams/var/update-undo/journal.json");
  writeFileSync(journal, JSON.stringify({ state: "writing", pid: 1, changes: [] }));
  const spawnFn = () => assert.fail("nothing may start");
  assert.equal(await postStepsPart(tmp, { spawnFn }), null);
});
