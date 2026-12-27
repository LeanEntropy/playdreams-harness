// LIVE Godot proof that a republished character reaches the game when only the manifest changed (the
// GLB keeps its digest name and bytes). Godot reimports a file only when it or its .import sidecar
// changed, so the publisher must mark the sidecar. Opt-in like the other live proofs:
// PD_GODOT_LIVE=1 and GODOT_BIN naming a Godot 4.6+ binary; unasked it SKIPS, asked without an engine it FAILS.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { planPublish, publishTint } from "../studio-plugins/characters/plugin.mjs";
import { exportFox } from "../studio-plugins/characters/tests/builders.mjs";
import { gameFence } from "./characters-export-roots.mjs";
import { importSidecar } from "./characters-godot-proof-scene.mjs";
import { runGodotImport } from "./lib/godot-import.mjs";
import { liveGodot } from "./lib/godot-live-testkit.mjs";
import { makeTempDir } from "./lib/test-tmp.mjs";

const { bin: BIN, skip } = liveGodot();
const STOCK = fileURLToPath(new URL("../studio-plugins/characters/", import.meta.url));
const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const read = (path) => readFileSync(path, "utf8");

const READER = `extends SceneTree
func _init():
	var node = load(OS.get_cmdline_user_args()[0]).instantiate()
	var metas = {}
	for key in node.get_meta_list(): metas[key] = node.get_meta(key)
	print("META " + JSON.stringify(metas))
	quit()
`;
// The open editor rescans when its window gets focus. This plugin sends that same notification on
// request and reports once the scan and any reimport have finished.
const FOCUS = `@tool
extends EditorPlugin
var seen := ""
var idle := 0
func _process(_delta):
	var files := EditorInterface.get_resource_filesystem()
	idle = 0 if files.is_scanning() else idle + 1
	if idle < 30: return
	idle = 0
	if FileAccess.get_file_as_string("res://.done") != seen or not FileAccess.file_exists("res://.done"):
		FileAccess.open("res://.done", FileAccess.WRITE).store_string(seen)
	var ask := FileAccess.get_file_as_string("res://.ask") if FileAccess.file_exists("res://.ask") else ""
	if ask == "quit": get_tree().quit()
	elif ask != seen:
		seen = ask
		get_tree().root.propagate_notification(NOTIFICATION_APPLICATION_FOCUS_IN)
`;

// The same model under another digest: one extra key in the GLB's JSON chunk.
function variant(glb) {
  const end = 20 + glb.readUInt32LE(12);
  const doc = JSON.parse(glb.subarray(20, end).toString("utf8"));
  doc.asset.generator = "variant";
  let json = Buffer.from(JSON.stringify(doc));
  json = Buffer.concat([json, Buffer.alloc((4 - (json.length % 4)) % 4, 0x20)]);
  const out = Buffer.concat([glb.subarray(0, 20), json, glb.subarray(end)]);
  out.writeUInt32LE(out.length, 8);
  out.writeUInt32LE(json.length, 12);
  return out;
}

