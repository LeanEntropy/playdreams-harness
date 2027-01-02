extends RefCounted

# One player per instance. The host resolves the reviewed glTF head.
var _head: MeshInstance3D
var _previous: Material
var _local: BaseMaterial3D
var _atlas: Dictionary
var _frames: Array
var _open: Image
var _textures: Dictionary
var _current := -1


func bind(scene: Node, head: MeshInstance3D) -> bool:
	var binding: Dictionary = scene.get_meta("playdreams_eye_atlas", {})
	if binding.is_empty() or is_instance_valid(_head) or not scene.is_ancestor_of(head):
		return false
	if not head.mesh or head.mesh.get_surface_count() != 1 or head.material_override:
		return false
	var base := head.get_active_material(0) as BaseMaterial3D
	if not base or not base.albedo_texture:
		return false
	var atlas: Dictionary = binding["atlas"]
	var track: Dictionary = atlas["playback"]
	if track["version"] != 1 or track["fps"] != 100 or track["frames"].size() != track["dur"] * 100 + 1:
		return false
	var image := base.albedo_texture.get_image()
	if not image or image.is_compressed():
		return false
	image.convert(Image.FORMAT_RGBA8)
	for side in ["left", "right"]:
		for row in atlas[side]:
			if row[0] < 0 or row[0] >= image.get_width() * image.get_height():
				return false
	_open = image
	_atlas = atlas
	_frames = track["frames"]
	_head = head
	_previous = head.get_surface_override_material(0)
	_local = base.duplicate() as BaseMaterial3D
	_textures = {0: base.albedo_texture}
	head.set_surface_override_material(0, _local)
	reset()
	return true


func seek(seconds: float) -> int:
	if not is_instance_valid(_head) or not is_finite(seconds):
		return -1
	var time := clampf(seconds, 0.0, (_frames.size() - 1) / 100.0)
	var tick := roundi(time * 100.0)
	if tick / 100.0 > time:
		tick -= 1
	return _apply(int(_frames[tick]))


func reset() -> int:
	return _apply(0) if is_instance_valid(_head) else -1


func release() -> void:
	if is_instance_valid(_head) and _head.get_surface_override_material(0) == _local:
		_head.set_surface_override_material(0, _previous)
	_head = null
	_previous = null
	_local = null
	_open = null
	_textures.clear()
	_frames = []
	_atlas = {}
	_current = -1


func _apply(bits: int) -> int:
	if bits == _current:
		return bits
	if not _textures.has(bits):
		var pixels := _open.get_data()
		if bits & 1:
			_blend(pixels, _atlas["left"])
		if bits & 2:
			_blend(pixels, _atlas["right"])
		var image := Image.create_from_data(_open.get_width(), _open.get_height(), _open.has_mipmaps(), Image.FORMAT_RGBA8, pixels)
		if image.has_mipmaps():
			image.generate_mipmaps()
		_textures[bits] = ImageTexture.create_from_image(image)
	_local.albedo_texture = _textures[bits]
	_current = bits
	return bits


func _blend(pixels: PackedByteArray, mask: Array) -> void:
	for row in mask:
		for channel in 3:
			var offset := int(row[0]) * 4 + channel
			var value := float(pixels[offset])
			value += (float(row[channel + 2]) - value) * float(row[1])
			# Match Uint8ClampedArray rounding after each overlapping row.
			var lower := floori(value)
			if value - lower > 0.5 or (value - lower == 0.5 and lower % 2 == 1):
				lower += 1
			pixels[offset] = lower
