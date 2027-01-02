import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { blenderPreflight } from "./blender-bin.mjs";
import { classifyMeshes, facingAxis, glbVerdict, main } from "./blender-glb.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const mesh = (o) => ({
  name: "M",
  verts: 500,
  skinned: false,
  rigParent: false,
  textured: false,
  sizeRatio: 0.5,
  ...o,
});
const RIG = { joints: 5 };

test("a helper is found by ROLE: unskinned, not on the rig, untextured and small", () => {
  const roles = classifyMeshes(
    [
      mesh({ name: "Body", skinned: true, textured: true, sizeRatio: 1 }),
      // Same name and size as the helper, but skinned to the head: a legitimate eye.
      mesh({ name: "Icosphere.001", verts: 42, skinned: true, sizeRatio: 0.03 }),
      mesh({ name: "Hat", verts: 24, rigParent: true, sizeRatio: 0.1 }),
      mesh({ name: "Icosphere", verts: 42, sizeRatio: 0.03 }),
    ],
    RIG,
  );
  const by = Object.fromEntries(roles.map((r) => [r.name, r.role]));
  assert.deepEqual(by, {
    Body: "skinned",
    "Icosphere.001": "skinned",
    Hat: "attachment",
    Icosphere: "helper",
  });
});

test("a large or textured loose mesh is kept with a warning, never removed on a guess", () => {
  const roles = classifyMeshes(
    [
      mesh({ name: "Raft", sizeRatio: 0.9 }),
      mesh({ name: "Sign", textured: true, sizeRatio: 0.05 }),
    ],
    RIG,
  );
  assert.deepEqual(
    roles.map((r) => r.role),
    ["loose", "loose"],
  );
  assert.ok(roles.every((r) => /will not follow the rig/.test(r.reason)));
});

test("without a rig nothing is a helper; --keep and --remove override the classification", () => {
  assert.equal(classifyMeshes([mesh({ sizeRatio: 0.01 })], { joints: 0 })[0].role, "static");
  const roles = classifyMeshes(
    [mesh({ name: "Icosphere", sizeRatio: 0.03 }), mesh({ name: "Body", skinned: true })],
    RIG,
    { keep: ["Icosphere"], remove: ["Body"] },
  );
  assert.deepEqual(
    roles.map((r) => [r.role, r.remove]),
    [
      ["kept-by-user", false],
      ["removed-by-user", true],
    ],
  );
});

test("facing: Blender world XY maps to glTF axes (+Z is the glTF front)", () => {
  assert.equal(facingAxis([0, -1]), "+Z");
  assert.equal(facingAxis([0, 1]), "-Z");
  assert.equal(facingAxis([1, 0]), "+X");
  assert.equal(facingAxis([-0.9, 0.2]), "-X");
  assert.equal(facingAxis(null), null);
});

const state = (o = {}) => ({
  meshes: [
    { name: "Body", tris: 400 },
    { name: "Eye", tris: 80 },
  ],
  joints: 5,
  clips: [
    { name: "Idle", seconds: 1, travel: 0 },
    { name: "Walk", seconds: 1.2, travel: 0.01 },
  ],
  height: 1.7,
  minZ: 0,
  facing: [0, -1],
  ...o,
});
const plan = { remove: ["Icosphere"], keep: ["Body", "Eye"] };

test("the re-import passes when helpers are gone, survivors stay and scale, facing, clips hold", () => {
  const v = glbVerdict(state(), plan, { height: 1.7, facing: "+Z" });
  assert.equal(v.status, "pass", v.reason);
});

test("each re-import defect fails by name", () => {
  const cases = [
    [
      state({ meshes: [{ name: "Body" }, { name: "Eye" }, { name: "Icosphere" }] }),
      /Icosphere still present/,
    ],
    [state({ meshes: [{ name: "Body" }] }), /Eye was lost/],
    [state({ height: 1.9 }), /height 1\.9.* not 1\.7/],
    [state({ minZ: 0.2 }), /feet at z=0\.2/],
    [state({ facing: [1, 0] }), /faces \+X, not \+Z/],
    [state({ clips: [{ name: "Idle", seconds: 1, travel: 0 }] }), /clip Walk was lost/],
    [state({ joints: 4 }), /4 joints, the source had 5/],
  ];
  for (const [after, re] of cases) {
    const v = glbVerdict(after, plan, {
      height: 1.7,
      facing: "+Z",
      sourceJoints: 5,
      sourceClips: ["Idle", "Walk"],
    });
    assert.equal(v.status, "fail", String(re));
    assert.match(v.reason, re);
  }
});

test("--in-place fails a clip whose body travels, --expect-clips fails a missing clip", () => {
  const moving = state({ clips: [{ name: "Walk", seconds: 1, travel: 0.9 }] });
  assert.match(glbVerdict(moving, plan, { inPlace: true }).reason, /Walk travels 0\.9 m/);
  assert.match(
    glbVerdict(state(), plan, { expectClips: ["Run"] }).reason,
    /expected clip Run is missing/,
  );
});

test("usage errors fail before Blender is looked for", () => {
  assert.equal(main([]), 1);
  assert.equal(main(["clean", "--model", "a.glb"]), 1);
  assert.equal(main(["clean", "--model", "a.glb", "--out", "b.fbx"]), 1);
  assert.equal(main(["clean", "--model", "a.glb", "--out", "b.glb", "--facing", "up"]), 1);
  assert.equal(main(["clean", "--model", "a.glb", "--out", "b.glb", "--height", "-1"]), 1);
  assert.equal(main(["inspect", "--model", "a.glb", "--timeout-sec", "0"]), 1);
});

