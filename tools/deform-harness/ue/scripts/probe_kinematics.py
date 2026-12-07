r"""Read-only for FA_Body (diagnosis of U4): FA_Body has no kinematic vertices (flesh-describe.json: Kinematics 0
elements, KinematicWeight all 0, one Transform with no bone name), so the body falls instead of following the bones.
This builds candidate graphs as separate probe assets (DF_Probe_*, FA_Probe_* in /Game/DeformHarness/Probe), lists
each collection and simulates the first 60 Representative frames into evidence/deform-stage2/probe-<name>/.
Nothing is chosen here; the variant for U3 is picked from the result. Node types and pins: api-pins.json (UE 5.8.4).
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\probe_kinematics.py"
Writes evidence/deform-stage2/probe-kinematics.json and flesh-probe-<name>.json."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
import json

import unreal

from dh_common import FPS, GAME, REPO, WORK, fail, load, log

FRAMES = 60
PROBE = f'{GAME}/Probe'
with open(os.path.join(REPO, 'tools', 'deform-harness', 'ue', 'stage2-settings.json'), encoding='utf8') as f:
    settings = json.load(f)
cfg = settings['chaosFlesh']
sub, its = int(cfg['solver']['substeps']), int(cfg['solver']['iterations'])

tools = unreal.AssetToolsHelpers.get_asset_tools()
lib = unreal.DataflowEditorBlueprintLibrary
dh = unreal.DeformHarnessExportLibrary
body = load(f'{GAME}/Body')
skeleton = body.get_editor_property('skeleton')
anim = load(f'{GAME}/Representative')


def fresh(name, cls, factory):
    path = f'{PROBE}/{name}'
    if unreal.EditorAssetLibrary.does_asset_exist(path):
        unreal.EditorAssetLibrary.delete_asset(path)
    a = tools.create_asset(name, PROBE, cls, factory)
    if a is None:
        raise RuntimeError(f'could not create {path}')
    return a


class Graph:
    def __init__(self, df):
        self.df, self.x, self.record = df, 0, {'graph': [], 'properties': [], 'connections': []}

    def node(self, type_name, base, **props):
        self.x += 300
        n = lib.add_dataflow_node(self.df, type_name, base, unreal.Vector2D(self.x, 0))
        if not n or str(n) == 'None':
            raise RuntimeError(f'add_dataflow_node({type_name}) failed')
        self.record['graph'].append([type_name, str(n)])
        for k, v in props.items():
            v = v if isinstance(v, str) else json.dumps(v)
            if not lib.set_dataflow_node_property(self.df, n, k, v):
                raise RuntimeError(f'set_dataflow_node_property({n}, {k}, {v}) failed')
            self.record['properties'].append([str(n), k, v])
        return n

    def wire(self, a, out, b, inp):
        if not lib.connect_dataflow_nodes(self.df, a, out, b, inp):
            raise RuntimeError(f'connect {a}.{out} -> {b}.{inp} failed')
        self.record['connections'].append([str(a), out, str(b), inp])


def kin_skeleton(g, c, sk, skel):
    k = g.node('FKinematicSkeletonConstraintDataflowNode', 'Kinematics', ExclusionList=cfg['kinematicExclusionList'])
    g.wire(c[0], c[1], k, 'Collection')
    g.wire(skel, 'Skeleton', k, 'SkeletonIn')
    return k, 'Collection'


def kin_tetbind(g, c, sk, skel):
    k = g.node('FKinematicTetrahedralBindingsDataflowNode', 'KinematicTetBindings', ExclusionList='')
    g.wire(c[0], c[1], k, 'Collection')
    g.wire(sk, 'SkeletalMesh', k, 'SkeletalMeshIn')
    return k, 'Collection'


def kin_skminit(g, c, sk, skel):
    k = g.node('FKinematicSkeletalMeshInitializationDataflowNode', 'KinematicSkmInit')
    g.wire(c[0], c[1], k, 'Collection')
    g.wire(sk, 'SkeletalMesh', k, 'SkeletalMeshIn')
    return k, 'Collection'


# name: (import the skeleton's transforms into the collection before tetrahedralizing, kinematic node)
VARIANTS = {
    'base': (False, kin_skeleton),
    'bones_skeleton': (True, kin_skeleton),
    'tetbind': (False, kin_tetbind),
    'bones_tetbind': (True, kin_tetbind),
    'skminit': (False, kin_skminit),
}


def build(name, with_bones, kinematic):
    df = fresh(f'DF_Probe_{name}', unreal.Dataflow, unreal.DataflowAssetFactory())
    flesh = fresh(f'FA_Probe_{name}', unreal.FleshAsset, unreal.FleshAssetFactory())
    g = Graph(df)
    sk = g.node('FGetSkeletalMeshDataflowNode', 'SkeletalMesh', SkeletalMesh=body.get_path_name())
    skel = g.node('FGetSkeletonDataflowNode', 'Skeleton', Skeleton=skeleton.get_path_name())
    tet = g.node('FGenerateTetrahedralCollectionDataflowNodes', 'Tetrahedralize', Method=cfg['tetrahedralizer'],
                 NumCells=int(cfg['tetResolution']), OffsetPercent=float(cfg['isoStuffingOffsetPercent']))
    g.wire(sk, 'SkeletalMesh', tet, 'SkeletalMesh')
    if with_bones:
        bones = g.node('FSkeletalMeshToCollectionDataflowNode', 'Bones', bImportTransformOnly=True)
        g.wire(sk, 'SkeletalMesh', bones, 'SkeletalMesh')
        g.wire(bones, 'Collection', tet, 'Collection')
    c = kinematic(g, (tet, 'Collection'), sk, skel)
    mat = g.node('FSetFleshDefaultPropertiesNode', 'Material', **{k: float(v) for k, v in cfg['material'].items()})
    g.wire(c[0], c[1], mat, 'Collection')
    bind = g.node('FGenerateSurfaceBindings', 'SurfaceBindings')
    g.wire(mat, 'Collection', bind, 'Collection')
    g.wire(sk, 'SkeletalMesh', bind, 'SkeletalMeshIn')
    term = g.node('FFleshAssetTerminalDataflowNode', 'FleshTerminal', FleshAsset=flesh.get_path_name())
    g.wire(bind, 'Collection', term, 'Collection')
    flesh.set_dataflow_asset(df)
    flesh.set_dataflow_terminal(str(term))
    flesh.set_editor_property('skeletal_mesh', body)
    flesh.set_editor_property('skeleton', skeleton)
    flesh.set_editor_property('target_deformation_skeleton', body)
    if not unreal.DataflowBlueprintLibrary.regenerate_asset_from_dataflow(flesh, False):
        raise RuntimeError('regenerate_asset_from_dataflow returned false')
    unreal.EditorAssetLibrary.save_asset(df.get_path_name())
    unreal.EditorAssetLibrary.save_asset(flesh.get_path_name())
    return flesh, g.record


os.makedirs(WORK, exist_ok=True)
summary = {'engine': unreal.SystemLibrary.get_engine_version(), 'frames': FRAMES, 'substeps': sub, 'iterations': its, 'variants': {}}
for name, (with_bones, kinematic) in VARIANTS.items():
    entry = summary['variants'].setdefault(name, {'importBones': with_bones, 'kinematicNode': kinematic.__name__})
    try:
        flesh, entry['build'] = build(name, with_bones, kinematic)
        desc = os.path.join(WORK, f'flesh-probe-{name}.json')
        if not dh.describe_flesh(flesh, desc):
            raise RuntimeError('DescribeFlesh failed')
        with open(desc, encoding='utf8') as f:
            d = json.load(f)
        entry['kinematicsElements'] = d.get('Kinematics', {}).get('elements')
        entry['kinematicWeightNonZero'] = d.get('Vertices', {}).get('attributes', {}).get('KinematicWeight', {}).get('nonZero')
        entry['transforms'] = d.get('Transform', {}).get('elements')
        dump = os.path.join(WORK, f'probe-{name}')
        if not dh.simulate_flesh(body, flesh, anim, FRAMES, FPS, 1, sub, its, dump, ''):
            raise RuntimeError('SimulateFlesh failed (see the log above)')
        entry['dump'] = dump
    except Exception as e:  # one failing variant must not hide the others
        entry['error'] = str(e)
        unreal.log_warning(f'[deform-harness] probe {name}: {e}')
    log(f'probe {name}: {json.dumps({k: v for k, v in entry.items() if k != "build"})}')

with open(os.path.join(WORK, 'probe-kinematics.json'), 'w', encoding='utf8') as f:
    json.dump(summary, f, indent=1)
if all('error' in v for v in summary['variants'].values()):
    fail('every probe variant failed')
log(f'wrote {os.path.join(WORK, "probe-kinematics.json")}')
