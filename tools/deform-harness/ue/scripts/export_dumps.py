"""Step U9 (no GUI): dumps ground truth and candidate vertex positions for the harness.
   UnrealEditor-Cmd.exe DeformHarness.uproject -run=pythonscript -script="<repo>/tools/deform-harness/ue/scripts/export_dumps.py"
Needs: dump-truth from U4 (gen_truth.py; or a GC_Truth Geometry Cache, exported here), MLD_Body trained, BP_BodyMLD, Representative anim. Writes evidence/deform-stage2/dump-{truth,mld,lbs}/."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import unreal

from dh_common import FPS, GAME, WORK, fail, load, log, poses_meta

frames = poses_meta('poses.json')['frames']
lib = unreal.DeformHarnessExportLibrary
mesh = load(f'{GAME}/Body')

if os.path.exists(os.path.join(WORK, 'dump-truth', 'meta.json')):
    log('dump-truth already written by U4 (gen_truth.py)')
elif not lib.export_geometry_cache(load(f'{GAME}/GC_Truth'), mesh, os.path.join(WORK, 'dump-truth'), frames, FPS, 5):
    fail('ground-truth export failed (see log)')
else:
    log('wrote dump-truth from GC_Truth')

world = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem).get_editor_world()
anim = load(f'{GAME}/Representative')


def dump(name, actor_class):
    actor = unreal.EditorLevelLibrary.spawn_actor_from_class(actor_class, unreal.Vector(0, 0, 0))
    comp = actor.get_component_by_class(unreal.SkeletalMeshComponent)
    comp.set_skeletal_mesh_asset(mesh)
    comp.set_animation_mode(unreal.AnimationMode.ANIMATION_SINGLE_NODE)
    comp.set_animation(anim)
    mc = actor.get_component_by_class(unreal.MLDeformerComponent)
    if mc is not None:
        mc.set_deformer_asset(load(f'{GAME}/MLD_Body'))
        mc.update_skeletal_mesh_component()
    ok = lib.export_skinned_component(comp, os.path.join(WORK, name), frames, FPS)
    actor.destroy_actor()
    if not ok:
        fail(f'{name} export failed (see log)')
    log(f'wrote {name}')


dump('dump-lbs', unreal.SkeletalMeshActor)
# BP_BodyMLD: Blueprint with a Skeletal Mesh Component + ML Deformer Component (step U8, GUI)
dump('dump-mld', unreal.EditorAssetLibrary.load_blueprint_class(f'{GAME}/BP_BodyMLD'))
