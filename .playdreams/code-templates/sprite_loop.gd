## Frame pipeline: `.playdreams/agent-extensions/_video-to-frames.md`.
class_name SpriteLoop
extends Sprite2D
## Drop-in frame-sequence player — the LOOPING half of the harness's
## frame-sequence animation convention.
##
## Loads numbered PNG frames ([code]f_001.png[/code], [code]f_002.png[/code], …) from
## [member frames_dir] until one is MISSING, then cycles them at [member fps]. No
## [SpriteFrames] resource to maintain: add frames and they animate, remove them and it
## degrades to a still instead of crashing. That drop-in property is why contiguous
## numbering from 001 is mandatory — a gap silently truncates the animation.
##
## Use this for a painted/generated character loop (idle, walk, hover). For ambient or
## procedural motion — particles, breathing, UI juice — use the engine's own
## [code]_draw[/code]/[code]_process[/code] VFX recipes instead; they need no art.

@export_dir var frames_dir: String = "res://art/anim/example/"
@export var fps: float = 8.0
@export var autoplay: bool = true
## When true, honours a global `Settings.reduce_motion` autoload if the project has one.
@export var respect_reduce_motion: bool = true
## Held while paused (e.g. a standing stance when not moving). Null -> frame 0.
@export var rest_texture: Texture2D
## Frames BEFORE this index play once as a lead-in (e.g. a "start running" launch),
## then playback loops [code]loop_start … end[/code]. 0 = loop the whole sequence.
@export var loop_start: int = 0
## Per-instance random hold on frame 0 before playback begins (seconds). Desyncs a
## swarm so they don't all start the lead-in / loop in lockstep. 0 = no delay.
@export var start_delay_max: float = 0.0

## Externally toggleable playback. While false, holds the rest frame. Drive it from the
## controller — e.g. a character's legs walk while moving and snap to a stance on stop.
var playing: bool = true:
	set(value):
		if playing == value:
			return
		playing = value
		if not playing:
			_show_rest()

var _frames: Array[Texture2D] = []
var _i: int = 0
var _t: float = 0.0
var _interval: float = 0.125
var _start_delay: float = 0.0


func _ready() -> void:
	texture_filter = TEXTURE_FILTER_NEAREST  # crisp logical-resolution pixels, no blur
	_interval = 1.0 / maxf(fps, 0.001)
	_frames = _load_frames(frames_dir)
	if not _frames.is_empty():
		texture = _frames[0]
	if start_delay_max > 0.0:
		_start_delay = randf() * start_delay_max  # stagger this instance's first start
	playing = autoplay
	set_process(_frames.size() > 1 and not _reduce_motion())


func _load_frames(dir: String) -> Array[Texture2D]:
	var out: Array[Texture2D] = []
	var i := 1
	while true:
		var p := dir.path_join("f_%03d.png" % i)
		if not ResourceLoader.exists(p):
			break
		out.append(load(p))
		i += 1
	return out


func _reduce_motion() -> bool:
	if not respect_reduce_motion:
		return false
	# Soft dependency: only consults the autoload if the project actually has one.
	var tree := Engine.get_main_loop() as SceneTree
	if tree and tree.root.has_node("Settings"):
		var s := tree.root.get_node("Settings")
		if "reduce_motion" in s:
			return bool(s.reduce_motion)
	return false


## Snap to the rest pose (paused). Prefers [member rest_texture], falls back to frame 0.
func _show_rest() -> void:
	_i = 0
	_t = 0.0
	if rest_texture != null:
		texture = rest_texture
	elif not _frames.is_empty():
		texture = _frames[0]


func _process(dt: float) -> void:
	if not playing or _frames.size() < 2:
		return
	if _start_delay > 0.0:
		_start_delay -= dt  # hold frame 0 until this instance's stagger elapses
		return
	_t += dt
	if _t >= _interval:
		_t -= _interval
		_i += 1
		if _i >= _frames.size():
			_i = clampi(loop_start, 0, _frames.size() - 1)  # lead-in plays once, then loop
		texture = _frames[_i]
