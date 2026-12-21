"""Build the CC0 lantern fixture with Blender 5.3 in a fresh background session."""
import bpy
from pathlib import Path
from math import pi, sin, cos

bpy.ops.wm.read_factory_settings(use_empty=True)


def finish(name, rgb, metal=0, lit=False):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    shader = mat.node_tree.nodes.get("Principled BSDF")
    shader.inputs["Base Color"].default_value = (*rgb, 1)
    shader.inputs["Metallic"].default_value = metal
    if lit:
        shader.inputs["Emission Color"].default_value = (*rgb, 1)
        shader.inputs["Emission Strength"].default_value = 1
    return mat


iron = finish("Sea green enamel", (.025, .14, .15), .25)
brass = finish("Brass", (.86, .39, .07), .48)
light = finish("Honey glass", (1, .48, .055), lit=True)


def band(z, height, base, top, mat, x=0, y=0):
    bpy.ops.mesh.primitive_cone_add(vertices=12, radius1=base, radius2=top,
                                    depth=height, location=(x, y, z))
    bpy.context.object.data.materials.append(mat)


# The grip is centred at the origin. Z becomes glTF Y on export.
band(-.17, .12, .054, .048, light)
band(-.24, .024, .069, .059, iron)
band(-.25, .006, .07, .07, brass)
band(-.108, .012, .075, .075, brass)
band(-.086, .032, .075, .026, iron)
band(-.066, .01, .026, .026, brass)
for i in range(6):
    a = i*pi/3
    band(-.17, .124, .005, .004, iron, .056*cos(a), .056*sin(a))
for side in (-1, 1):
    band(-.054, .11, .005, .005, brass, side*.064)
band(0, .138, .009, .009, iron)
bpy.context.object.rotation_euler.y = pi/2
bpy.ops.object.select_all(action="SELECT")
bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
bpy.ops.object.join()
bpy.context.object.name = "Harbour lantern"
bpy.ops.export_scene.gltf(filepath=str(Path(__file__).resolve().parents[1] / "fixtures/lantern.glb"),
                          export_format="GLB", export_animations=False, export_texcoords=False)
