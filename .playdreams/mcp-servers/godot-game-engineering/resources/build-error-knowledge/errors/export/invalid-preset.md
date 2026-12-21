# Invalid Export Preset

## Error Pattern

- **Regex**: `Export preset ['"](.+)['"] not found|Invalid preset|Cannot export project`
- **Keywords**: preset, export, configuration, invalid, export_presets.cfg
- **Godot Versions**: 4.x

## Description

This error occurs when the export preset configuration is missing, corrupted, or incorrectly configured. Export presets define how the project should be exported for each target platform.

## Common Causes

1. Missing `export_presets.cfg` file
2. Corrupted preset file (syntax errors, invalid values)
3. Preset references non-existent export template
4. Preset configured for wrong platform
5. Git conflict in export_presets.cfg

## Solutions

### Solution 1: Regenerate Export Presets

**Applicable when**: Preset file is missing or corrupted

**Fix steps**:
1. Delete the existing `export_presets.cfg` if present
2. Open project in Godot Editor
3. Go to Project → Export
4. Click "Add..." and select the target platform (e.g., "Web")
5. Configure the preset settings
6. Save and close - this creates a fresh `export_presets.cfg`

**Claude prompt hint**:
"The export preset is invalid or missing. In the Godot Editor, go to Project → Export, remove any broken presets, and add a new 'Web' preset. This will regenerate export_presets.cfg."

### Solution 2: Fix Preset Configuration

**Applicable when**: Preset exists but has invalid settings

**Fix steps**:
1. Open `export_presets.cfg` in the project root
2. Check for syntax errors or invalid values
3. Verify the `export_path` points to a valid location
4. Ensure `include_filter` and `exclude_filter` are correct
5. Check that required features are properly set

**Claude prompt hint**:
"Check export_presets.cfg for syntax errors or invalid configuration. Key settings: export_path should be a valid path, include/exclude filters should use valid glob patterns."

### Solution 3: Create Preset for Web Export

**Applicable when**: No web export preset exists

**Fix steps**:
1. Create or update `export_presets.cfg` with web preset
2. Ensure it references the correct export template version
3. Set appropriate web-specific settings
4. Configure for single-threaded mode if needed

**Claude prompt hint**:
"Create a Web export preset in export_presets.cfg. For PlayDreams, ensure it's configured for single-threaded web export to work in iframes."

## Prevention Tips

- Keep `export_presets.cfg` in version control
- Don't edit `export_presets.cfg` manually unless necessary
- Use the Godot Editor to configure export settings
- Test exports regularly during development

## Related Errors

- export/missing-template
- project/invalid-settings

## Examples

### Example Error Output

```
ERROR: Cannot export project: Export preset "Web" not found.
  No export presets configured for this project.
```

### Example Fix

The export_presets.cfg should contain something like:

```ini
[preset.0]

name="Web"
platform="Web"
runnable=true
export_filter="all_resources"
include_filter=""
exclude_filter=""
export_path="web-build/index.html"
encryption_include_filters=""
encryption_exclude_filters=""

[preset.0.options]

custom_template/debug=""
custom_template/release=""
variant/extensions_support=false
vram_texture_compression/for_desktop=true
vram_texture_compression/for_mobile=false
html/export_icon=true
html/custom_html_shell=""
html/head_include=""
html/canvas_resize_policy=2
html/focus_canvas_on_start=true
html/experimental_virtual_keyboard=false
progressive_web_app/enabled=false
```
