@tool
class_name PopupLayoutProfile
extends Resource
## FRAMEWORK schema — the per-game structural metrics for popups (§2, adjudication #6).
##
## A project-agnostic kit must NOT hardcode portrait mobile, 648 px width, 78 px headers, etc.
## Those are GAME data. The framework carries only this schema; each game ships a concrete
## profile `.tres` (this project ships the 720×1280 portrait one). Component scenes read their
## sizes from the active profile; the composed Theme carries only the few skin-sensitive constants.

@export_group("Width")
## Popup width as a fraction of the viewport width…
@export_range(0.1, 1.0, 0.01) var max_width_ratio: float = 0.9
## …clamped to this absolute px cap.
@export var max_width_cap: int = 648

@export_group("Touch / heights")
@export var min_touch_target: int = 54
@export var header_height: int = 78
@export var footer_height: int = 40
@export var row_height: int = 79
@export var close_size: int = 54
@export var cta_height: int = 99

@export_group("Content")
## Content insets [l, t, r, b].
@export var content_margin: Vector4i = Vector4i(36, 54, 36, 54)
@export var content_separation: int = 16

@export_group("Type scale")
@export var type_scale_title: int = 46
@export var type_scale_body: int = 32
@export var type_scale_label: int = 26
@export var type_scale_cta: int = 46

## Resolve a named type-scale ("title"/"body"/"label"/"cta") to its px size, 0 when unknown.
func type_scale(key: StringName) -> int:
	match key:
		&"title": return type_scale_title
		&"body": return type_scale_body
		&"label": return type_scale_label
		&"cta": return type_scale_cta
		_: return 0

## The effective popup width for a given viewport width (ratio, capped).
func resolved_width(viewport_width: float) -> float:
	return minf(viewport_width * max_width_ratio, float(max_width_cap))
