# Fix Build Failure

Execute these steps to diagnose and fix the build error:

## 1. Validate project.godot
Read `project.godot` and check:
- `run/main_scene` points to existing file
- `config/features` includes the project's Godot version (its `major.minor`, 4.6+) and `"GL Compatibility"`
- `renderer/rendering_method` is `"gl_compatibility"`

## 2. Validate Main Scene
Read the scene file from `run/main_scene`:
- File exists at exact path (case-sensitive)
- Uses `format=3` (Godot 4 format)
- All `ext_resource` paths exist

## 3. Validate Scripts
For each script in scenes:
- File exists at exact path
- Uses Godot 4.6+ syntax (@export, @onready, signal.emit(), super())
- No syntax errors

## 4. Check Resource Paths
- All paths use `res://` prefix
- Paths match exact case
- Referenced files exist

## 5. Fix and Rebuild
Apply fixes found above, then trigger a new build.
