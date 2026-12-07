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
model = mld.get_editor_property('model')
if model is None or not isinstance(model, unreal.NeuralMorphModel):
    fail('MLD_Body has no Neural Morph model yet: open it and pick "Neural Morph Model" (step U5)')
model.set_editor_property('skeletal_mesh', load(f'{GAME}/Body'))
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
log('training inputs (Training anim + its Chaos Flesh Geometry Cache) are assigned in the ML Deformer editor (step U7, GUI)')