// The fixture: a rig 3.4 m tall facing Blender +X (glTF +X), skinned body, an eye that is a
// 42-vert icosphere skinned to the head (must survive), a hat parented to the head bone (must
// survive), the generator's 42-vert "Icosphere" helper loose at the origin (must go), and two
// clips, Idle in place and Walk with travel.
const FIXTURE_PY = String.raw`
import bpy, bmesh, sys
out = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
arm_data = bpy.data.armatures.new("Rig")
arm = bpy.data.objects.new("Rig", arm_data)
sc.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
def bone(n, h, t, parent=None):
    b = arm_data.edit_bones.new(n); b.head = h; b.tail = t
    if parent: b.parent = arm_data.edit_bones[parent]
    return b
bone("spine", (0, 0, 1.0), (0, 0, 2.6))
bone("head", (0, 0, 2.6), (0, 0, 3.2), "spine")
bone("foot.L", (0.0, 0.3, 0.3), (0.15, 0.3, 0.05), "spine")
bone("toe.L", (0.15, 0.3, 0.05), (0.4, 0.3, 0.05), "foot.L")
bpy.ops.object.mode_set(mode="OBJECT")
def mk(name, build, group=None, loc=(0, 0, 0)):
    me = bpy.data.meshes.new(name); bm = bmesh.new(); build(bm); bm.to_mesh(me); bm.free()
    o = bpy.data.objects.new(name, me); sc.collection.objects.link(o); o.location = loc
    if group:
        vg = o.vertex_groups.new(name=group); vg.add(list(range(len(me.vertices))), 1.0, "REPLACE")
        m = o.modifiers.new("Armature", "ARMATURE"); m.object = arm; o.parent = arm
    return o
def sphere(r, z):
    def f(bm):
        bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=8, radius=r)
        bmesh.ops.scale(bm, vec=(0.5, 0.5, 1.7 / r), verts=bm.verts)
        bmesh.ops.translate(bm, vec=(0, 0, z), verts=bm.verts)
    return f
def ico(r):
    return lambda bm: bmesh.ops.create_icosphere(bm, subdivisions=1, radius=r)
mk("Body", sphere(1.0, 1.7), "spine")
mk("Icosphere.001", ico(0.05), "head", loc=(0.3, 0.1, 3.0))
hat = mk("Hat", lambda bm: bmesh.ops.create_cube(bm, size=0.3))
hat.parent = arm; hat.parent_type = "BONE"; hat.parent_bone = "head"; hat.location = (0, 0.05, 0)
mk("Icosphere", ico(0.05))
arm.animation_data_create()
pb = arm.pose.bones["spine"]
for name, frames, move in (("Idle", 20, 0.0), ("Walk", 30, 2.0)):
    act = bpy.data.actions.new(name)
    arm.animation_data.action = act
    pb.location = (0, 0, 0); pb.keyframe_insert("location", frame=1)
    pb.location = (move, 0, 0); pb.keyframe_insert("location", frame=frames)
    pb.location = (0, 0, 0)
    tr = arm.animation_data.nla_tracks.new(); tr.name = name
    tr.strips.new(name, 1, act)
    arm.animation_data.action = None
bpy.ops.export_scene.gltf(filepath=out, export_format="GLB", export_animation_mode="ACTIONS")
print('PD_RESULT {"ok":true}')
`;

const pre = blenderPreflight();
test("real Blender: clean a rigged GLB: helper gone by role, eye and hat kept, 1.7 m, faces +Z, clips intact", {
  skip: !pre.ok && "Blender not installed",
  timeout: 600000,
}, async () => {
  const { runBlender } = await import("./blender-run.mjs");
  const dir = makeTempDir("pd-glb-test-");
  const py = join(dir, "fixture.py");
  writeFileSync(py, FIXTURE_PY);
  const src = join(dir, "hero.glb");
  const made = runBlender({ bin: pre.bin, script: py, args: [src] });
  assert.ok(made.ok, made.reason);
  const out = join(dir, "game", "hero.glb");
  const report = join(dir, "report.json");
  const code = main([
    "clean",
    "--model",
    src,
    "--out",
    out,
    "--height",
    "1.7",
    "--facing",
    "+Z",
    "--expect-clips",
    "Idle,Walk",
    "--report",
    report,
  ]);
  const r = JSON.parse(readFileSync(report, "utf8"));
  assert.equal(code, 0, JSON.stringify(r.verdict));
  assert.ok(existsSync(out));
  const names = r.after.meshes.map((m) => m.name).sort();
  assert.deepEqual(names, ["Body", "Hat", "Icosphere.001"]);
  assert.equal(facingAxis(r.after.facing), "+Z");
  assert.ok(Math.abs(r.after.height - 1.7) < 0.017, String(r.after.height));
  assert.ok(Math.abs(r.after.minZ) < 0.001, String(r.after.minZ));
  assert.deepEqual(r.after.clips.map((c) => c.name).sort(), ["Idle", "Walk"]);
  const walk = r.after.clips.find((c) => c.name === "Walk");
  assert.ok(walk.travel > 0.5, `Walk travel ${walk.travel}`);
  // The same model with --in-place: the walking clip travels, so nothing lands in the game.
  const out2 = join(dir, "game", "hero2.glb");
  assert.equal(main(["clean", "--model", src, "--out", out2, "--in-place"]), 1);
  assert.equal(existsSync(out2), false);
});
