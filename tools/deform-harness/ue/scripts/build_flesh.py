r"""Step U3 (no GUI): builds the Chaos Flesh asset FA_Body from the Body skeletal mesh with a Dataflow graph.
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\build_flesh.py"
Graph (node types and pin names from api-pins.json, UE 5.8.4):
  SkeletalMesh(Body) -> SkeletalMeshToCollection(bImportTransformOnly=True) -> GenerateTetrahedralCollection(SkeletalMesh)
  -> SetFleshDefaultProperties -> KinematicSkeletonConstraint(Skeleton) -> GenerateSurfaceBindings(SkeletalMesh)
  -> FleshAssetTerminal(FA_Body)
Values come from stage2-settings.json chaosFlesh; the values actually applied are written to
evidence/deform-stage2/flesh-build.json. UNVERIFIED on UE."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
import json

import unreal

from dh_common import GAME, REPO, WORK, fail, load, log

with open(os.path.join(REPO, 'tools', 'deform-harness', 'ue', 'stage2-settings.json'), encoding='utf8') as f:
    cfg = json.load(f)['chaosFlesh']
for k in ('tetrahedralizer', 'tetResolution', 'material'):
    if cfg.get(k) in ('', None):
        fail(f'stage2-settings.json chaosFlesh.{k} is empty')

tools = unreal.AssetToolsHelpers.get_asset_tools()
lib = unreal.DataflowEditorBlueprintLibrary
body = load(f'{GAME}/Body')
skeleton = body.get_editor_property('skeleton')
record = {'graph': [], 'properties': [], 'connections': []}


def fresh(name, cls, factory):
    path = f'{GAME}/{name}'
    if unreal.EditorAssetLibrary.does_asset_exist(path):
        unreal.EditorAssetLibrary.delete_asset(path)
    a = tools.create_asset(name, GAME, cls, factory)
    if a is None:
        fail(f'could not create {path}')
    return a


df = fresh('DF_Body', unreal.Dataflow, unreal.DataflowAssetFactory())
flesh = fresh('FA_Body', unreal.FleshAsset, unreal.FleshAssetFactory())


def node(type_name, base, x, y=0):
    n = lib.add_dataflow_node(df, type_name, base, unreal.Vector2D(x, y))
    if not n or str(n) == 'None':
        fail(f'add_dataflow_node({type_name}) failed')
    record['graph'].append([type_name, str(n)])
    return n


def prop(n, name, value):
    if isinstance(value, bool):
        v = 'True' if value else 'False'
    else:
        v = value if isinstance(value, str) else json.dumps(value)
    if not lib.set_dataflow_node_property(df, n, name, v):
        fail(f'set_dataflow_node_property({n}, {name}, {v}) failed')
    record['properties'].append([str(n), name, v])


def wire(a, out, b, inp):
    if not lib.connect_dataflow_nodes(df, a, out, b, inp):
        fail(f'connect {a}.{out} -> {b}.{inp} failed')
    record['connections'].append([str(a), out, str(b), inp])


mat = cfg['material']
sk = node('FGetSkeletalMeshDataflowNode', 'SkeletalMesh', 0)
prop(sk, 'SkeletalMesh', body.get_path_name())
skel = node('FGetSkeletonDataflowNode', 'Skeleton', 0, 200)
prop(skel, 'Skeleton', skeleton.get_path_name())
bones = node('FSkeletalMeshToCollectionDataflowNode', 'Bones', 300)
prop(bones, 'bImportTransformOnly', True)
wire(sk, 'SkeletalMesh', bones, 'SkeletalMesh')
tet = node('FGenerateTetrahedralCollectionDataflowNodes', 'Tetrahedralize', 600)
prop(tet, 'Method', cfg['tetrahedralizer'])
prop(tet, 'NumCells', int(cfg['tetResolution']))
prop(tet, 'OffsetPercent', float(cfg['isoStuffingOffsetPercent']))
wire(bones, 'Collection', tet, 'Collection')
wire(sk, 'SkeletalMesh', tet, 'SkeletalMesh')
props = node('FSetFleshDefaultPropertiesNode', 'Material', 900)
for k in ('Density', 'VertexStiffness', 'VertexDamping', 'VertexIncompressibility', 'VertexInflation'):
    prop(props, k, float(mat[k]))
wire(tet, 'Collection', props, 'Collection')
kin = node('FKinematicSkeletonConstraintDataflowNode', 'Kinematics', 1200)
prop(kin, 'ExclusionList', cfg['kinematicExclusionList'])
wire(props, 'Collection', kin, 'Collection')
wire(skel, 'Skeleton', kin, 'SkeletonIn')
bind = node('FGenerateSurfaceBindings', 'SurfaceBindings', 1500)
wire(kin, 'Collection', bind, 'Collection')
wire(sk, 'SkeletalMesh', bind, 'SkeletalMeshIn')
term = node('FFleshAssetTerminalDataflowNode', 'FleshTerminal', 1800)
prop(term, 'FleshAsset', flesh.get_path_name())
wire(bind, 'Collection', term, 'Collection')

flesh.set_dataflow_asset(df)
flesh.set_dataflow_terminal(str(term))
flesh.set_editor_property('skeletal_mesh', body)
flesh.set_editor_property('skeleton', skeleton)
flesh.set_editor_property('target_deformation_skeleton', body)
if not unreal.DataflowBlueprintLibrary.regenerate_asset_from_dataflow(flesh, False):
    fail('regenerate_asset_from_dataflow(FA_Body) returned false')
unreal.EditorAssetLibrary.save_asset(df.get_path_name())
unreal.EditorAssetLibrary.save_asset(flesh.get_path_name())

record.update({'settings': cfg, 'engine': unreal.SystemLibrary.get_engine_version(), 'dataflow': df.get_path_name(), 'flesh': flesh.get_path_name()})
os.makedirs(WORK, exist_ok=True)
with open(os.path.join(WORK, 'flesh-build.json'), 'w', encoding='utf8') as f:
    json.dump(record, f, indent=1)
log(f'built {flesh.get_path_name()} from {df.get_path_name()} ({len(record["graph"])} nodes)')
