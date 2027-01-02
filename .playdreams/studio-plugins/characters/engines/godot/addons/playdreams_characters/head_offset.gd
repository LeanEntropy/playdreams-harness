extends RefCounted

var _skeleton: Skeleton3D
var _bone: int
var _frames: Array[Quaternion] = []
var _base: Quaternion
var _applied := false


# The caller maps the reviewed glTF joint to this instance's imported bone.
func bind(scene: Node, take: String, joint: int, skeleton: Skeleton3D, bone: int) -> bool:
	reset()
	_frames.clear()
	var track: Dictionary = scene.get_meta("playdreams_head_offset", {})
	if track.get("version") != 1 or track.get("name") != take or track.get("node") != joint:
		return false
	if bone < 0 or bone >= skeleton.get_bone_count() or not scene.is_ancestor_of(skeleton) and scene != skeleton:
		return false
	var duration := int(track.get("dur", 0))
	var samples: Variant = track.get("frames")
	if track.get("fps") != 100 or duration < 1 or duration > 10 or track.get("dur") != duration:
		return false
	if not samples is Array or samples.size() != duration * 100 + 1:
		return false
	var rotations: Array[Quaternion] = []
	for sample in samples:
		if not sample is Array or sample.size() != 4:
			return false
		for component in sample:
			if not (component is float or component is int):
				return false
		var q := Quaternion(sample[0], sample[1], sample[2], sample[3])
		if not is_equal_approx(q.length_squared(), 1.0):
			return false
		rotations.append(q.normalized())
	_skeleton = skeleton
	_bone = bone
	_frames = rotations
	return true


func seek(seconds: float, evaluate_body: Callable = Callable()) -> void:
	if _frames.is_empty():
		return
	reset()
	if evaluate_body.is_valid():
		evaluate_body.call()
	_base = _skeleton.get_bone_pose_rotation(_bone)
	var frame := clampf(seconds * 100.0, 0.0, _frames.size() - 1)
	var i := floori(frame)
	var offset := _frames[i].slerp(_frames[mini(i + 1, _frames.size() - 1)], frame - i)
	_skeleton.set_bone_pose_rotation(_bone, (_base * offset).normalized())
	_applied = true


func reset() -> void:
	if _applied and is_instance_valid(_skeleton):
		_skeleton.set_bone_pose_rotation(_bone, _base)
	_applied = false
