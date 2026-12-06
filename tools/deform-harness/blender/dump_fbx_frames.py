# Verification helper: imports an FBX and writes the evaluated (skinned) body
# vertex positions of the given frames as float32 [frame][vertex][xyz], metres,
# glTF axes (Y up), so they can be compared with the harness.
#   blender -b --factory-startup -P dump_fbx_frames.py -- <in.fbx> <out.f32> <frame,frame,...>
import struct
import sys

import bpy

fbx, out, frames = sys.argv[sys.argv.index('--') + 1:][:3]
frames = [int(f) for f in frames.split(',')]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = int(sys.argv[sys.argv.index('--') + 4]) if len(sys.argv) > sys.argv.index('--') + 4 else 30
if fbx.lower().endswith(('.glb', '.gltf')):
    bpy.ops.import_scene.gltf(filepath=fbx, merge_vertices=False)
else:
    bpy.ops.import_scene.fbx(filepath=fbx)
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
body = max(meshes, key=lambda o: len(o.data.vertices))
scene = bpy.context.scene
with open(out, 'wb') as f:
    for fr in frames:
        scene.frame_set(fr)
        dg = bpy.context.evaluated_depsgraph_get()
        ev = body.evaluated_get(dg)
        me = ev.to_mesh()
        mw = ev.matrix_world
        for v in me.vertices:
            p = mw @ v.co
            f.write(struct.pack('<3f', p.x, p.z, -p.y))
        ev.to_mesh_clear()
print(f'DUMP ok: {len(frames)} frames, {len(body.data.vertices)} verts')
