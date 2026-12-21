# FBX Asset Workflow - Technical Implementation Guide

This guide covers importing, extracting, and using FBX/GLB 3D assets in Godot 4.6 / 4.7 for game development.

---

## 1. Critical: FBX Mesh Extraction

### The Problem

When duplicating mesh resources from FBX files, meshes become **INVISIBLE** despite having valid data.

```gdscript
# WRONG - Creates invisible meshes
var new_node = MeshInstance3D.new()
new_node.mesh = src_node.mesh.duplicate(true)  # INVISIBLE!
```

**Root Cause:** `mesh.duplicate(true)` loses Godot's internal FBX import state (vertex format flags, shader state, rendering metadata).

### The Solution

**Extract and MOVE actual MeshInstance3D NODES from FBX:**

```gdscript
# CORRECT - Preserves rendering state
fbx_instance.remove_child(mesh_node)  # Extract from FBX
target_parent.add_child(mesh_node)    # Move to scene
mesh_node.owner = get_tree().edited_scene_root  # Set owner for saving
```

**Rule:** Always move FBX nodes directly. Never duplicate mesh resources.

---

## 2. Two-Tier Directory System

### Staging Directory (Source Materials)

Never reference in code or scenes:

```
assets_bank/3D_assets/           # Source material only
├── cc0/                         # CC0 asset packs
├── quaternius/                  # Quaternius models
├── synty/                       # Synty Studios
├── custom/                      # Your Blender exports
└── purchased/                   # Other paid assets
```

### Active Directory (Project Assets)

Always use `res://` paths:

```
assets/3d_models/                # Active project assets
├── buildings/                   # Organized by FUNCTION
│   ├── walls/
│   ├── floors/
│   ├── roofs/
│   └── complete/
├── props/
│   ├── furniture/
│   ├── decorative/
│   └── interactive/
├── terrain/
│   ├── ground/
│   ├── rocks/
│   └── vegetation/
├── vehicles/
├── characters/
└── nature/
```

### Path Rules

```gdscript
# CORRECT
load("res://assets/3d_models/props/tree.tscn")

# WRONG - Never reference staging
load("res://assets_bank/cc0/nature/tree.fbx")
```

---

## 3. Importing FBX Files

### 3.1 Import Settings

When Godot imports FBX files, configure in Import dock:

| Setting | Recommended Value | Notes |
|---------|-------------------|-------|
| Root Type | Node3D | For props/static |
| Root Type | CharacterBody3D | For characters |
| Meshes > Light Baking | Static Lightmaps | For static objects |
| Animation > Import | Off | Unless animated |

### 3.2 After Import

1. FBX appears in FileSystem with `.import` file
2. Double-click to open as scene
3. Extract needed meshes to your own scene
4. Save your scene to `assets/3d_models/`

---

## 4. Mesh Extraction Script

### 4.1 Manual Extraction Process

```gdscript
# extract_fbx_mesh.gd - Tool script for Editor
@tool
extends Node3D

@export var source_fbx_path: String = ""
@export var extract_mesh: bool = false : set = _do_extract

func _do_extract(value: bool) -> void:
    if not value or source_fbx_path.is_empty():
        return

    # Load FBX as PackedScene
    var fbx_scene = load(source_fbx_path)
    if not fbx_scene:
        push_error("Could not load FBX: " + source_fbx_path)
        return

    # Instance the FBX
    var fbx_instance = fbx_scene.instantiate()

    # Find all MeshInstance3D nodes
    var meshes = _find_all_meshes(fbx_instance)
    print("Found %d meshes in FBX" % meshes.size())

    # Move each mesh to this node
    for mesh_node in meshes:
        var parent = mesh_node.get_parent()
        if parent:
            parent.remove_child(mesh_node)
        add_child(mesh_node)
        mesh_node.owner = get_tree().edited_scene_root
        mesh_node.position = Vector3.ZERO
        print("Extracted: " + mesh_node.name)

    # Clean up empty FBX instance
    fbx_instance.queue_free()

func _find_all_meshes(node: Node) -> Array[MeshInstance3D]:
    var meshes: Array[MeshInstance3D] = []
    if node is MeshInstance3D:
        meshes.append(node)
    for child in node.get_children():
        meshes.append_array(_find_all_meshes(child))
    return meshes
```

