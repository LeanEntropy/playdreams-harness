// characters-godot-proof-scene — the Godot side of characters-godot-proof.mjs: the throwaway
// project.godot, the .import sidecar that binds each published GLB to the addon's import script, and
// the `-s` SceneTree script. The script reads its inputs from res://proof-spec.json (never from code
// text, so no GLB name reaches GDScript source), drives the published scenes with the installed addon
// and prints ONE `PROOF <json>` line of raw values read back from Godot. The runner judges them.

export const SPEC_FILE = "proof-spec.json";
export const SCRIPT_FILE = "proof.gd";

export const projectGodot = () =>
  ["config_version=5", "", "[application]", "", 'config/name="characters-godot-proof"', ""].join(
    "\n",
  );

// Embedded textures stay uncompressed so the eye atlas can read and blend the albedo (INTEGRATION.md
// "Godot Low eye playback": lossless, readable, uncompressed).
export const importSidecar = () =>
  [
    "[remap]",
    "",
    'importer="scene"',
    "importer_version=1",
    "",
    "[params]",
    "",
    'import_script/path="res://addons/playdreams_characters/character_import.gd"',
    "gltf/embedded_image_handling=3",
    "",
  ].join("\n");

// Frames: settle the springs for SETTLE frames, jolt the root, then watch for WATCH frames (3 s).
export const SPRING_FRAMES = { settle: 120, watch: 180 };

