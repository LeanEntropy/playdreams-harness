import assert from "node:assert/strict";
import { test } from "node:test";
import { ambiguousGameMessage } from "./engine-detect.mjs";
import { nextStepLines } from "./lib/install-next-steps.mjs";
import { doneLines, installArgs, renderReportMd } from "./lib/onboard-output.mjs";
import {
  buildReport,
  coarseStage,
  findGddCandidates,
  verifyIsGame,
  versionClassOf,
} from "./onboard.mjs";

function fakeFs(files) {
  const norm = (p) =>
    String(p)
      .replace(/[\\/]+/g, "/")
      .replace(/\/+$/, "");
  const map = new Map(Object.entries(files).map(([k, v]) => [norm(k), v]));
  return {
    existsSync: (p) => {
      const n = norm(p);
      if (map.has(n)) return true;
      for (const k of map.keys()) if (k.startsWith(n + "/")) return true;
      return false;
    },
  };
}

test("verifyIsGame: a known engine is a game", () => {
  const r = verifyIsGame(fakeFs({ "/u/Assets/x.cs": "" }), "/u", "unity");
  assert.equal(r.isGame, true);
  assert.ok(r.signals.includes("engine:unity"));
});

test("verifyIsGame: unknown engine needs >=2 dir signals", () => {
  assert.equal(verifyIsGame(fakeFs({ "/x/src/index.js": "" }), "/x", "unknown").isGame, false);
  assert.equal(
    verifyIsGame(fakeFs({ "/x/scenes/a.tscn": "", "/x/scripts/b.gd": "" }), "/x", "unknown").isGame,
    true,
  );
});

test("findGddCandidates: finds canonical + common GDD paths, empty when none", () => {
  const fs = fakeFs({
    "/g/docs/GDD.md": "#",
    "/g/docs/features/combat.md": "#",
    "/g/README.md": "",
  });
  const c = findGddCandidates(fs, "/g");
  assert.ok(c.includes("docs/GDD.md"));
  assert.ok(c.includes("docs/features/"));
  assert.deepEqual(findGddCandidates(fakeFs({ "/n/README.md": "" }), "/n"), []);
});

test("coarseStage: maps code/scene counts + gdd to a stage label", () => {
  assert.equal(coarseStage({ scriptCount: 0, sceneCount: 0 }), "conception");
  assert.equal(coarseStage({ scriptCount: 4, sceneCount: 1 }), "prototype");
  assert.equal(coarseStage({ scriptCount: 25, sceneCount: 8 }), "in-development");
  assert.equal(coarseStage({ scriptCount: 120, sceneCount: 40 }), "polish");
});

test("buildReport: assembles the report shape", () => {
  const r = buildReport({
    dir: "/g",
    detection: { engine: "godot", version: "4.6", confidence: "high", markers: ["project.godot"] },
    supported: true,
    isGame: true,
    isGameSignals: ["engine:godot"],
    gddCandidates: ["docs/GDD.md"],
    stage: "in-development",
  });
  assert.equal(r.engine, "godot");
  assert.equal(r.engineSupported, true);
  assert.equal(r.gdd.found, true);
  assert.equal(r.stage, "in-development");
  assert.deepEqual(r.gdd.candidates, ["docs/GDD.md"]);
});

test("buildReport: carries the located game dir (default repo-root '.')", () => {
  const base = {
    dir: "/g",
    detection: { engine: "godot", version: "4.7", confidence: "high", markers: [] },
    supported: true,
    isGame: true,
    isGameSignals: [],
    gddCandidates: [],
    stage: "prototype",
  };
  assert.equal(buildReport(base).gameDir, ".");
  assert.equal(buildReport({ ...base, gameDir: "game" }).gameDir, "game");
});

test("ambiguousGameMessage: lists every candidate and ends in the exact --game-dir command", () => {
  const lines = ambiguousGameMessage("/repo", [
    { dir: "a", engine: "godot", version: "4.7" },
    { dir: "tools/b", engine: "web", version: "phaser" },
  ]);
  assert.match(lines[0], /2 engine projects/);
  assert.ok(lines.some((l) => l.includes("a  (godot 4.7)")));
  assert.ok(lines.some((l) => l.includes("tools/b  (web phaser)")));
  assert.equal(lines.at(-1), "  node .playdreams/scripts/onboard.mjs /repo --game-dir a");
});

