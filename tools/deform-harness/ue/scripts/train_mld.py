r"""Step U7 [GPU] (no manual GUI operation): trains MLD_Body and records the wall-clock time.
Runs in the full editor (the ML Deformer editor must exist), which opens a window and closes itself:
   UnrealEditor.exe C:\DH\DeformHarness.uproject -ExecutePythonScript="<repo>\tools\deform-harness\ue\scripts\train_mld.py"
Environment: DEFORM_REPO=<repo>; DEFORM_TRAIN_ITERATIONS=1000 for the timing run (stage2-settings.json is not changed;
the value used is recorded). Without it the frozen neuralMorph.num_iterations is used.
Writes evidence/deform-stage2/train-<iterations>.json. UNVERIFIED on UE."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
import json
import time

import unreal

from dh_common import GAME, REPO, WORK, fail, load, log

with open(os.path.join(REPO, 'tools', 'deform-harness', 'ue', 'stage2-settings.json'), encoding='utf8') as f:
    frozen = json.load(f)['neuralMorph']['num_iterations']
iterations = int(os.environ.get('DEFORM_TRAIN_ITERATIONS', frozen))

path = f'{GAME}/MLD_Body'
mld = load(path)
record = {'asset': path, 'iterations': iterations, 'frozenIterations': frozen, 'timingRun': iterations != frozen,
          'engine': unreal.SystemLibrary.get_engine_version(), 'startedAt': time.strftime('%Y-%m-%dT%H:%M:%S%z')}
try:
    m = unreal.DeformHarnessExportLibrary.get_ml_deformer_model(mld)
    m.set_editor_property('num_iterations', iterations)
    record['trainingDevice'] = m.get_training_device()
except Exception as e:  # noqa: BLE001
    record['setIterationsError'] = str(e)
    fail(f'cannot set num_iterations on the model: {e}')

t0 = time.time()
ok = unreal.DeformHarnessExportLibrary.train_ml_deformer(mld)
record['seconds'] = round(time.time() - t0, 1)
record['ok'] = bool(ok)
os.makedirs(WORK, exist_ok=True)
with open(os.path.join(WORK, f'train-{iterations}.json'), 'w', encoding='utf8') as f:
    json.dump(record, f, indent=1)
log(f'training {"finished" if ok else "FAILED"} in {record["seconds"]} s ({iterations} iterations)')
if ok:
    unreal.EditorAssetLibrary.save_asset(path)
unreal.SystemLibrary.quit_editor()
