extends Node
class_name ScreenManager

var _current_screen: CanvasLayer = null
var _screen_stack: Array[CanvasLayer] = []

var _screens: Dictionary = {
	"main_menu": preload("res://scenes/ui/main_menu.tscn"),
	"settings": preload("res://scenes/ui/settings.tscn"),
}

func _ready() -> void:
	change_screen("main_menu")

func change_screen(screen_id: String) -> void:
	if _current_screen:
		_current_screen.hide_screen()
		_current_screen.queue_free()
	var scene = _screens[screen_id].instantiate()
	add_child(scene)
	scene.show_screen()
	_current_screen = scene

func push_overlay(screen_id: String) -> void:
	var scene = _screens[screen_id].instantiate()
	add_child(scene)
	scene.show_screen()
	_screen_stack.push_back(scene)

func pop_overlay() -> void:
	if _screen_stack.size() > 0:
		var overlay = _screen_stack.pop_back()
		overlay.hide_screen()
		overlay.queue_free()