// Existing-game install plan, Task 2: the whole installer argument list, and handoffs that name a
// command the engine's track ships (the web track ships no /setup-game).
test("installArgs: the whole installer argument list, per engine", () => {
  assert.deepEqual(installArgs({ installInto: "/h/i.mjs", targetRoot: "/g", engine: "godot" }), [
    "/h/i.mjs",
    "/g",
    "--engine",
    "godot",
  ]);
  assert.deepEqual(
    installArgs({
      installInto: "/h/i.mjs",
      targetRoot: "/g",
      engine: "unity",
      gameDir: "Game",
      passThrough: ["--no-tools", "--no-trial"],
    }),
    [
      "/h/i.mjs",
      "/g",
      "--engine",
      "unity",
      "--no-code-templates",
      "--game-dir",
      "Game",
      "--no-tools",
      "--no-trial",
    ],
  );
});

const reportFor = (engine) =>
  buildReport({
    dir: "/g",
    detection: { engine, version: "x", confidence: "high", markers: ["m"] },
    supported: true,
    isGame: true,
    isGameSignals: [`engine:${engine}`],
    gddCandidates: [],
    stage: "prototype",
  });

test("web onboarding output (report, console, installer lines) never names /setup-game", () => {
  const out = [
    renderReportMd(reportFor("web")),
    ...doneLines("web", "/g"),
    ...nextStepLines({ engine: "web", existingGame: true }),
  ].join("\n");
  assert.doesNotMatch(out, /setup-game/);
  assert.match(out, /\/civi/);
});

test("Godot and Unity onboarding output names /setup-game in the report and the console", () => {
  for (const engine of ["godot", "unity"]) {
    assert.match(renderReportMd(reportFor(engine)), /\/setup-game/, engine);
    assert.match(doneLines(engine, "/g").join("\n"), /\/setup-game/, engine);
  }
});

// Forward engine versions plan, Task 4: the detected version's class (the floor, never a ceiling).
test("versionClassOf: tested / untested-forward / below-floor / unknown per detection", () => {
  const table = [
    [{ engine: "godot", version: "4.8" }, "tested"],
    [{ engine: "godot", version: "4.9" }, "untested-forward"],
    [{ engine: "godot", version: "4.7" }, "tested"],
    [{ engine: "godot", version: "3.x" }, "below-floor"],
    [{ engine: "godot", version: "4.x" }, "unknown"],
    [{ engine: "unity", version: "legacy-2022" }, "below-floor"],
    [{ engine: "unity", version: "7" }, "untested-forward"],
    [{ engine: "web", version: "(forced)" }, "unknown"],
    [{ engine: "unreal", version: "unknown" }, "unknown"],
  ];
  for (const [detection, expected] of table)
    assert.equal(versionClassOf(detection), expected, JSON.stringify(detection));
  assert.equal(
    versionClassOf({ engine: "godot", version: "3.x", confidence: "forced" }),
    "unknown",
    "a forced detection carries no version to classify",
  );
});

test("buildReport + renderReportMd: the version class, and Unity's editor/minor", () => {
  const r = buildReport({
    dir: "/u",
    detection: {
      engine: "unity",
      version: "7",
      editorVersion: "7000.0.1f1",
      minor: "7.0",
      confidence: "high",
      markers: [],
    },
    supported: true,
    isGame: true,
    isGameSignals: [],
    gddCandidates: [],
    stage: "prototype",
  });
  assert.equal(r.engineVersionClass, "untested-forward");
  const md = renderReportMd(r);
  assert.match(md, /Version:\*\* 7 \(untested-forward\)/);
  assert.match(md, /editor 7000\.0\.1f1, minor 7\.0/);
  assert.match(renderReportMd(reportFor("godot")), /Version:\*\* x \(unknown\)/);
});
