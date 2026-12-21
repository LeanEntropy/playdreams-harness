## Frame pipeline: `.playdreams/agent-extensions/_video-to-frames.md`.
class_name SpriteDeath
extends Sprite2D
## One-shot frame animation — the NON-LOOPING half of the frame-sequence convention.
## Plays ONCE at a world position, then frees itself. Same load-until-missing folder
## contract as [SpriteLoop] ([code]f_001.png[/code], [code]f_002.png[/code], …).
##
## Spawn with [method play]. Three things are easy to get wrong:
## [br]- Parent it to the ROOM, not the dying entity — that entity is about to
##   [method Node.queue_free], which would take the death animation with it.
## [br]- The position offset IS registration: if the live sprite's body centroid sits 7px
##   above its node origin, pass [code]global_position + Vector2(0, -7)[/code].
## [br]- [code]offset_y[/code] feet-anchors a CENTRED death sheet, or the corpse floats
##   or sinks (see `jen-frames-register.mjs` [code]feetAnchorOffsetY[/code]).

## Loaded sheets, shared by every death of that type. Without this, each death paid a full
## synchronous load of its folder ON the frame it died: a measured 219ms (13 dropped frames
## at 60fps) for a 70-frame/11MB set. Godot's own resource cache hides it after the first
## kill, which is exactly why it presents as a mysterious one-off spike and gets
## misattributed to particles. Prewarm at SPAWN instead.
static var _cache: Dictionary = {}
static var _requested: Dictionary = {}

var _frames: Array[Texture2D] = []
var _i: int = 0
var _t: float = 0.0
var _interval: float = 0.066
var _dir: String = ""
var _hold_last: bool = false  ## freeze on the final frame (a persistent wreck) instead of freeing


static func play(
	world: Node,
	at: Vector2,
	frames_dir: String,
	fps: float = 15.0,
	sprite_scale: float = 1.0,
	z: int = 45,
	flip: bool = false,
	offset_y: float = 0.0,
	hold_last: bool = false
) -> void:
	if world == null:
		return
	var d := SpriteDeath.new()
	d._dir = frames_dir
	d._interval = 1.0 / maxf(fps, 0.001)
	d._hold_last = hold_last
	d.scale = Vector2(sprite_scale, sprite_scale)
	d.flip_h = flip  # match which way the dying body was facing
	d.offset = Vector2(0.0, offset_y)
	d.z_index = z
	d.texture_filter = TEXTURE_FILTER_NEAREST
	world.add_child(d)
	d.global_position = at  # set BEFORE _begin so it plays where the entity fell
	d._begin()


## Playback length (seconds) of the sequence in [param dir] at [param fps] — lets a dying
## entity hold off its died signal / free until the animation has actually finished.
static func clip_duration(dir: String, fps: float) -> float:
	if _cache.has(dir):
		return float((_cache[dir] as Array).size()) / maxf(fps, 0.001)
	var n: int = 0
	while ResourceLoader.exists(dir.path_join("f_%03d.png" % (n + 1))):
		n += 1
	return float(n) / maxf(fps, 0.001)


## Start loading a sheet in the BACKGROUND. Call from the entity's [code]_ready[/code] —
## spawn is already a loading moment, whereas the frame it dies on is the worst possible
## time to stall. Cheap to call repeatedly; only the first call per folder does work.
static func prewarm(dir: String) -> void:
	if dir.is_empty() or _requested.has(dir) or _cache.has(dir):
		return
	_requested[dir] = true
	var i: int = 1
	while true:
		var p: String = dir.path_join("f_%03d.png" % i)
		if not ResourceLoader.exists(p):
			break
		ResourceLoader.load_threaded_request(p)
		i += 1


## Frames for [param dir], loaded once and shared by every later one-shot of that type.
## Blocks only if [method prewarm] never ran (or hasn't finished).
static func frames_for(dir: String) -> Array[Texture2D]:
	if _cache.has(dir):
		return _cache[dir]
	var out: Array[Texture2D] = []
	var i: int = 1
	while true:
		var p: String = dir.path_join("f_%03d.png" % i)
		if not ResourceLoader.exists(p):
			break
		out.append(load(p))
		i += 1
	_cache[dir] = out
	return out


func _begin() -> void:
	_frames = frames_for(_dir)
	if _frames.is_empty():
		queue_free()
		return
	texture = _frames[0]
	set_process(true)


func _process(dt: float) -> void:
	_t += dt
	if _t < _interval:
		return
	_t -= _interval
	_i += 1
	if _i >= _frames.size():
		if _hold_last:
			# Freeze on the final frame as a persistent decal (e.g. a smoking wreck).
			_i = _frames.size() - 1
			texture = _frames[_i]
			set_process(false)
			return
		queue_free()  # played through once -> gone
		return
	texture = _frames[_i]