### 4.2 Programmatic Extraction (Runtime)

```gdscript
# For runtime asset loading
func load_fbx_mesh(fbx_path: String) -> MeshInstance3D:
    var fbx_scene = load(fbx_path) as PackedScene
    if not fbx_scene:
        return null

    var instance = fbx_scene.instantiate()
    var mesh_node = _find_first_mesh(instance)

    if mesh_node:
        mesh_node.get_parent().remove_child(mesh_node)
        instance.queue_free()
        return mesh_node

    instance.queue_free()
    return null

func _find_first_mesh(node: Node) -> MeshInstance3D:
    if node is MeshInstance3D:
        return node
    for child in node.get_children():
        var result = _find_first_mesh(child)
        if result:
            return result
    return null
```

---

## 5. Scale and Pivot Issues

### 5.1 Common Scale Problems

FBX files often have incorrect scale due to different unit systems:

| Source | Expected Scale | Fix |
|--------|---------------|-----|
| Blender (default) | 100x too large | Scale 0.01 in Godot |
| 3ds Max | Varies | Check import settings |
| Maya | Usually correct | - |

### 5.2 Fixing Scale

**Option A: Import Settings**
- Import dock > Meshes > Scale Factor = 0.01

**Option B: In Scene**
```gdscript
mesh_node.scale = Vector3(0.01, 0.01, 0.01)
```

### 5.3 Pivot Point Issues

FBX pivots may be offset from expected position:

```gdscript
# Check mesh bounds to understand pivot
var aabb = mesh_instance.mesh.get_aabb()
print("AABB: ", aabb)
print("Size: ", aabb.size)
print("Center offset: ", aabb.position + aabb.size / 2.0)

# Adjust position to compensate for bad pivot
var offset = aabb.position + aabb.size / 2.0
mesh_instance.position = -offset  # Center the mesh
```

---

## 6. Blender Export Settings

When exporting from Blender for Godot:

### 6.1 Recommended Export Settings

```
Format: FBX (or glTF 2.0)

FBX Settings:
├── Scale: 1.0
├── Apply Scalings: FBX All
├── Forward: -Z Forward
├── Up: Y Up
├── Apply Unit: ON
├── Apply Transform: ON
├── Mesh:
│   ├── Apply Modifiers: ON
│   └── Triangulate Faces: ON
└── Armature:
    └── Add Leaf Bones: OFF
```

### 6.2 glTF Alternative

glTF (.glb) often works better than FBX:
- No scale issues
- Better material support
- Smaller file sizes
- Native Godot support

```
glTF 2.0 Export Settings:
├── Format: glTF Binary (.glb)
├── Include: Selected Objects
├── Transform: +Y Up
├── Geometry:
│   ├── Apply Modifiers: ON
│   └── UVs: ON
└── Materials: Export
```

---

## 7. Asset Organization Workflow

### 7.1 Import New Asset Pack

```bash
# 1. Copy to staging
cp -r ~/Downloads/nature_kit/ assets_bank/3D_assets/cc0/nature_kit/

# 2. Let Godot import (automatic on scan)

# 3. Extract needed assets to active directory
# (Use extraction script or manual copy)

# 4. Organize by function
assets/3d_models/nature/trees/oak_tree.tscn
assets/3d_models/nature/rocks/rock_large.tscn
```

### 7.2 Catalog Assets

Create `assets/3d_models/catalog.md`:

```markdown
## Trees

### oak_tree.tscn
- **Source**: CC0 Nature Kit
- **Type**: Complete model
- **Dimensions**: ~3m tall, ~2m wide
- **Collision**: Capsule recommended
- **Materials**: 1 (leaves texture)

### pine_tree.tscn
- **Source**: CC0 Nature Kit
- **Dimensions**: ~5m tall, ~1.5m wide
...
```

