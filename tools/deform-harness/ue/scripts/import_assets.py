"""Step U2 (no GUI): imports body + animations and creates the ML Deformer asset.
   UnrealEditor-Cmd.exe DeformHarness.uproject -run=pythonscript -script="<repo>/tools/deform-harness/ue/scripts/import_assets.py"
Inputs (from step W3): evidence/deform-stage2/{body.fbx, representative.fbx, training.fbx}.
UNVERIFIED: written against the UE 5.5 Python API docs without a UE machine."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import unreal

from dh_common import FPS, GAME, WORK, fail, load, log


def import_fbx(path, dest, name, skeleton=None):
    ui = unreal.FbxImportUI()
    ui.set_editor_property('import_mesh', skeleton is None)
    ui.set_editor_property('import_as_skeletal', True)
    ui.set_editor_property('import_animations', skeleton is not None)
    ui.set_editor_property('import_materials', False)
    ui.set_editor_property('import_textures', False)
    ui.set_editor_property('mesh_type_to_import', unreal.FBXImportType.FBXIT_SKELETAL_MESH if skeleton is None else unreal.FBXImportType.FBXIT_ANIMATION)
    if skeleton is not None:
        ui.set_editor_property('skeleton', skeleton)
        ad = ui.get_editor_property('anim_sequence_import_data')
        ad.set_editor_property('animation_length', unreal.FBXAnimationLengthImportType.FBXALIT_EXPORTED_TIME)
        ad.set_editor_property('use_default_sample_rate', False)
        ad.set_editor_property('custom_sample_rate', FPS)
    sm = ui.get_editor_property('skeletal_mesh_import_data')
    sm.set_editor_property('preserve_smoothing_groups', True)
    t = unreal.AssetImportTask()
    t.set_editor_property('filename', path)
    t.set_editor_property('destination_path', dest)
    t.set_editor_property('destination_name', name)
    t.set_editor_property('automated', True)
    t.set_editor_property('replace_existing', True)
    t.set_editor_property('save', True)
    t.set_editor_property('options', ui)
    unreal.AssetToolsHelpers.get_asset_tools().import_asset_tasks([t])
    paths = list(t.get_editor_property('imported_object_paths'))
    if not paths:
        fail(f'import of {path} produced nothing')
    log(f'imported {path} -> {paths}')
    return paths


for f in ('body.fbx', 'representative.fbx', 'training.fbx'):
    if not os.path.exists(os.path.join(WORK, f)):
        fail(f'missing {os.path.join(WORK, f)} (run step W3 first)')

import_fbx(os.path.join(WORK, 'body.fbx'), GAME, 'Body')
mesh = load(f'{GAME}/Body')
skeleton = mesh.get_editor_property('skeleton')
import_fbx(os.path.join(WORK, 'representative.fbx'), GAME, 'Representative', skeleton)
import_fbx(os.path.join(WORK, 'training.fbx'), GAME, 'Training', skeleton)

tools = unreal.AssetToolsHelpers.get_asset_tools()
mld = tools.create_asset('MLD_Body', GAME, unreal.MLDeformerAsset, unreal.MLDeformerFactory())
if mld is None:
    fail('could not create the ML Deformer asset')
log('created ML Deformer asset; choose "Neural Morph Model" in its editor (step U5, GUI)')
unreal.EditorAssetLibrary.save_directory(GAME)