function project() {
  const root = makeTempDir("char-republish-");
  const game = join(root, "game");
  const out = join(game, "characters");
  const put = (rel, text) => {
    mkdirSync(dirname(join(game, rel)), { recursive: true });
    writeFileSync(join(game, rel), text);
  };
  mkdirSync(out, { recursive: true });
  const addon = "addons/playdreams_characters";
  cpSync(join(STOCK, "engines/godot", addon), join(game, addon), { recursive: true });
  put(
    "project.godot",
    'config_version=5\n[application]\nconfig/name="t"\n[editor_plugins]\nenabled=PackedStringArray("res://addons/focus/plugin.cfg")\n',
  );
  put(
    "addons/focus/plugin.cfg",
    '[plugin]\nname="focus"\ndescription=""\nauthor=""\nversion="1"\nscript="focus.gd"\n',
  );
  put("addons/focus/focus.gd", FOCUS);
  put("read.gd", READER);
  const spec = JSON.parse(read(join(STOCK, "fixtures/spring-reference.json"))).settings;
  const state = {
    glb: exportFox(readFileSync(join(STOCK, "fixtures/fox/revs/r0-legacy/model.glb"))),
    rev: "a",
    outfit: "a",
    extras: {
      sockets: { mouth: { bone: "Head", pos: [0, 1, 0], quat: [0, 0, 0, 1] } },
      loadouts: { A: { mode: "free", items: [] } },
      defaultLoadout: "A",
      springs: [
        {
          chain: spec.joints,
          stiffness: 10,
          damping: 1,
          gravity: [0, -1, 0],
          radius: 0,
          colliders: [],
        },
      ],
    },
  };
  const revision = () => `r1-${state.rev.repeat(64)}`;
  const review = () => ({
    character: "fox",
    lineage: {
      revision: revision(),
      parent: "r0-legacy",
      inputs: { glb: `sha256:${sha(state.glb)}`, outfitRev: state.outfit.repeat(64) },
      outputs: { glb: `sha256:${sha(state.glb)}` },
    },
  });
  const ctx = {
    config: { engine: "godot", enablePublish: true },
    paths: { projectRoot: root, exportRoots: { godot4: out } },
    contain: gameFence(game),
    generation: "republish",
    localJobs: { dispatch: (_c, _r, kind) => (kind === "job-review" ? review() : state.glb) },
    publishExtras: () => structuredClone(state.extras),
  };
  let approvals = 0;
  const publish = () => {
    const plan = planPublish(ctx, undefined, { job: `j-${"1".repeat(32)}`, revision: revision() });
    return publishTint(ctx, plan, `apr_${String(approvals++).padStart(24, "0")}`); // always a new one
  };
  const glbRel = () => `characters/fox/fox.${sha(state.glb)}.glb`;
  const sidecar = () => join(game, `${glbRel()}.import`);
  const metas = () => {
    const args = ["--headless", "--path", game, "-s", "read.gd", "--", `res://${glbRel()}`];
    const r = spawnSync(BIN, args, { encoding: "utf8", timeout: 120000, windowsHide: true });
    const line = /^META (.*)$/m.exec(r.stdout);
    assert.ok(line, `${r.stdout}\n${r.stderr}`);
    return JSON.parse(line[1]);
  };
  // The imported scene carries what the manifest says now, for every field the importer reads.
  const assertCurrent = (label) => {
    const entry = JSON.parse(read(join(out, "manifest.json"))).characters.fox;
    const got = metas();
    const want = {
      playdreams_revision: entry.rev,
      playdreams_outfit: entry.outfitRev,
      playdreams_sockets: entry.sockets,
      playdreams_loadouts: entry.loadouts,
      playdreams_springs: entry.springs,
      playdreams_default_loadout: entry.defaultLoadout,
      playdreams_face_clips: entry.faceClips,
    };
    for (const [key, value] of Object.entries(want))
      assert.deepEqual(got[key], value, `${label}: ${key}`);
  };
  return { root, game, out, put, state, publish, sidecar, metas, assertCurrent };
}

// One manifest-only change per published field.
const BLINK = { name: "blink", dur: 1, bytes: Buffer.from('{"name":"blink","dur":1}\n') };
const CHANGES = {
  socket: ({ extras }) => Object.assign(extras.sockets.mouth, { pos: [0, 2, 0] }),
  loadout: ({ extras }) => Object.assign(extras.loadouts, { B: { mode: "reserved", items: [] } }),
  spring: ({ extras }) => Object.assign(extras.springs[0], { stiffness: 77 }),
  "default loadout": ({ extras }) => Object.assign(extras, { defaultLoadout: "B" }),
  "face clip": ({ extras }) => Object.assign(extras, { faceClips: [BLINK] }),
  "revision and outfit": (state) => Object.assign(state, { rev: "b", outfit: "b" }),
  "a removed spring": ({ extras }) => Reflect.deleteProperty(extras, "springs"),
};

