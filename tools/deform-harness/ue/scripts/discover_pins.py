r"""Step U0b/U0c (no GUI, read-only): records the input/output pins and settable properties of the
Dataflow nodes U3 needs, and the declarations of the generators U4 can use, so U3/U4 are written
against real names.
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\discover_pins.py"
Writes evidence/deform-stage2/api-pins.json (declaration lines only, not whole engine files)."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
import json
import re

import unreal

from dh_common import WORK, log

engine = os.path.abspath(unreal.Paths.convert_relative_path_to_full(unreal.Paths.engine_dir()))
NODE_HEADERS = re.compile(r'ChaosFlesh\w*Node\w*\.h$|ChaosFleshImportGEO\.h$|GeometryCollectionSkeletalMeshToCollectionNode\.h$|'
                          r'GeometryCollectionSkeletonToCollectionNode\.h$|DataflowSkeletalMesh\w*\.h$|\w*SkeletalMesh\w*Node\w*\.h$')
API_HEADERS = re.compile(r'(ChaosFleshGenerator|FleshGenerator\w*|DataflowSimulationGenerator|MLDeformerEditorToolkit|MLDeformerEditorModel|'
                         r'MLDeformerAsset|MLDeformerModel|ChaosFleshCommands|FleshAssetConversion|ChaosCacheEditor\w*|CacheManagerActor|'
                         r'ChaosDeformableSolverComponent|ChaosDeformableSolverActor|ChaosDeformableTetrahedralComponent|ChaosDeformablePhysicsComponent|'
                         r'FleshComponent|FleshActor|GeometryCacheTrackStreamable|GeometryCacheMeshData|GeometryCacheCodec\w*|GeometryCacheHelpers|'
                         r'GeometryCacheTrack|GeometryCache)\.h$')
out = {'engine': engine, 'nodes': {}, 'api': {}}
for root, dirs, files in os.walk(os.path.join(engine, 'Plugins')):
    for f in files:
        p = os.path.join(root, f)
        rel = os.path.relpath(p, engine)
        if NODE_HEADERS.search(f):
            s = open(p, encoding='utf8', errors='ignore').read()
            for m in re.finditer(r'struct\s+(?:\w+_API\s+)?(F\w+)\s*:\s*public\s+(\w+)(.*?)\n};', s, re.S):
                body = m.group(3)
                props = []
                for pm in re.finditer(r'UPROPERTY\(([^;]*?)\)\s*\n\s*([^;]+);', body):
                    props.append({'meta': ' '.join(pm.group(1).split())[:240], 'decl': ' '.join(pm.group(2).split())[:200]})
                regs = re.findall(r'Register(Input|Output)Connection\(\s*&?([^,);]+)', body)
                define = re.search(r'DATAFLOW_NODE_DEFINE_INTERNAL\(([^)]*)\)', body)
                out['nodes'][m.group(1)] = {'file': rel, 'base': m.group(2), 'define': define.group(1) if define else None,
                                           'properties': props, 'connections': [[k, v.strip()] for k, v in regs]}
        elif API_HEADERS.search(f):
            s = open(p, encoding='utf8', errors='ignore').read()
            lines = [' '.join(l.split()) for l in s.splitlines()]
            keep = [l for l in lines if re.match(r'(class|struct|public:|protected:|private:|UFUNCTION|UPROPERTY|virtual |static |[\w:<>*&, ]+\s+\w+\s*\()', l)]
            out['api'][rel] = keep[:600]
os.makedirs(WORK, exist_ok=True)
dst = os.path.join(WORK, 'api-pins.json')
with open(dst, 'w', encoding='utf8') as fh:
    json.dump(out, fh, indent=1)
log(f'wrote {dst}: {len(out["nodes"])} nodes, {len(out["api"])} api headers')
