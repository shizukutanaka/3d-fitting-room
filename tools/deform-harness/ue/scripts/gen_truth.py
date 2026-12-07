r"""Step U4 (no GUI): Chaos Flesh ground truth with the plugin's SimulateFlesh (Epic's Flesh Generator is private).
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\gen_truth.py"
Optional env DEFORM_U4_ONLY=truth|training to run one half. Needs U3 (FA_Body) and U2 (Body, Representative, Training).
Writes evidence/deform-stage2/dump-truth/ (Representative, 5 loops, for the harness),
/Game/DeformHarness/GC_Training (Training, for ML Deformer) and evidence/deform-stage2/truth-run.json."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
import datetime
import json
import time

import unreal

from dh_common import FPS, GAME, WORK, fail, load, log, poses_meta

with open(os.path.join(_HERE, '..', 'stage2-settings.json'), encoding='utf8') as f:
    solver = json.load(f)['chaosFlesh']['solver']
sub, its = solver['substeps'], solver['iterations']
if not isinstance(sub, int) or not isinstance(its, int):
    fail('stage2-settings.json chaosFlesh.solver substeps/iterations are not frozen')

only = os.environ.get('DEFORM_U4_ONLY', '')
lib = unreal.DeformHarnessExportLibrary
mesh, flesh = load(f'{GAME}/Body'), load(f'{GAME}/FA_Body')
runs = []
jobs = [('truth', 'Representative', 'poses.json', 5, os.path.join(WORK, 'dump-truth'), ''),
        ('training', 'Training', 'training-poses.json', 1, '', f'{GAME}/GC_Training')]
for name, anim, poses, loops, dump, cache in jobs:
    if only and only != name:
        continue
    meta = poses_meta(poses)
    if cache and unreal.EditorAssetLibrary.does_asset_exist(cache):
        unreal.EditorAssetLibrary.delete_asset(cache)
    t0 = time.time()
    log(f'{name}: {meta["frames"]} frames x {loops} loops, substeps {sub}, iterations {its}')
    if not lib.simulate_flesh(mesh, flesh, load(f'{GAME}/{anim}'), meta['frames'], FPS, loops, sub, its, dump, cache):
        fail(f'SimulateFlesh failed for {name} (see log)')
    if cache:
        unreal.EditorAssetLibrary.save_asset(cache)
    runs.append({'name': name, 'anim': f'{GAME}/{anim}', 'frames': meta['frames'], 'poseSequenceHash': meta['hash'], 'loops': loops,
                 'dump': dump or None, 'cache': cache or None, 'seconds': round(time.time() - t0, 1)})

out = {'solver': 'Chaos Flesh (UDeformableSolverComponent + UFleshComponent, driven by DeformHarnessExport SimulateFlesh)',
       'engine': unreal.SystemLibrary.get_engine_version(), 'flesh': f'{GAME}/FA_Body', 'substeps': sub, 'iterations': its,
       'timeStep': f'1/{FPS} s, fixed', 'continuous': True, 'generatedAt': datetime.datetime.utcnow().isoformat() + 'Z', 'runs': runs}
with open(os.path.join(WORK, 'truth-run.json'), 'w', encoding='utf8') as f:
    json.dump(out, f, indent=1)
log(f'wrote truth-run.json: {[(r["name"], r["seconds"]) for r in runs]}')
