// characters-godot-proof-extensions — two steps after the ten checks of characters-godot-proof.mjs:
//   extensions   a publish that changed only the settings of a game effect reaches an exported game.
//                The game's pack reads them from manifest.json; the imported scene holds none.
//   old-runtime  (--old-runtime <tag>) the addon of an earlier release imports the same manifest and
//                passes the ten checks.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { judge, parseProof, runErrors } from "./characters-godot-proof-checks.mjs";
import { replaceRuntime } from "./characters-proof-runtime.mjs";
import { importArgs } from "./run-smoke.mjs";

export const LOOK_FILE = "look.gd";
export const ADDON = "addons/playdreams_characters";
const PRESET = "proof";

export const exportPresets = () => `[preset.0]

name="${PRESET}"
platform="Windows Desktop"
runnable=true
export_filter="all_resources"
include_filter="*.json"
exclude_filter=""
export_path=""

[preset.0.options]

`;

// Runs from the pack alone: the project folder is not its res://.
export const lookScript = () => `extends SceneTree

const Extensions := preload("res://${ADDON}/character_extensions.gd")


func _initialize() -> void:
	var spec: Dictionary = JSON.parse_string(FileAccess.get_file_as_string("res://proof-spec.json"))
	var id: String = spec["main"]
	var out := {"values": Extensions.values(id, spec["look"], spec["export"]),
		"unknown": Extensions.values(id, "local-none", spec["export"]),
		"nobody": Extensions.values("nobody", spec["look"], spec["export"]), "on_scene": []}
	var packed := load(spec["scenes"][id]) as PackedScene
	var scene := packed.instantiate() if packed else null
	out["scene"] = scene != null
	if scene:
		for key: StringName in scene.get_meta_list():
			if var_to_str(scene.get_meta(key)).contains(spec["look"]) or String(key).contains("extension"):
				out["on_scene"].append(String(key))
		scene.free()
	print("PROOF " + JSON.stringify(out))
	quit()
`;

const same = (a, b) =>
  Object.keys(a ?? {})
    .sort()
    .join() === Object.keys(b).sort().join() && Object.keys(b).every((key) => a[key] === b[key]);

/** Pure: what the exported game printed, against the values of the second publish. */
export function judgeLook({ proof, want, marked, exitCode }) {
  const wrong = [
    !marked && "the publish did not mark the model's .import file",
    !proof && `the exported game printed no PROOF line (exit ${exitCode})`,
    proof && !proof.scene && "the exported game could not load the character",
    proof &&
      !same(proof.values, want) &&
      `values ${JSON.stringify(proof.values)}, published ${JSON.stringify(want)}`,
    proof && !(same(proof.unknown, {}) && same(proof.nobody, {})) && "an unknown name gave values",
    proof?.on_scene?.length && `stored on the imported scene: ${proof.on_scene.join(", ")}`,
  ].filter(Boolean);
  return {
    id: "extensions",
    status: wrong.length ? "fail" : "pass",
    detail: wrong.length
      ? wrong.join("; ")
      : `a publish that changed only values: the exported game reads ${JSON.stringify(want)} from the manifest, none on the scene`,
  };
}

/** Publish other values, export the pack and run it. `run(args)` starts Godot once and waits. */
export async function extensionsCheck({ game, pub, run, glb }) {
  const want = await pub.republish();
  const sidecar = readFileSync(`${glb}.import`, "utf8");
  writeFileSync(join(game, "export_presets.cfg"), exportPresets());
  writeFileSync(join(game, LOOK_FILE), lookScript());
  const pack = join(game, "..", "game.pck");
  const made = run(["--headless", "--path", game, "--export-pack", PRESET, pack]);
  if (!existsSync(pack))
    return {
      id: "extensions",
      status: "fail",
      detail: `Godot exported no pack: ${runErrors(made.output)[0] ?? `exit ${made.exitCode}`}`,
    };
  const played = run(["--headless", "--main-pack", pack, "-s", `res://${LOOK_FILE}`]);
  return judgeLook({
    proof: parseProof(played.output),
    want,
    marked: sidecar.includes("playdreams_manifest"),
    exitCode: played.exitCode,
  });
}

/** The same project with the earlier addon, imported from nothing, through the ten checks. */
export function oldRuntimeCheck({ scratch, game, tag, files, run, runArgs, expect, tamper }) {
  const old = join(scratch, "old");
  mkdirSync(old);
  const skip = new Set(
    [".godot", "addons", "export_presets.cfg", LOOK_FILE].map((f) => join(game, f)),
  );
  cpSync(game, old, { recursive: true, filter: (path) => !skip.has(path) });
  replaceRuntime(join(old, ADDON), files);
  const imported = run(importArgs(old));
  const played = run(runArgs(old));
  const checks = judge({
    proof: parseProof(played.output),
    expect,
    tamper,
    errors: runErrors(`${imported.output}\n${played.output}`),
  });
  const failed = checks.filter((c) => c.status !== "pass");
  if (played.exitCode !== 0) failed.push({ id: "exit", detail: `Godot exited ${played.exitCode}` });
  return {
    id: "old-runtime",
    status: failed.length ? "fail" : "pass",
    detail: failed.length
      ? failed.map((c) => `${c.id}: ${c.detail}`).join("; ")
      : `the ${tag} addon imports the manifest with extension values and passes the ${checks.length} checks`,
  };
}
