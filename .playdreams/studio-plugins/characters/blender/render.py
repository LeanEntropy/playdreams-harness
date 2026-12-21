"""Render a square, transparent portrait with CPU Cycles in the isolated worker."""
from pathlib import Path
import json
import sys
import bpy
from mathutils import Vector

root = Path(sys.argv[sys.argv.index("--") + 1])
bpy.ops.wm.read_factory_settings(use_empty=True)
if bpy.ops.import_scene.gltf(filepath=str(root / "model.glb")) != {'FINISHED'}:
    raise RuntimeError("GLB import failed")
scene = bpy.context.scene
for obj in scene.objects:
    obj.animation_data_clear()
    if obj.type == "ARMATURE":
        obj.data.pose_position = "REST"
    if obj.type == "LIGHT":
        obj.hide_render = True
bpy.context.view_layer.update()
scene.frame_set(1)
graph = bpy.context.evaluated_depsgraph_get()
bounds = []
for obj in list(scene.objects):
    if obj.type == "MESH":
        mesh = obj.evaluated_get(graph)
        bounds.extend(mesh.matrix_world @ v.co for v in mesh.data.vertices)
low, high = (Vector(f(axis) for axis in zip(*bounds)) for f in (min, max))
center = (high + low) / 2
size = (high - low).length
direction = (1.6, -1.1, 0.4) if high.y - low.y > high.z - low.z else (0.42, 2, 0.2)
bpy.ops.object.camera_add(location=center + Vector(direction) * size)
camera = scene.camera = bpy.context.object
camera.rotation_euler = (center - camera.location).to_track_quat('-Z', 'Y').to_euler()
camera.data.type = 'ORTHO'
inverse = camera.rotation_euler.to_matrix().transposed()
camera.data.ortho_scale = 2.18 * max(abs((inverse @ (p - center))[i]) for p in bounds for i in (0, 1))
camera.data.clip_start, camera.data.clip_end = size / 100, size * 4
scene.world = bpy.data.worlds.new("Studio")
scene.world.color = (0.55, 0.55, 0.55)
for direction, energy in [((-1, 2, 2), 3), ((1, -1, 1), 2)]:
    bpy.ops.object.light_add(type='SUN')
    light = bpy.context.object
    light.rotation_euler = Vector(direction).to_track_quat('Z', 'Y').to_euler()
    light.data.energy = energy
    light.data.angle = 0.6
render = scene.render
render.engine = 'CYCLES'
scene.cycles.device = 'CPU'
scene.cycles.samples = 8
scene.cycles.max_bounces = 1
scene.cycles.use_denoising = False
render.film_transparent = True
render.resolution_x = render.resolution_y = 384
render.resolution_percentage = 100
render.image_settings.file_format = 'PNG'
render.image_settings.color_mode = 'RGBA'
render.image_settings.color_depth = '8'
render.filepath = str(root / 'portrait.png')
bpy.ops.render.render(write_still=True)
# Discard Blender's textual metadata before the host decodes and repacks pixels.
data = (root / 'portrait.png').read_bytes()
with (root / 'result.png').open('wb') as output:
    output.write(data[:8])
    pos = 8
    while pos < len(data):
        end = pos + 12 + int.from_bytes(data[pos:pos+4], 'big')
        if data[pos+4:pos+8] in (b'IHDR', b'IDAT', b'IEND'):
            output.write(data[pos:end])
        pos = end
print("PD_RESULT " + json.dumps({"ok": True, "out": "result.png"}))
