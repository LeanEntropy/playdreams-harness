// The driver against a fixture "page": a tiny deterministic game behind the same handle shape
// launchGameTestPage returns (no browser, no network — Playwright is not a harness dependency).
// The game reads ONLY keyboard state; its outcome moves only when the player plays.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { makeTempDir } from "./lib/test-tmp.mjs";
import { loadSpec, runDivergencePass } from "./web-divergence-run.mjs";

// Hold ArrowRight to walk; x >= 10 opens the gate (score 1, one reward). Space before the gate is a
// miss: lives -1 and x resets to 0. `movie` = the outcome advances on its own.
function fixtureGame({ movie = false, hook = true, log = [] } = {}) {
  return async () => {
    const held = new Set();
    const s = { frame: 0, x: 0, score: 0, lives: 3, rewards: 0, state: "ready" };
    const tick = () => {
      s.frame++;
      if (movie && s.frame % 6 === 0) s.score++;
      if (held.has("ArrowRight") && s.score === 0) s.x++;
      if (s.x >= 10 && s.score === 0)
        Object.assign(s, { score: 1, rewards: s.rewards + 1, state: "won" });
    };
    const page = {
      keyboard: {
        async down(k) {
          log.push(`down:${k}`);
          held.add(k);
          if (k === "Space" && s.x < 10)
            Object.assign(s, { lives: s.lives - 1, x: 0, state: "missed" });
        },
        async up(k) {
          held.delete(k);
        },
      },
      mouse: { async click() {} },
      async screenshot({ path }) {
        writeFileSync(path, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      },
    };
    return {
      hasGameTest: hook,
      page,
      pageErrors: [],
      consoleErrors: [],
      async setSeed() {},
      async renderGameToText() {
        return { ...s };
      },
      async advanceTime(ms) {
        for (let i = 0; i < Math.round(ms / 50); i++) tick();
      },
      async close() {},
    };
  };
}

const SPEC = {
  seed: 3,
  outcome: "score",
  sideEffects: ["rewards", "lives"],
  takes: [
    {
      label: "walk to the gate",
      script: [{ key: "ArrowRight", holdMs: 600 }],
      expect: 1,
      effects: { rewards: { eq: 1 } },
    },
    {
      label: "jump early",
      script: [{ key: "Space" }, { wait: 300 }],
      expect: 0,
      effects: { lives: { eq: -1 } },
    },
  ],
  recover: {
    label: "miss then walk",
    script: [{ key: "Space" }, { key: "ArrowRight", holdMs: 600 }],
    miss: { afterStep: 0, expect: 0 },
    expect: 1,
  },
};

function setup(spec = SPEC) {
  const dir = makeTempDir("web-divergence-");
  const specPath = join(dir, "divergence.json");
  writeFileSync(specPath, JSON.stringify(spec));
  return { dir, specPath, outDir: join(dir, "out") };
}

test("a playable fixture passes, saves the first difference and labelled captures", async () => {
  const { dir, specPath, outDir } = setup();
  const log = [];
  const d = await runDivergencePass({}, "http://fixture/", specPath, {
    launch: fixtureGame({ log }),
    root: dir,
    outDir,
  });
  assert.equal(d.status, "pass", JSON.stringify(d.checks, null, 1));
  assert.equal(d.ok, true);
  assert.deepEqual(d.firstDifference, { field: "score", step: 0, a: 1, b: 0 });
  assert.deepEqual(d.effects.takeA, { rewards: 1, lives: 0 });
  assert.deepEqual(d.effects.takeB, { rewards: 0, lives: -1 });
  assert.ok(
    log.includes("down:ArrowRight") && log.includes("down:Space"),
    "inputs went through the keyboard",
  );
  assert.deepEqual(
    d.captures.map((c) => c.run),
    ["control", "takeA", "takeB", "recover"],
  );
  const side = JSON.parse(readFileSync(`${d.captures[1].pngPath}.json`, "utf8")).provenance;
  assert.equal(side.input, "scripted");
  assert.equal(side.inputFile, "divergence.json#takeA");
  assert.equal(
    JSON.parse(readFileSync(`${d.captures[0].pngPath}.json`, "utf8")).provenance.input,
    "none",
  );
  assert.ok(existsSync(d.reportPath));
  assert.equal(JSON.parse(readFileSync(d.reportPath, "utf8")).firstDifference.step, 0);
});

test("a movie fixture fails: the outcome moves with no input", async () => {
  const { dir, specPath, outDir } = setup();
  const d = await runDivergencePass({}, "u", specPath, {
    launch: fixtureGame({ movie: true }),
    root: dir,
    outDir,
  });
  assert.equal(d.status, "fail");
  assert.equal(d.ok, false);
  assert.ok(d.checks.some((c) => c.check === "no-input control does not progress" && !c.ok));
});

test("no __GAME_TEST__ hook is unverifiable, never a pass", async () => {
  const { dir, specPath, outDir } = setup();
  const d = await runDivergencePass({}, "u", specPath, {
    launch: fixtureGame({ hook: false }),
    root: dir,
    outDir,
  });
  assert.equal(d.status, "unverifiable");
  assert.equal(d.ok, false);
  assert.match(d.line, /\[\?\] UNVERIFIABLE/);
});

test("absent, unreadable or test-API spec is unverifiable", async () => {
  const { dir, outDir } = setup();
  const launch = fixtureGame();
  for (const p of [undefined, join(dir, "missing.json")]) {
    const d = await runDivergencePass({}, "u", p, { launch, root: dir, outDir });
    assert.equal(d.status, "unverifiable");
  }
  const bad = structuredClone(SPEC);
  bad.takes[0].script = [{ action: "right", ms: 300 }];
  const s = setup(bad);
  const d = await runDivergencePass({}, "u", s.specPath, { launch, root: s.dir, outDir: s.outDir });
  assert.equal(d.status, "unverifiable");
  assert.match(d.reason, /normal controls only/);
  assert.equal(loadSpec(s.specPath).ok, false);
});
