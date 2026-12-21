extends Node
## FRAMEWORK — autoload "UISkin": the runtime skin registry + active-skin service.
## No class_name on an autoload script (coding-standard Autoloads rule 1).
##
## Project-agnostic: this service references NO game state. The skin registry
## (res://ui/skins/skins.json) is GAME data; it MAY declare a top-level "default" skin id that
## this service applies at boot (empty / absent = leave the existing look untouched). The game
## owns which skin is active and persists the player's choice — it overrides the boot default
## afterwards by calling set_active_by_id() with its own stored id (from its save/options). This
## service is a SEPARATE surface from any tile/theme picker and never touches tile state.
##
## RUNTIME ONLY — it composes in memory and never writes res:// (that is the editor-only baker).
## `set_active(skin)` re-installs the composed theme on every live PopupBase (they connect to
## `skin_changed`) and every newly-opened one (they read `composed` in _ready).

signal skin_changed(skin: PopupSkin, theme: Theme)

const REGISTRY_PATH := "res://ui/skins/skins.json"

## The active skin, or null when no UI skin is selected (existing look unchanged).
var active: PopupSkin
## The live composed Theme popups install on their own %Root.
var composed: Theme
## Optional per-game structural metrics (font sizes etc.); path lives in the registry (game data).
var active_profile: PopupLayoutProfile

var _contract: PopupSkinContract
var _composer := PopupSkinComposer.new()
var _registry: Dictionary = {}      ## id(String) -> path(String)
var _cache: Dictionary = {}         ## id(String) -> PopupSkin
var _default_id: String = ""        ## registry "default" skin id, applied at boot (game data)


func _ready() -> void:
	_contract = PopupSkinContract.load_default()
	_load_registry()
	# Apply the registry's declared default skin at boot (empty / absent = leave the existing look
	# untouched). The GAME may override this after boot via set_active_by_id() with its own
	# persisted choice — this service reads no game state, keeping the kit project-agnostic.
	if not _default_id.is_empty():
		set_active_by_id(_default_id)


func _load_registry() -> void:
	_registry.clear()
	_default_id = ""
	if not FileAccess.file_exists(REGISTRY_PATH):
		return
	var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(REGISTRY_PATH))
	if typeof(parsed) != TYPE_DICTIONARY:
		push_warning("UISkin: %s did not parse to a Dictionary" % REGISTRY_PATH)
		return
	var data: Dictionary = parsed
	_default_id = String(data.get("default", ""))
	for entry in data.get("skins", []):
		if typeof(entry) == TYPE_DICTIONARY and entry.has("id") and entry.has("path"):
			_registry[String(entry["id"])] = String(entry["path"])
	var profile_path := String(data.get("profile", ""))
	if not profile_path.is_empty() and ResourceLoader.exists(profile_path):
		var p: Resource = load(profile_path)
		if p is PopupLayoutProfile:
			active_profile = p


func ids() -> PackedStringArray:
	var out := PackedStringArray()
	for k in _registry.keys():
		out.append(String(k))
	return out


func has_skin(id: String) -> bool:
	return _registry.has(id) or _cache.has(id)


## Load (and cache) a registered skin by id, or null if unknown / fails to load.
func skin_for(id: String) -> PopupSkin:
	if _cache.has(id):
		return _cache[id]
	if not _registry.has(id):
		return null
	var path: String = _registry[id]
	if not ResourceLoader.exists(path):
		push_warning("UISkin: skin '%s' path missing: %s" % [id, path])
		return null
	var res: Resource = load(path)
	if res is PopupSkin:
		_cache[id] = res
		return res
	push_warning("UISkin: '%s' is not a PopupSkin: %s" % [id, path])
	return null


## Register an in-memory skin (used by tests / dev). Overrides any file entry for that id.
func register(skin: PopupSkin) -> void:
	if skin == null:
		return
	_cache[String(skin.id)] = skin
	if not _registry.has(String(skin.id)):
		_registry[String(skin.id)] = ""


## Compose a skin → Theme (pure; does not change the active skin). Used by set_active + the baker.
func compose(skin: PopupSkin) -> Theme:
	if _contract == null or not _contract.is_loaded():
		push_error("UISkin.compose: contract not loaded")
		return Theme.new()
	return _composer.compose(skin, _contract, active_profile)


## Make `skin` active: compose, store, and notify every live + future PopupBase.
func set_active(skin: PopupSkin) -> void:
	if skin == null:
		return
	active = skin
	composed = compose(skin)
	skin_changed.emit(active, composed)


func set_active_by_id(id: String) -> bool:
	var skin := skin_for(id)
	if skin == null:
		push_warning("UISkin.set_active_by_id: unknown skin '%s'" % id)
		return false
	set_active(skin)
	return true


func active_id() -> StringName:
	return active.id if active != null else &""


func contract() -> PopupSkinContract:
	return _contract