const body = `extends SceneTree

const EyeAtlas := preload("res://addons/playdreams_characters/eye_atlas.gd")
const HeadOffset := preload("res://addons/playdreams_characters/head_offset.gd")
const LoadoutScript := preload("res://addons/playdreams_characters/character_loadout.gd")
const SpringsScript := preload("res://addons/playdreams_characters/character_springs.gd")
const META := ["playdreams_character", "playdreams_revision", "playdreams_outfit", "playdreams_sha256",
	"playdreams_clips", "playdreams_sockets", "playdreams_loadouts", "playdreams_springs",
	"playdreams_face_clips", "playdreams_default_loadout"]
const SETTLE := __SETTLE__
const WATCH := __WATCH__

var spec: Dictionary
var out := {}
var scenes := {}
var frame := 0
var fox: Node3D
var skeleton: Skeleton3D
var loadout: Node3D
var changed: Array = []
var tip := -1
var baseline := Vector3.ZERO
var tip_pose := Vector3.ZERO
var deviations: Array = []


func _initialize() -> void:
	spec = JSON.parse_string(FileAccess.get_file_as_string("res://__SPEC__"))
	for id: String in spec["scenes"]:
		var packed := load(spec["scenes"][id]) as PackedScene
		var node: Node = packed.instantiate() if packed else null
		scenes[id] = node
		if node:
			get_root().add_child(node)
	out["metas"] = _metas()
	fox = scenes[spec["main"]] as Node3D
	skeleton = _first(fox, "Skeleton3D") as Skeleton3D
	out["bones"] = skeleton.get_bone_count() if skeleton else -1
	out["clips"] = _clips(fox)
	_face(scenes[spec["greeting"]["id"]])
	_eyes(scenes[spec["winks"]["id"]])
	skeleton.reset_bone_poses()
	# Off-rest pose, so the socket follows a moved bone rather than its rest.
	var socket_bone := skeleton.find_bone(spec["socket"]["bone"])
	if socket_bone >= 0:
		skeleton.set_bone_pose_rotation(socket_bone, Quaternion(Vector3(0.3, 1, 0.2).normalized(), 0.6))
	# Modified (spring) poses are only visible while the skeleton emits skeleton_updated.
	skeleton.skeleton_updated.connect(_on_skeleton_updated)
	loadout = LoadoutScript.new()
	fox.add_child(loadout)
	loadout.loadout_changed.connect(func(loadout_name: StringName) -> void: changed.append(String(loadout_name)))
	out["loadout"] = {"setup": loadout.setup(skeleton, _entry(fox), spec["export"])}
	out["loadout"]["carry"] = loadout.apply_loadout(StringName(spec["loadouts"]["carry"]))


func _process(_delta: float) -> bool:
	frame += 1
	if frame == 3:
		_socket()
		out["loadout"]["placed_carry"] = _placed()
		out["loadout"]["free"] = loadout.apply_loadout(StringName(spec["loadouts"]["free"]))
		out["loadout"]["placed_free"] = _placed()
		out["loadout"]["current"] = String(loadout.current_loadout())
		out["loadout"]["changed"] = changed
		var simulator: SpringBoneSimulator3D = SpringsScript.build(skeleton, fox.get_meta("playdreams_springs", []))
		out["springs"] = {"built": simulator != null}
		tip = skeleton.find_bone(spec["tip"])
		if simulator == null or tip < 0:
			return _finish()
	elif frame == 3 + SETTLE:
		baseline = tip_pose
		fox.position += Vector3(spec["jolt"], 0, 0)
	elif frame > 3 + SETTLE:
		var moved := skeleton.global_transform.basis * (tip_pose - baseline)
		deviations.append(moved.length())
		if frame >= 3 + SETTLE + WATCH:
			out["springs"]["deviations"] = deviations
			return _finish()
	return false


func _on_skeleton_updated() -> void:
	if tip >= 0:
		tip_pose = skeleton.get_bone_global_pose(tip).origin


func _finish() -> bool:
	print("PROOF " + JSON.stringify(out))
	return true


func _first(node: Node, type: String) -> Node:
	if node == null:
		return null
	var found := node.find_children("*", type, true, false)
	return found[0] if found.size() else null


func _metas() -> Dictionary:
	var metas := {}
	for id: String in scenes:
		var values := {}
		if scenes[id]:
			for key: String in META:
				if scenes[id].has_meta(key):
					values[key] = scenes[id].get_meta(key)
		metas[id] = values
	return metas


func _entry(node: Node) -> Dictionary:
	return {"sockets": node.get_meta("playdreams_sockets", {}), "loadouts": node.get_meta("playdreams_loadouts", {}),
		"defaultLoadout": node.get_meta("playdreams_default_loadout", "")}


# Every clip, looped, at a fixed 1/60 s tick for two full loops plus one tick.
func _clips(node: Node) -> Array:
	var player := _first(node, "AnimationPlayer") as AnimationPlayer
	var rows: Array = []
	if player == null or skeleton == null:
		return rows
	player.callback_mode_process = AnimationMixer.ANIMATION_CALLBACK_MODE_PROCESS_MANUAL
	for clip: StringName in player.get_animation_list():
		var animation := player.get_animation(clip)
		animation.loop_mode = Animation.LOOP_LINEAR
		skeleton.reset_bone_poses()
		var rest := _pose()
		player.play(clip)
		var ticks := ceili(animation.length * 2.0 * 60.0) + 1
		var loops := 0
		var last := 0.0
		var moved := 0.0
		for i in ticks:
			player.advance(1.0 / 60.0)
			if player.current_animation_position < last:
				loops += 1
			last = player.current_animation_position
			moved = maxf(moved, _distance(rest, _pose()))
		player.stop()
		rows.append({"name": String(clip), "length": animation.length, "ticks": ticks, "loops": loops, "moved": moved})
	return rows


func _pose() -> Array:
	var pose: Array = []
	for i in skeleton.get_bone_count():
		pose.append(skeleton.get_bone_pose_rotation(i))
	return pose


func _distance(a: Array, b: Array) -> float:
	var most := 0.0
	for i in a.size():
		most = maxf(most, (a[i] as Quaternion).angle_to(b[i]))
	return most


# The morph take drives the blend shape; the head offset composes over the held body clip.
func _face(node: Node) -> void:
	var face: Dictionary = spec["greeting"]
	var player := _first(node, "AnimationPlayer") as AnimationPlayer
	var head := node.find_child(face["mesh"], true, false) as MeshInstance3D
	var rig := _first(node, "Skeleton3D") as Skeleton3D
	out["face"] = []
	out["head"] = []
	if player == null or head == null or rig == null:
		return
	player.callback_mode_process = AnimationMixer.ANIMATION_CALLBACK_MODE_PROCESS_MANUAL
	var shape := head.find_blend_shape_by_name(face["shape"])
	player.play(face["take"])
	for t: float in face["morph_times"]:
		player.seek(t, true)
		out["face"].append({"t": t, "weight": head.get_blend_shape_value(shape) if shape >= 0 else null})
	player.stop()
	var bone := rig.find_bone(face["bone"])
	var offset := HeadOffset.new()
	var hold: float = face["hold"]
	player.play(face["body"])
	player.seek(hold, true)
	var body_rotation := rig.get_bone_pose_rotation(bone)
	out["head_bound"] = offset.bind(node, face["take"], int(face["joint"]), rig, bone)
	for t: float in face["head_times"]:
		offset.seek(t, func() -> void: player.seek(hold, true))
		var local := body_rotation.inverse() * rig.get_bone_pose_rotation(bone)
		out["head"].append({"t": t, "deg": rad_to_deg(local.get_angle())})
	offset.reset()
	player.stop()


func _eyes(node: Node) -> void:
	var eyes: Dictionary = spec["winks"]
	var head := node.find_child(eyes["mesh"], true, false) as MeshInstance3D
	out["eyes"] = []
	if head == null:
		out["eyes_bound"] = false
		return
	out["open"] = _pixels(head.get_active_material(0) as BaseMaterial3D)
	var lids := EyeAtlas.new()
	out["eyes_bound"] = lids.bind(node, head)
	if not out["eyes_bound"]:
		return
	for t: float in eyes["times"]:
		var bits: int = lids.seek(t)
		out["eyes"].append({"t": t, "bits": bits, "pixels": _pixels(head.get_surface_override_material(0) as BaseMaterial3D)})
	lids.release()


func _pixels(material: BaseMaterial3D) -> Array:
	if material == null or material.albedo_texture == null:
		return []
	var image := material.albedo_texture.get_image()
	var rows: Array = []
	for index in [0, 1]:
		var c := image.get_pixel(index % image.get_width(), index / image.get_width())
		rows.append([c.r8, c.g8, c.b8])
	return rows


func _socket() -> void:
	var socket: Dictionary = spec["socket"]
	var holder := loadout.socket_offset(socket["name"]) as Node3D
	var bone := skeleton.find_bone(socket["bone"])
	if holder == null or bone < 0:
		out["socket"] = {"found": false}
		return
	var p: Array = socket["pos"]
	var q: Array = socket["quat"]
	var local := Transform3D(Basis(Quaternion(q[0], q[1], q[2], q[3]).normalized()), Vector3(p[0], p[1], p[2]))
	var want := skeleton.global_transform * skeleton.get_bone_global_pose(bone) * local
	var got := holder.global_transform
	var basis_error := 0.0
	for axis in 3:
		basis_error = maxf(basis_error, (got.basis[axis] - want.basis[axis]).length())
	out["socket"] = {"found": true, "pos_error": (got.origin - want.origin).length(), "basis_error": basis_error}


func _placed() -> int:
	var holder := loadout.socket_offset(spec["socket"]["name"]) as Node3D
	return holder.get_child_count() if holder else -1
`;

/** The `-s` script text: no input of the run is interpolated into it, only the frame budget. */
export function proofScript() {
  return body
    .replace("__SETTLE__", String(SPRING_FRAMES.settle))
    .replace("__WATCH__", String(SPRING_FRAMES.watch))
    .replace("__SPEC__", () => SPEC_FILE);
}
