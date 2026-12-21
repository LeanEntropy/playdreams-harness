extends Node
## Autoload: GameState — a uniform runtime-state probe for the boot-smoke
## progression gate. Generic engine metrics are always available; a game
## registers gameplay scalars (score, lives, level) via set_state_provider() so
## the soak can assert gameplay *progressed*, not just that frames ticked.
##
## CLI: `--dump-state [--dump-state-after-frames=N]` prints one
## `[GAMESTATE] <json>` line after an N-frame soak, mirroring the Screenshot
## autoload's `[SCREENSHOT]` marker.

var _provider: Callable = Callable()

## Register a Callable returning a Dictionary of gameplay scalars. Call this from
## the main scene's _ready() so the smoke gate can see real game progression.
func set_state_provider(provider: Callable) -> void:
	_provider = provider

func _project_state() -> Dictionary:
	if _provider.is_valid():
		var r: Variant = _provider.call()
		if r is Dictionary:
			return r
	return {}

## Always-available engine metrics merged with the game's registered scalars.
func snapshot() -> Dictionary:
	var tree := get_tree()
	var base := {
		"frames": Engine.get_process_frames(),
		"nodes": tree.get_node_count() if tree else 0,
		"time_ms": Time.get_ticks_msec(),
	}
	var extra := _project_state()
	for k in extra:
		base[k] = extra[k]
	return base

func _ready() -> void:
	var dump := false
	var after_frames := 2
	for arg in OS.get_cmdline_args():
		if arg == "--dump-state":
			dump = true
		elif arg.begins_with("--dump-state-after-frames="):
			after_frames = maxi(0, int(arg.substr("--dump-state-after-frames=".length())))
	if dump:
		await _dump(after_frames)

func _dump(after_frames: int) -> void:
	for _i in range(after_frames):
		await get_tree().process_frame
	print("[GAMESTATE] %s" % JSON.stringify(snapshot()))
