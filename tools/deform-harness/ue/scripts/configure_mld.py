"""Step U6 (no GUI after U5): writes the frozen Neural Morph settings into MLD_Body.
Values are those of tools/deform-harness/ue/stage2-settings.json (frozen before training).
UNVERIFIED property names; any rejected name stops the script and is reported."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)
import json

import unreal

from dh_common import GAME, REPO, fail, load, log

with open(os.path.join(REPO, 'tools', 'deform-harness', 'ue', 'stage2-settings.json'), encoding='utf8') as f:
    settings = json.load(f)['neuralMorph']

mld = load(f'{GAME}/MLD_Body')
try:
    model = unreal.DeformHarnessExportLibrary.get_ml_deformer_model(mld)
except Exception as e:  # noqa: BLE001
    fail(f'cannot read MLD_Body.model from Python ({e}); report this, U5 may need a getter in the plugin')
if model is None or not isinstance(model, unreal.NeuralMorphModel):
    fail(f'MLD_Body model is {type(model).__name__}: run set_model.py (U5) first')
model.set_editor_property('skeletal_mesh', load(f'{GAME}/Body'))
# does_asset_exist first: load_asset logs an Error for a missing asset, which makes the commandlet exit 1
gc = load(f'{GAME}/GC_Training') if unreal.EditorAssetLibrary.does_asset_exist(f'{GAME}/GC_Training') else None
if gc is None:
    log('GC_Training not found yet (U4): training inputs left unset, run this script again after U4')
else:
    inp = unreal.MLDeformerGeomCacheTrainingInputAnim()
    inp.set_editor_property('anim_sequence', load(f'{GAME}/Training'))
    inp.set_editor_property('geometry_cache', gc)
    inp.set_editor_property('enabled', True)
    model.set_editor_property('training_input_anims', [inp])
    log('training input: Training + GC_Training')
for k, v in settings.items():
    if k.startswith('$'):
        continue
    if k == 'mode':
        v = getattr(unreal.NeuralMorphMode, v)
    try:
        model.set_editor_property(k, v)
    except Exception as e:  # noqa: BLE001 - report every rejected setting
        fail(f'property {k}={v!r} rejected: {e}')
    log(f'set {k} = {v!r}')
unreal.EditorAssetLibrary.save_asset(f'{GAME}/MLD_Body')

