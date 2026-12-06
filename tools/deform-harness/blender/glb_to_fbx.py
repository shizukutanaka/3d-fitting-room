# Converts an animated harness GLB (run.mjs export-anim) to FBX for Unreal:
# keeps only the armature and the body mesh, bakes every frame.
#   blender -b --factory-startup -P glb_to_fbx.py -- <anim.glb> <out.fbx> <body mesh name> <fps> [body material, default mannequin]
import sys

import bpy

args = sys.argv[sys.argv.index('--') + 1:]
glb, out, body_name, fps = args[:4]
body_material = args[4] if len(args) > 4 else 'mannequin'
fps = int(fps)

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene
scene.render.fps = fps  # the glTF importer maps seconds to frames with the scene rate
scene.render.fps_base = 1.0
bpy.ops.import_scene.gltf(filepath=glb, merge_vertices=False)

arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
body = next((o for o in bpy.data.objects if o.type == 'MESH' and o.data.name == body_name), None)
if body is None:
    body = next(o for o in bpy.data.objects if o.type == 'MESH' and o.name == body_name)
for o in list(bpy.data.objects):
    if o not in (arm, body):
        bpy.data.objects.remove(o, do_unlink=True)

# the glTF mesh also carries non-body primitives (eyes); keep only the body material
keep = [i for i, m in enumerate(body.data.materials) if m and m.name == body_material]
if not keep:
    raise SystemExit(f'material {body_material} not on {body.name}: {[m.name for m in body.data.materials if m]}')
import bmesh
bm = bmesh.new()
bm.from_mesh(body.data)
bmesh.ops.delete(bm, geom=[f for f in bm.faces if f.material_index not in keep], context='FACES')
bmesh.ops.delete(bm, geom=[v for v in bm.verts if not v.link_faces], context='VERTS')
bm.to_mesh(body.data)
bm.free()

action = arm.animation_data.action
first, last = (int(round(v)) for v in action.frame_range)
scene.frame_start, scene.frame_end = first, last

bpy.ops.export_scene.fbx(
    filepath=out,
    use_selection=False,
    object_types={'ARMATURE', 'MESH'},
    add_leaf_bones=False,
    bake_anim=True,
    bake_anim_use_all_bones=True,
    bake_anim_use_nla_strips=False,
    bake_anim_use_all_actions=False,
    bake_anim_force_startend_keying=True,
    bake_anim_step=1.0,
    bake_anim_simplify_factor=0.0,
    mesh_smooth_type='FACE',
    use_mesh_modifiers=False,
)
print(f'GLB_TO_FBX ok: {out} frames {first}-{last} body {body.name} ({len(body.data.vertices)} verts)')
