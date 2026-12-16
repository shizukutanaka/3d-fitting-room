r"""Step U0d (no GUI, read-only): records what U4's own generator must call, without copying engine code.
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\discover_sim.py"
Writes evidence/deform-stage2/api-sim.json:
  decls: declaration lines of the Chaos Flesh / flesh generator headers, each UPROPERTY together with
         the member it declares (name and default), so solver timing defaults and component properties are known.
  calls: for each function defined in the flesh generator / flesh component sources, the sorted names it
         calls (identifiers only, no statements), so U4 reproduces Epic's simulation loop with public calls.
  python: Python-visible members of the classes U4 drives."""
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
ROOTS = [os.path.join(engine, 'Plugins', *p.split('/')) for p in (
    'Experimental/ChaosFlesh/Source/ChaosFleshEngine',
    'Animation/MLDeformer/ChaosFleshGenerator/Source/ChaosFleshGenerator',
    'Dataflow/Source/DataflowEditor/Private/Dataflow',
    'Dataflow/Source/DataflowEditor/Public/Dataflow',
)]
CALL_FILES = re.compile(r'(ChaosFleshGenerator\w*|FleshGenerator\w*|FleshComponent|ChaosDeformable\w*Component|'
                        r'DeformableGameplayComponent|DataflowSimulationGeometryCache)\.cpp$')
DECL_FILES = re.compile(r'(ChaosFleshGenerator\w*|FleshGenerator\w*|FleshComponent|FleshActor|ChaosDeformable\w*|'
                        r'DeformableGameplayComponent|DeformableInterface|DataflowSimulationGeometryCache)\.h$')
KEYWORDS = {'if', 'for', 'while', 'switch', 'return', 'sizeof', 'check', 'checkf', 'ensure', 'ensureMsgf', 'TEXT',
            'UE_LOG', 'LOCTEXT', 'static_cast', 'const_cast', 'reinterpret_cast', 'decltype', 'catch'}


def decls(text):
    lines = [' '.join(l.split()) for l in text.splitlines()]
    lines = [l for l in lines if l and not l.startswith('//') and not l.startswith('*') and not l.startswith('/*')]
    out = []
    for i, l in enumerate(lines):
        if l.startswith(('UPROPERTY', 'UFUNCTION')):
            nxt = lines[i + 1] if i + 1 < len(lines) else ''
            out.append(f'{l} || {nxt}'[:400])
        elif re.match(r'(class|struct|enum|public:|protected:|private:|virtual |static |[\w:<>*&, ]+\s+[\w:]+\s*\()', l):
            out.append(l[:300])
    return out[:1500]


def calls(text):
    text = re.sub(r'//[^\n]*|/\*.*?\*/', '', text, flags=re.S)
    text = re.sub(r'"(\\.|[^"\\])*"', '""', text)
    out = {}
    for m in re.finditer(r'\n[\w:<>*&, ]*?\b(\w+::~?\w+)\s*\([^;{]*\)\s*(const)?\s*(override)?\s*\{', text):
        depth, j = 1, m.end()
        while depth and j < len(text):
            depth += {'{': 1, '}': -1}.get(text[j], 0)
            j += 1
        body = text[m.end():j]
        names = set(re.findall(r'\b([A-Za-z_]\w*(?:::\w+)*)\s*(?:<[^;(){}]*>)?\s*\(', body))
        out[m.group(1)] = sorted(n for n in names if n not in KEYWORDS)
    return out


res = {'engine': engine, 'decls': {}, 'calls': {}, 'python': {}}
for root in ROOTS:
    for dp, _, files in os.walk(root):
        for f in files:
            p = os.path.join(dp, f)
            rel = os.path.relpath(p, engine)
            if DECL_FILES.search(f):
                res['decls'][rel] = decls(open(p, encoding='utf8', errors='ignore').read())
            elif CALL_FILES.search(f):
                res['calls'][rel] = calls(open(p, encoding='utf8', errors='ignore').read())

for name in ('FleshGeneratorProperties', 'FleshGeneratorComponent', 'FleshComponent', 'FleshActor', 'DeformableSolverActor',
             'DeformableSolverComponent', 'SolverTimingGroup', 'SolverEvolutionGroup', 'FleshAsset', 'GeometryCache',
             'GeometryCacheTrackStreamable', 'DeformableTetrahedralComponent', 'ChaosDeformableBindingOption'):
    cls = getattr(unreal, name, None)
    res['python'][name] = None if cls is None else sorted(n for n in dir(cls) if not n.startswith('_'))
    if cls is not None and hasattr(cls, 'static_struct'):
        try:
            res['python'][name + '.defaults'] = {k: str(getattr(cls(), k)) for k in res['python'][name]
                                                 if not callable(getattr(cls(), k, None))}
        except Exception as e:  # noqa: BLE001 - recorded, not hidden
            res['python'][name + '.defaults'] = f'error: {e}'

os.makedirs(WORK, exist_ok=True)
dst = os.path.join(WORK, 'api-sim.json')
with open(dst, 'w', encoding='utf8') as fh:
    json.dump(res, fh, indent=1)
log(f'wrote {dst}: {len(res["decls"])} headers, {sum(len(v) for v in res["calls"].values())} functions')
