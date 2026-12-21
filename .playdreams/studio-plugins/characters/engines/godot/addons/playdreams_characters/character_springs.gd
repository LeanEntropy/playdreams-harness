class_name PlayDreamsCharacterSprings
extends RefCounted

## Builds one SpringBoneSimulator3D (Godot 4.4+) from a manifest v2 "springs" array and adds it as a
## child of the skeleton. Each spring is one setting: chain[0] is the root bone, the last chain bone
## the end bone (extended by its own rest length). Each collider becomes a child
## SpringBoneCollisionSphere3D. Units are metres, glTF Y up, so radii, offsets and gravity map 1:1.
## The studio solver runs fixed 120 Hz substeps; stiffness and damping convert at that step (README).

const SOLVER_HZ := 120.0


static func build(skeleton: Skeleton3D, springs: Array) -> SpringBoneSimulator3D:
	if not is_instance_valid(skeleton) or springs.is_empty():
		return null
	for spring: Variant in springs:
		if not _valid(skeleton, spring):
			return null
	var simulator := SpringBoneSimulator3D.new()
	simulator.name = "PlayDreamsSprings"
	skeleton.add_child(simulator)
	simulator.set_setting_count(springs.size())
	for index in springs.size():
		var spring: Dictionary = springs[index]
		var chain: Array = spring["chain"]
		var end_bone: String = chain[chain.size() - 1]
		simulator.set_root_bone_name(index, chain[0])
		simulator.set_end_bone_name(index, end_bone)
		simulator.set_extend_end_bone(index, true)
		var end_index := skeleton.find_bone(end_bone)
		simulator.set_end_bone_length(index, skeleton.get_bone_rest(end_index).origin.length())
		var tuned := godot_settings(spring)
		simulator.set_stiffness(index, tuned["stiffness"])
		simulator.set_drag(index, tuned["drag"])
		simulator.set_gravity(index, tuned["gravity"])
		simulator.set_gravity_direction(index, tuned["gravity_direction"])
		simulator.set_radius(index, float(spring["radius"]))
		simulator.set_enable_all_child_collisions(index, true)
		for collider: Dictionary in spring["colliders"]:
			var sphere := SpringBoneCollisionSphere3D.new()
			simulator.add_child(sphere)
			sphere.bone_name = collider["bone"]
			var offset: Array = collider["offset"]
			sphere.position_offset = Vector3(offset[0], offset[1], offset[2])
			sphere.radius = float(collider["radius"])
	return simulator


## Studio units to SpringBoneSimulator3D: the studio pulls stiffness * dt^2 and decays velocity by
## exp(-damping * dt) per 1/120 s substep; Godot applies stiffness * delta and keeps (1 - drag).
static func godot_settings(spring: Dictionary) -> Dictionary:
	var gravity_values: Array = spring["gravity"]
	var gravity := Vector3(gravity_values[0], gravity_values[1], gravity_values[2])
	var magnitude := gravity.length()
	return {
		"stiffness": float(spring["stiffness"]) / SOLVER_HZ,
		"drag": clampf(1.0 - exp(-float(spring["damping"]) / SOLVER_HZ), 0.0, 1.0),
		"gravity": magnitude / SOLVER_HZ,
		"gravity_direction": gravity / magnitude if magnitude > 0.0 else Vector3.DOWN,
	}


static func _valid(skeleton: Skeleton3D, spring: Variant) -> bool:
	if not spring is Dictionary:
		return false
	var chain: Variant = spring.get("chain")
	if not chain is Array or chain.size() < 2:
		return false
	for bone: Variant in chain:
		if not bone is String or skeleton.find_bone(bone) < 0:
			return false
	# A chain is one parent line: each bone is a descendant of the one before it.
	for i in range(1, chain.size()):
		var ancestor := skeleton.get_bone_parent(skeleton.find_bone(chain[i]))
		while ancestor >= 0 and ancestor != skeleton.find_bone(chain[i - 1]):
			ancestor = skeleton.get_bone_parent(ancestor)
		if ancestor < 0:
			return false
	for field in ["stiffness", "damping", "radius"]:
		if not (spring.get(field) is float or spring.get(field) is int):
			return false
	var gravity: Variant = spring.get("gravity")
	if not gravity is Array or gravity.size() != 3:
		return false
	var colliders: Variant = spring.get("colliders")
	if not colliders is Array:
		return false
	for collider: Variant in colliders:
		if not collider is Dictionary or not collider.get("bone") is String:
			return false
		if skeleton.find_bone(collider["bone"]) < 0 or not collider.get("offset") is Array:
			return false
		if collider["offset"].size() != 3 or not (collider.get("radius") is float or collider.get("radius") is int):
			return false
	return true
