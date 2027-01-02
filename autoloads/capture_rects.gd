extends RefCounted
## The capture-time element dump for the Screenshot autoload. ON THE SAME FRAME AS THE PNG it writes
## <label>.rects.json beside it: every Control / Sprite2D's axis-aligned rect in the CAPTURED IMAGE's
## pixels (schema 1, space "image" — the format ui-node-rects.mjs reads), and for text nodes (Label,
## RichTextLabel, Button, LineEdit) the text, font size in image px and the drawn text colour, which
## mobile-ui-contrast.mjs measures against the pixels behind it.
## Diagnostic only: a failure prints `[SCREENSHOT-RECTS] error=<code>` and the capture carries on.
## Godot 4.6+ (no version-specific API).

const SCHEMA_VERSION := 1
const MAX_NODES := 4000

## Dump <dir_res>/<label>.rects.json and announce it on stdout for run-capture.mjs. The marker MUST
## precede the `[SCREENSHOT] saved=` line: the runner settles on that line.
static func write_beside(viewport: Viewport, image_size: Vector2i, label: String, dir_res: String) -> void:
	var rel := "screenshots/%s.rects.json" % label
	var abs_path := ProjectSettings.globalize_path("%s/%s.rects.json" % [dir_res, label])
	var r := dump(viewport, image_size, label, abs_path, DisplayServer.screen_get_scale())
	if r.has("nodes"):
		print("[SCREENSHOT-RECTS] saved=%s label=%s nodes=%d" % [rel, label, int(r["nodes"])])
	else:
		print("[SCREENSHOT-RECTS] error=%s label=%s" % [String(r.get("error", "dump_failed")), label])

## Returns {"nodes": int} on success, {"error": String} otherwise.
static func dump(viewport: Viewport, image_size: Vector2i, label: String, abs_path: String, device_scale: float) -> Dictionary:
	var vis := viewport.get_visible_rect().size
	if vis.x <= 0.0 or vis.y <= 0.0 or image_size.x <= 0 or image_size.y <= 0:
		return {"error": "no_visible_rect"}
	# The image covers the viewport's visible canvas rect exactly, so canvas -> image is a per-axis
	# scale (it differs per axis when the window aspect and the base size differ).
	var to_image := Vector2(float(image_size.x) / vis.x, float(image_size.y) / vis.y)
	var nodes: Array = []
	var stack: Array[Node] = [viewport]
	while not stack.is_empty() and nodes.size() < MAX_NODES:
		var n: Node = stack.pop_back()
		for i in range(n.get_child_count() - 1, -1, -1):
			stack.push_back(n.get_child(i))
		if n is Control or n is Sprite2D:
			nodes.push_back(_entry(n as CanvasItem, to_image))
	var doc := {
		"schemaVersion": SCHEMA_VERSION,
		"label": label,
		"space": "image",
		"image": {"w": image_size.x, "h": image_size.y},
		"viewport": {"w": vis.x, "h": vis.y},
		"canvasScale": {"x": to_image.x, "y": to_image.y},
		"deviceScale": device_scale,
		"producer": "godot",
		"truncated": nodes.size() >= MAX_NODES,
		"nodes": nodes,
	}
	var f := FileAccess.open(abs_path, FileAccess.WRITE)
	if f == null:
		return {"error": "open_failed_%d" % FileAccess.get_open_error()}
	f.store_string(JSON.stringify(doc))
	f.close()
	return {"nodes": nodes.size()}

static func _entry(ci: CanvasItem, to_image: Vector2) -> Dictionary:
	var xf := ci.get_global_transform_with_canvas()
	var local := Rect2(Vector2.ZERO, (ci as Control).size) if ci is Control else (ci as Sprite2D).get_rect()
	var a := xf * local.position
	var b := xf * (local.position + Vector2(local.size.x, 0.0))
	var c := xf * (local.position + Vector2(0.0, local.size.y))
	var d := xf * local.end
	var lo := Vector2(minf(minf(a.x, b.x), minf(c.x, d.x)), minf(minf(a.y, b.y), minf(c.y, d.y)))
	var hi := Vector2(maxf(maxf(a.x, b.x), maxf(c.x, d.x)), maxf(maxf(a.y, b.y), maxf(c.y, d.y)))
	var e := {
		"name": String(ci.name),
		"path": String(ci.get_path()),
		"class": ci.get_class(),
		"visible": ci.is_visible_in_tree(),
		"rect": {
			"x": snappedf(lo.x * to_image.x, 0.1),
			"y": snappedf(lo.y * to_image.y, 0.1),
			"w": snappedf((hi.x - lo.x) * to_image.x, 0.1),
			"h": snappedf((hi.y - lo.y) * to_image.y, 0.1),
		},
	}
	if ci is Control:
		_add_text(ci as Control, e, absf(xf.get_scale().y) * to_image.y)
	return e

## Text, font px and the colour the glyphs are drawn in (theme or LabelSettings colour x modulate).
static func _add_text(c: Control, e: Dictionary, px_per_unit: float) -> void:
	var text := ""
	var size := 0
	var color := Color.WHITE
	var outline := 0
	var outline_color := Color.BLACK
	var shadow := Color(0, 0, 0, 0)
	if c is Label:
		var l := c as Label
		text = l.text
		if l.label_settings != null:
			size = l.label_settings.font_size
			color = l.label_settings.font_color
			outline = l.label_settings.outline_size
			outline_color = l.label_settings.outline_color
			shadow = l.label_settings.shadow_color if l.label_settings.shadow_size > 0 else shadow
		else:
			size = l.get_theme_font_size("font_size")
			color = l.get_theme_color("font_color")
			outline = l.get_theme_constant("outline_size")
			outline_color = l.get_theme_color("font_outline_color")
			shadow = l.get_theme_color("font_shadow_color")
	elif c is RichTextLabel:
		text = (c as RichTextLabel).get_parsed_text()
		size = c.get_theme_font_size("normal_font_size")
		color = c.get_theme_color("default_color")
		outline = c.get_theme_constant("outline_size")
		outline_color = c.get_theme_color("font_outline_color")
		shadow = c.get_theme_color("font_shadow_color")
	elif c is Button:
		var bt := c as Button
		text = bt.text
		size = bt.get_theme_font_size("font_size")
		color = bt.get_theme_color("font_disabled_color" if bt.disabled else "font_color")
		outline = bt.get_theme_constant("outline_size")
		outline_color = bt.get_theme_color("font_outline_color")
	elif c is LineEdit:
		var le := c as LineEdit
		text = le.text if le.text != "" else le.placeholder_text
		size = le.get_theme_font_size("font_size")
		color = le.get_theme_color("font_color" if le.text != "" else "font_placeholder_color")
	if text.strip_edges() == "":
		return
	var m := c.self_modulate
	var n: Node = c
	while n is CanvasItem:
		m *= (n as CanvasItem).modulate
		n = n.get_parent()
	e["text"] = text.substr(0, 200)
	e["fontPx"] = snappedf(float(size) * px_per_unit, 0.1)
	e["textColor"] = "#" + (color * m).to_html(true)
	if outline > 0:
		e["outlinePx"] = snappedf(float(outline) * px_per_unit, 0.1)
		e["outlineColor"] = "#" + (outline_color * m).to_html(true)
	if shadow.a > 0.0:
		e["shadowColor"] = "#" + (shadow * m).to_html(true)
