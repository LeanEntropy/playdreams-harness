class_name ProbePopup
extends PopupBase
## P0 mechanism probe (behavior-only, extends PopupBase). Its ONLY job is to PROVE the exact
## failure mode the adjudication caught: a CanvasLayer-rooted popup resolves the composed Popup*
## theme after the per-popup install (§1.4). No product content — the base frame is enough.

func _ready() -> void:
	super()
	set_title("Probe")
