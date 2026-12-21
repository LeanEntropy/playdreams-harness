# Missing Export Template

## Error Pattern

- **Regex**: `Missing export template|Export template not found|No export template found for`
- **Keywords**: template, export, missing, web, release, debug, templates
- **Godot Versions**: 4.x

## Description

This critical error occurs when Godot cannot find the export templates needed to build the project for the target platform. Export templates contain the platform-specific runtime and must be installed separately from the Godot editor.

## Common Causes

1. Export templates not installed for the current Godot version
2. Templates installed for wrong Godot version (e.g., 4.4 templates with 4.5 editor)
3. Corrupted or incomplete template installation
4. Wrong template path configured
5. Templates not installed for the specific export type (Web, Windows, etc.)

## Solutions

### Solution 1: Install Export Templates

**Applicable when**: Templates have never been installed

**Fix steps**:
1. Open Godot Editor
2. Go to Editor → Manage Export Templates
3. Click "Download and Install" for the matching version
4. Wait for download to complete
5. Verify templates appear in the list

**Claude prompt hint**:
"The build failed due to missing export templates. This is a Godot setup issue - the user needs to install export templates matching their Godot version (4.5.1) via Editor → Manage Export Templates in the Godot editor. Cannot be fixed through code changes."

### Solution 2: Verify Template Version Match

**Applicable when**: Templates installed but version mismatch

**Fix steps**:
1. Check Godot version: Help → About Godot
2. Go to Editor → Manage Export Templates
3. If templates are for different version, uninstall them
4. Download templates matching exact editor version
5. Rebuild the project

**Claude prompt hint**:
"Export template version mismatch. The user needs to ensure their installed export templates match their Godot editor version exactly (including patch version). Check via Editor → Manage Export Templates."

### Solution 3: Manual Template Installation

**Applicable when**: Download fails or custom template location

**Fix steps**:
1. Download templates from https://godotengine.org/download
2. Extract to the templates directory:
   - Windows: `%APPDATA%\Godot\export_templates\4.5.1.stable\`
   - Linux: `~/.local/share/godot/export_templates/4.5.1.stable/`
   - macOS: `~/Library/Application Support/Godot/export_templates/4.5.1.stable/`
3. Ensure folder name matches version exactly
4. Verify web templates exist: `web_release.zip`, `web_debug.zip`

**Claude prompt hint**:
"For manual template installation, templates should be at: Windows: %APPDATA%/Godot/export_templates/{version}/, Linux: ~/.local/share/godot/export_templates/{version}/. Ensure the folder name matches the exact Godot version."

## Prevention Tips

- Always install export templates immediately after installing Godot
- Keep templates updated when upgrading Godot
- Document template installation in project README
- Use CI/CD that includes template installation

## Related Errors

- export/invalid-preset
- project/godot-version-mismatch

## Examples

### Example Error Output

```
ERROR: Missing export template:
  web_release.zip
  Expected at: /home/user/.local/share/godot/export_templates/4.5.1.stable/web_release.zip
```

### Example Fix

This error requires Godot Editor intervention, not code changes:

1. Open Godot Editor
2. Editor menu → Manage Export Templates
3. Download templates for your version
4. Re-export the project