// `settle(label)` lets Godot notice the publish.
async function republishAll(p, settle) {
  const imports = () => /^Import (\d+)$/m.exec(read(join(p.game, "count.txt")))[1];
  await p.publish();
  await settle("catch-up"); // a sidecar from before the mark is imported once
  p.assertCurrent("catch-up");
  const caughtUp = Number(imports());
  for (const [label, change] of Object.entries(CHANGES)) {
    change(p.state);
    await p.publish();
    await settle(label);
    p.assertCurrent(label);
  }
  assert.equal(Number(imports()) - caughtUp, Object.keys(CHANGES).length, "one import each");
  const before = { imports: imports(), sidecar: read(p.sidecar()) };
  await p.publish(); // same data under a new approval
  await settle("unchanged");
  await settle("unchanged again");
  assert.deepEqual(
    { imports: imports(), sidecar: read(p.sidecar()) },
    before,
    "nothing changed: no reimport",
  );
}

async function started(t) {
  const p = project();
  t.after(() => rmSync(p.root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  // The game's own import script wraps the addon's and counts the imports.
  p.put("count.txt", "Import 0");
  p.put(
    "game_import.gd",
    `@tool
extends "res://addons/playdreams_characters/character_import.gd"
func _post_import(scene):
	var n := int(FileAccess.get_file_as_string("res://count.txt").get_slice(" ", 1)) + 1
	FileAccess.open("res://count.txt", FileAccess.WRITE).store_string("Import %d" % n)
	return super(scene)
`,
  );
  p.sidecarText = importSidecar().replace(
    "res://addons/playdreams_characters/character_import.gd",
    "res://game_import.gd",
  );
  const load = async () => {
    const r = await runGodotImport({ godotBin: BIN, projectDir: p.game, timeoutMs: 180000 });
    assert.equal(r.ok, true, r.reason);
  };
  await p.publish();
  writeFileSync(p.sidecar(), p.sidecarText);
  await load();
  p.assertCurrent("first import");
  return { p, load };
}

test("closed editor: the next command-line import brings every manifest-only change into the game", {
  skip,
}, async (t) => {
  const { p, load } = await started(t);
  const mine = ["game_import.gd", "read.gd", "project.godot"].map((f) => join(p.game, f));
  const was = mine.map(read);
  await republishAll(p, load);
  assert.deepEqual(mine.map(read), was, "the game's own files are untouched");

  // A project that is already stale: published without a mark, so the import saw nothing to do.
  const old = readFileSync(p.sidecar());
  p.state.extras.sockets.mouth.pos = [0, 3, 0];
  await p.publish();
  writeFileSync(p.sidecar(), old);
  await load();
  assert.deepEqual(p.metas().playdreams_sockets.mouth.pos, [0, 2, 0], "stale as before the fix");
  await p.publish();
  await load();
  p.assertCurrent("stale project, published again");

  // Rolled back to a model that was reimported while another one was bound (it then has no metas).
  const first = p.state.glb;
  const firstSidecar = p.sidecar();
  p.state.glb = variant(first);
  await p.publish();
  rmSync(join(p.game, ".godot"), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  await load();
  p.state.glb = first;
  assert.equal(p.sidecar(), firstSidecar);
  assert.equal(p.metas().playdreams_revision, undefined, "an unbound model has no metas");
  await p.publish();
  await load();
  p.assertCurrent("rollback");
});

test("open editor: focus after the publish brings every manifest-only change into the game", {
  skip,
}, async (t) => {
  const { p } = await started(t);
  const editor = spawn(BIN, ["--headless", "--editor", "--path", p.game], {
    windowsHide: true,
    stdio: "ignore",
  });
  const gone = new Promise((done) => editor.on("exit", done));
  const until = async (label) => {
    const limit = Date.now() + 120000;
    const done = join(p.game, ".done");
    while (!existsSync(done) || read(done) !== label) {
      assert.ok(
        Date.now() < limit && editor.exitCode === null,
        `the editor did not finish ${label}`,
      );
      await sleep(100);
    }
  };
  try {
    await until("");
    await republishAll(p, async (label) => {
      writeFileSync(join(p.game, ".ask"), label);
      await until(label);
    });
  } finally {
    writeFileSync(join(p.game, ".ask"), "quit");
    await Promise.race([gone, sleep(20000)]);
    if (editor.exitCode === null) editor.kill();
    await gone;
  }
});
