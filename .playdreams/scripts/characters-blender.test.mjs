import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { test } from "node:test";
import { characterBlenderRunner, JOB_SCRIPTS, recoverStages } from "./characters-blender.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const BIN = process.platform === "win32" ? "C:\\Blender\\blender.exe" : "/opt/blender/blender";
const glb = (n = 64) => Buffer.concat([Buffer.from("glTF"), Buffer.alloc(n - 4)]);

function workspace(t) {
  const dir = makeTempDir("pd-char-blender-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// A stand-in for runBlenderAsync: records the call, writes the expected output into the stage.
function fakeRun({ out = "result.glb", bytes = glb(), seen = [] } = {}) {
  const run = async ({ bin, script, args, signal }) => {
    const stage = args[0];
    seen.push({ bin, script, stage, files: readdirSync(stage).sort(), signal });
    if (bytes) writeFileSync(join(stage, out), bytes);
    return { ok: true, result: { ok: true, out } };
  };
  return { run, seen };
}

// Re-expresses STOCK/tests/worker.test.mjs "worker rejects unknown scripts and malformed inputs
// before launch" against the blender-run runner.
test("the runner rejects unknown scripts and malformed inputs before launch", async (t) => {
  const { run, seen } = fakeRun();
  const blenderRun = characterBlenderRunner({ bin: BIN, stageRoot: workspace(t), run });
  const jpeg = Buffer.alloc(1);
  const params = Buffer.alloc(524291);
  await assert.rejects(blenderRun("export_fbx", { glb: jpeg }), /Invalid FBX/);
  await assert.rejects(blenderRun("render", { glb: Buffer.from("nope") }), /Invalid GLB/);
  await assert.rejects(
    blenderRun("edit_rig", { glb: glb(), params: Buffer.alloc(0) }),
    /Invalid rig/,
  );
  await assert.rejects(blenderRun("split_parts", { glb: glb() }), /Invalid split/);
  await assert.rejects(blenderRun("lantern", { jpeg, params }), /Invalid bake/);
  await assert.rejects(blenderRun("face_identity", { jpeg, params }), /Invalid bake/);
  for (const request of [
    { jpeg, params: params.subarray(1) },
    { jpeg: Buffer.alloc(0), params },
    { jpeg: Buffer.alloc(16777217), params },
    { jpeg: "file", params },
  ])
    await assert.rejects(blenderRun("bake_tint", request), /Invalid bake/);
  await assert.rejects(blenderRun("bake_tint", { jpeg, params, signal: AbortSignal.abort() }), {
    name: "AbortError",
  });
  const relative = characterBlenderRunner({ bin: "blender", stageRoot: workspace(t), run });
  await assert.rejects(relative("bake_tint", { jpeg, params }), /Absolute Blender path/);
  assert.equal(seen.length, 0, "nothing launched");
});

test("each job gets a fresh stage with only its inputs, the pinned script, and is removed after", async (t) => {
  const stageRoot = workspace(t);
  const { run, seen } = fakeRun({ out: "result.bin", bytes: Buffer.alloc(33554432) });
  const blenderRun = characterBlenderRunner({ bin: BIN, stageRoot, run });
  const out = await blenderRun("bake_tint", {
    jpeg: Buffer.alloc(9),
    params: Buffer.alloc(524291),
  });
  assert.equal(out.length, 33554432);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].files, ["atlas.jpg", "tint.bin"]);
  assert.ok(isAbsolute(seen[0].script));
  assert.match(
    seen[0].script.replaceAll("\\", "/"),
    /studio-plugins\/characters\/blender\/bake_tint\.py$/,
  );
  assert.equal(seen[0].bin, BIN);
  assert.equal(existsSync(seen[0].stage), false, "stage removed");
  assert.deepEqual(readdirSync(stageRoot), []);
  // Second job: a new stage directory.
  const rig = fakeRun();
  const second = characterBlenderRunner({ bin: BIN, stageRoot, run: rig.run });
  await second("edit_rig", { glb: glb(), params: Buffer.from("{}") }, {});
  await second("split_parts", { glb: glb(), params: Buffer.from("{}") });
  assert.deepEqual(rig.seen[0].files, ["edit.json", "model.glb"]);
  assert.deepEqual(rig.seen[1].files, ["model.glb", "parts.json"]);
  assert.notEqual(rig.seen[0].stage, rig.seen[1].stage);
  assert.deepEqual(Object.keys(JOB_SCRIPTS).sort(), [
    "bake_tint",
    "edit_rig",
    "export_fbx",
    "render",
    "split_parts",
  ]);
});

test("output checks are kept: missing, wrong-size and failed runs throw without diagnostics", async (t) => {
  const stageRoot = workspace(t);
  const jpeg = Buffer.alloc(9);
  const params = Buffer.alloc(524291);
  const wrong = characterBlenderRunner({
    bin: BIN,
    stageRoot,
    run: fakeRun({ out: "result.bin", bytes: Buffer.alloc(10) }).run,
  });
  await assert.rejects(wrong("bake_tint", { jpeg, params }), /Invalid worker output/);
  const missing = characterBlenderRunner({
    bin: BIN,
    stageRoot,
    run: fakeRun({ out: "result.png", bytes: null }).run,
  });
  await assert.rejects(missing("render", { glb: glb() }), /Invalid worker output/);
  const tiny = characterBlenderRunner({ bin: BIN, stageRoot, run: fakeRun({ bytes: glb(8) }).run });
  await assert.rejects(
    tiny("edit_rig", { glb: glb(), params: Buffer.from("{}") }),
    /Invalid worker output/,
  );
  const failed = characterBlenderRunner({
    bin: BIN,
    stageRoot,
    run: async () => ({ ok: false, reason: "blender exited 1: secret path" }),
  });
  await assert.rejects(failed("render", { glb: glb() }), (e) => {
    assert.equal(e.code, "BLENDER_EXIT");
    assert.doesNotMatch(e.message, /secret/);
    return true;
  });
  assert.deepEqual(readdirSync(stageRoot), []);
});

test("cancellation reaches the run and surfaces as AbortError", async (t) => {
  const stageRoot = workspace(t);
  const controller = new AbortController();
  let got = null;
  const run = async ({ signal }) => {
    got = signal;
    controller.abort();
    return { ok: false, reason: "cancelled" };
  };
  const blenderRun = characterBlenderRunner({ bin: BIN, stageRoot, run });
  await assert.rejects(blenderRun("render", { glb: glb() }, { signal: controller.signal }), {
    name: "AbortError",
  });
  assert.equal(got, controller.signal);
  assert.deepEqual(readdirSync(stageRoot), []);
});

test("recoverStages removes only stale job stages", (t) => {
  const stageRoot = workspace(t);
  const stale = join(stageRoot, `job-${"a".repeat(32)}`);
  mkdirSync(stale);
  writeFileSync(join(stale, "model.glb"), "x");
  writeFileSync(join(stageRoot, "keep.txt"), "keep");
  recoverStages(stageRoot);
  assert.equal(existsSync(stale), false);
  assert.equal(readFileSync(join(stageRoot, "keep.txt"), "utf8"), "keep");
});
