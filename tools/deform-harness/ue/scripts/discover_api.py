r"""Step U0 (no GUI, read-only): records what the installed engine actually offers for
U3 (Dataflow / Chaos Flesh), U4 (Flesh Generator), U5 (ML Deformer model) and U7 (training),
so those scripts are written against real names instead of guesses.
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\discover_api.py"
Writes evidence/deform-stage2/api-discovery.json (send it back as is)."""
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
out = {'engine': engine, 'engineVersion': unreal.SystemLibrary.get_engine_version(), 'python': {}, 'headers': {}, 'pythonFiles': {}}

CLASSES = ['FleshAsset', 'FleshAssetFactory', 'FleshActor', 'FleshComponent', 'FleshGeneratorComponent', 'FleshGeneratorProperties',
           'DeformableSolverActor', 'DeformableSolverComponent', 'ChaosCacheManager', 'Dataflow', 'DataflowAssetFactory',
           'DataflowBlueprintLibrary', 'DataflowEditorBlueprintLibrary', 'MLDeformerAsset', 'MLDeformerModel', 'NeuralMorphModel',
           'NeuralMorphTrainingModel', 'NeuralMorphPythonTrainingModel', 'MLDeformerGeomCacheTrainingInputAnim', 'MLDeformerComponent']
for c in CLASSES:
    cls = getattr(unreal, c, None)
    out['python'][c] = None if cls is None else sorted(n for n in dir(cls) if not n.startswith('_'))
out['python']['unrealNamesMatching'] = sorted(n for n in dir(unreal) if re.search(r'Flesh|MLDeformer|NeuralMorph|Dataflow|Deformable', n))

PLUGIN_DIRS = ['ChaosFlesh', 'MLDeformer', 'NeuralMorph', 'Dataflow', 'ChaosFleshGenerator']
WANT = re.compile(r'(struct|class)\s+\w*_API\s+(\w+)|(struct|class)\s+(F\w+Node\w*)\s*:|DATAFLOW_NODE_DEFINE_INTERNAL\([^)]*\)|UFUNCTION\([^)]*\)\s*\n\s*[^;{]+|\b(SetModel|Train|TrainModel|Generate\w*|StartGenerat\w*|OnGenerate\w*)\s*\([^;{]*', re.M)
for root, dirs, files in os.walk(os.path.join(engine, 'Plugins')):
    if not any(p.lower() in root.lower() for p in PLUGIN_DIRS):
        continue
    for f in files:
        p = os.path.join(root, f)
        rel = os.path.relpath(p, engine)
        if f.endswith('.h') and ('Public' in root or 'Classes' in root or 'Private' in root):
            try:
                s = open(p, encoding='utf8', errors='ignore').read()
            except OSError:
                continue
            hits = [m.group(0).strip()[:300] for m in WANT.finditer(s)]
            if hits:
                out['headers'][rel] = hits[:200]
        elif f.endswith('.py'):
            try:
                s = open(p, encoding='utf8', errors='ignore').read()
            except OSError:
                continue
            out['pythonFiles'][rel] = re.findall(r'^\s*(?:class|def)\s+\w+[^:]*:', s, re.M)[:200]

os.makedirs(WORK, exist_ok=True)
dst = os.path.join(WORK, 'api-discovery.json')
with open(dst, 'w', encoding='utf8') as fh:
    json.dump(out, fh, indent=1)
log(f'wrote {dst}: {len(out["headers"])} headers, {len(out["pythonFiles"])} python files')
