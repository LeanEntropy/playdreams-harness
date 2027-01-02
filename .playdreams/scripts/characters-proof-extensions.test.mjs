// The extension steps of the two engine proofs, without an engine: what counts as a pass, what each
// step starts, and that the earlier release's runtime is what runs.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { runProof as godotProof, runArgs } from "./characters-godot-proof.mjs";
import {
  ADDON,
  exportPresets,
  extensionsCheck,
  judgeLook,
  lookScript,
  oldRuntimeCheck,
} from "./characters-godot-proof-extensions.mjs";
import { runProof as unityProof } from "./characters-unity-proof.mjs";
import { oldPackageCheck } from "./characters-unity-proof-old.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const want = { glow: 0.75, on: true, tone: "cold" };
const good = () => ({ values: { ...want }, unknown: {}, nobody: {}, on_scene: [], scene: true });
const put = (root, rel, text = "x") => {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
};

test("the exported game must read the second publish's values, from the manifest only", () => {
  const judge = (change = () => {}, over = {}) => {
    const proof = good();
    change(proof);
    return judgeLook({ proof, want, marked: true, exitCode: 0, ...over }).status;
  };
  assert.equal(judge(), "pass");
  for (const change of [
    (p) => (p.values.glow = 0.25),
    (p) => delete p.values.on,
    (p) => (p.values.more = 1),
    (p) => (p.unknown = { glow: 1 }),
    (p) => (p.on_scene = ["playdreams_extensions"]),
    (p) => (p.scene = false),
  ])
    assert.equal(judge(change), "fail", String(change));
  assert.equal(judge(undefined, { marked: false }), "fail");
  assert.equal(judge(undefined, { proof: null }), "fail");
});

test("the export step publishes, exports the pack with the manifest and runs only the pack", async () => {
  const root = makeTempDir("look-step-");
  const game = join(root, "game");
  put(game, "characters/fox/fox.glb.import", '"playdreams_manifest": "x"');
  const started = [];
  const step = (pack) =>
    extensionsCheck({
      game,
      glb: join(game, "characters/fox/fox.glb"),
      pub: { republish: async () => want },
      run(args) {
        started.push(args);
        if (args.includes("--export-pack") && pack) writeFileSync(args.at(-1), "pack");
        return {
          exitCode: 0,
          output: args.includes("-s") ? `PROOF ${JSON.stringify(good())}` : "",
        };
      },
    });
  assert.match((await step(false)).detail, /exported no pack/);
  started.length = 0;
  assert.equal((await step(true)).status, "pass");
  assert.equal(started.length, 2);
  assert.equal(started[1].includes("--path"), false, "the pack alone, not the project folder");
  assert.match(exportPresets(), /include_filter="\*\.json"/);
  assert.equal(/^ {2,}\S/m.test(lookScript()), false, "GDScript indentation is tabs only");
});

test("the earlier addon replaces the current one before Godot starts", () => {
  const scratch = makeTempDir("old-step-");
  const game = join(scratch, "game");
  for (const f of [`${ADDON}/new.gd`, ".godot/cache", "proof.gd", "look.gd"]) put(game, f);
  const seen = [];
  const r = oldRuntimeCheck({
    scratch,
    game,
    tag: "v1",
    files: new Map([["old.gd", Buffer.from("old")]]),
    runArgs,
    expect: { manifest: { characters: { fox: { clips: [] } } }, main: "fox", morph: [] },
    tamper: "",
    run(args) {
      const has = (f) => existsSync(join(scratch, "old", f));
      seen.push([has(`${ADDON}/old.gd`), has(`${ADDON}/new.gd`), has("look.gd"), has(".godot")]);
      return { exitCode: 0, output: args.join(" ") };
    },
  });
  assert.deepEqual(seen, [
    [true, false, false, false],
    [true, false, false, false],
  ]);
  assert.equal(r.status, "fail", "no PROOF line is no pass");
});

test("the earlier Unity package must import every character into a new catalog of its own", () => {
  const catalog = "Assets/Characters/PlayDreamsCharacters.asset";
  const step = ({ count = 3, status = "ok", text = "characters:" } = {}) => {
    const project = makeTempDir("old-unity-");
    put(project, "Assets/PlayDreamsProof/EditMode/T.cs");
    put(project, catalog, "valuesJson: old run");
    put(project, "Packages/com.playdreams.characters/New.cs");
    return oldPackageCheck({
      project,
      tag: "v1",
      expected: 3,
      files: new Map([["package.json", Buffer.from("{}")]]),
      run() {
        assert.equal(existsSync(join(project, "Assets/PlayDreamsProof")), false);
        assert.equal(existsSync(join(project, catalog)), false);
        assert.equal(existsSync(join(project, "Packages/com.playdreams.characters/New.cs")), false);
        assert.equal(
          readFileSync(join(project, "Packages/com.playdreams.characters/package.json"), "utf8"),
          "{}",
        );
        if (text) put(project, catalog, text);
        return { status, reason: "r", log: `Imported ${count} characters into x` };
      },
    }).status;
  };
  assert.equal(step(), "pass");
  for (const bad of [{ count: 2 }, { status: "fail" }, { text: null }, { text: "valuesJson: x" }])
    assert.equal(step(bad), "fail", JSON.stringify(bad));
});

test("a release that is not recorded stops before any engine starts", async () => {
  const deps = { spawn: () => assert.fail("started") };
  const args = { repoRoot: ".", characterId: "fox", oldRuntime: "v0.0.1" };
  assert.equal(
    (await godotProof({ ...args, deps: { ...deps, godotBin: "g" } })).verdict.status,
    "absent",
  );
  assert.equal(
    (await unityProof({ ...args, deps: { ...deps, unityBin: "u" } })).verdict.status,
    "absent",
  );
});
