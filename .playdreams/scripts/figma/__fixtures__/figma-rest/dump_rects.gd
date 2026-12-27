extends SceneTree
# Args: <screen> <width> <height>. Shows res://screens/<screen>.tscn in a viewport of that size (a
# window could be clamped to the monitor), prints one JSON line of [node name, x, y, w, h] on-screen
# bounds in tree order, and saves res://shot.png when it can draw.


func _initialize() -> void:
	var args := OS.get_cmdline_user_args()
	var view := SubViewport.new()
	view.size = Vector2i(int(args[1]), int(args[2]))
	view.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	root.add_child(view)
	var screen: Control = load("res://screens/%s.tscn" % args[0]).instantiate()
	view.add_child(screen)
	for i in 4:
		await process_frame
	var out := []
	_collect(screen, out)
	print("RECTS " + JSON.stringify(out))
	if DisplayServer.get_name() != "headless":
		await RenderingServer.frame_post_draw
		view.get_texture().get_image().save_png("res://shot.png")
	quit()


func _collect(node: Control, out: Array) -> void:
	var box := node.get_global_transform() * Rect2(Vector2.ZERO, node.size)
	out.append([String(node.name), box.position.x, box.position.y, box.size.x, box.size.y])
	for child in node.get_children():
		_collect(child, out)
