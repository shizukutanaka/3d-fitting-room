r"""Step U8 (no GUI): creates BP_BodyMLD = SkeletalMeshActor + ML Deformer Component (MLD_Body).
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\create_bp.py"
UNVERIFIED: written from the UE 5.7 Python API docs (BlueprintFactory, SubobjectDataSubsystem)."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import unreal

from dh_common import GAME, fail, load, log

NAME = 'BP_BodyMLD'
path = f'{GAME}/{NAME}'
if unreal.EditorAssetLibrary.does_asset_exist(path):
    unreal.EditorAssetLibrary.delete_asset(path)

factory = unreal.BlueprintFactory()
factory.set_editor_property('parent_class', unreal.SkeletalMeshActor)
bp = unreal.AssetToolsHelpers.get_asset_tools().create_asset(NAME, GAME, unreal.Blueprint, factory)
if bp is None:
    fail('could not create the Blueprint')

sub = unreal.get_engine_subsystem(unreal.SubobjectDataSubsystem)
handles = sub.k2_gather_subobject_data_for_blueprint(bp)
if not handles:
    fail('Blueprint has no subobjects')
root = handles[0]
params = unreal.AddNewSubobjectParams(parent_handle=root, new_class=unreal.MLDeformerComponent, blueprint_context=bp)
handle, reason = sub.add_new_subobject(params)
if not unreal.SubobjectDataBlueprintFunctionLibrary.is_handle_valid(handle):
    fail(f'adding MLDeformerComponent failed: {reason}')
data = unreal.SubobjectDataBlueprintFunctionLibrary.get_data(handle)
comp = unreal.SubobjectDataBlueprintFunctionLibrary.get_object_for_blueprint(data, bp)
comp.set_editor_property('deformer_asset', load(f'{GAME}/MLD_Body'))

unreal.BlueprintEditorLibrary.compile_blueprint(bp)
cdo = unreal.get_default_object(unreal.BlueprintEditorLibrary.generated_class(bp))
cdo.get_editor_property('skeletal_mesh_component').set_skeletal_mesh_asset(load(f'{GAME}/Body'))
unreal.EditorAssetLibrary.save_asset(path)
log(f'created {path}: SkeletalMeshActor(Body) + MLDeformerComponent(MLD_Body)')