---

## 8. Collision Setup

### 8.1 Adding Collision to Imported Meshes

```gdscript
# Create static body with collision
func setup_collision(mesh_instance: MeshInstance3D) -> StaticBody3D:
    var static_body = StaticBody3D.new()

    # Reparent mesh under static body
    var parent = mesh_instance.get_parent()
    parent.remove_child(mesh_instance)
    parent.add_child(static_body)
    static_body.add_child(mesh_instance)
    mesh_instance.position = Vector3.ZERO

    # Add collision shape
    var collision = CollisionShape3D.new()
    static_body.add_child(collision)

    # Use appropriate shape
    var aabb = mesh_instance.mesh.get_aabb()
    var shape = BoxShape3D.new()
    shape.size = aabb.size
    collision.shape = shape
    collision.position = aabb.position + aabb.size / 2.0

    return static_body
```

### 8.2 Collision Shape Guidelines

| Object Type | Recommended Shape |
|-------------|-------------------|
| Buildings, walls, crates | BoxShape3D |
| Trees, poles | CapsuleShape3D |
| Rocks, boulders | SphereShape3D |
| Complex terrain | ConcavePolygonShape3D |
| Vehicles | Multiple boxes combined |

---

## 9. Scene Structure for Imported Assets

### 9.1 Static Prop

```
TreeOak (StaticBody3D)
├── Mesh (MeshInstance3D)  # From FBX
└── Collision (CollisionShape3D)
    └── CapsuleShape3D
```

### 9.2 Complete Building

```
HouseModular01 (Node3D)
├── Walls (Node3D)
│   ├── Wall_North (MeshInstance3D)
│   ├── Wall_South (MeshInstance3D)
│   └── ...
├── Floors (Node3D)
│   └── Floor_Ground (MeshInstance3D)
├── Roof (Node3D)
│   └── Roof_Main (MeshInstance3D)
└── Collision (StaticBody3D)
    ├── CollisionShape3D  # Walls
    └── CollisionShape3D  # Floor
```

### 9.3 Animated Character

```
Character (CharacterBody3D)
├── Armature (Skeleton3D)  # From FBX
│   └── CharacterMesh (MeshInstance3D)
├── AnimationPlayer
└── CollisionShape3D
    └── CapsuleShape3D
```

---

## 10. Common Issues & Solutions

### Issue: Mesh is Invisible

**Causes:**
1. Duplicated mesh resource (use node moving instead)
2. Scale is 0 or negative
3. Mesh is inside-out (normals flipped)
4. Camera culling mask doesn't match mesh layers

**Solutions:**
```gdscript
# Check scale
print("Scale: ", mesh.scale)  # Should not be 0

# Check layers
print("Layers: ", mesh.layers)  # Should be 1 by default

# Check if mesh exists
print("Mesh resource: ", mesh.mesh)  # Should not be null
```

### Issue: Materials are Missing

**Solution:** Materials may need manual assignment after import:
```gdscript
var material = StandardMaterial3D.new()
material.albedo_color = Color.WHITE
mesh_instance.set_surface_override_material(0, material)
```

### Issue: Wrong Orientation

**Solution:** Apply rotation in Blender before export, or fix in Godot:
```gdscript
# Common fix for Blender exports
mesh.rotation_degrees = Vector3(-90, 0, 0)  # If lying down
mesh.rotation_degrees = Vector3(0, 180, 0)  # If facing wrong way
```

---

## 11. File Structure

```
project/
├── assets_bank/                 # STAGING - Never reference
│   └── 3D_assets/
│       ├── cc0/
│       ├── quaternius/
│       └── custom/
│
├── assets/                      # ACTIVE - Always use res://
│   └── 3d_models/
│       ├── buildings/
│       ├── props/
│       ├── terrain/
│       ├── vehicles/
│       ├── characters/
│       ├── nature/
│       └── catalog.md           # Asset documentation
│
└── code/
    └── tools/
        └── fbx_extractor.gd     # Extraction utilities
```
