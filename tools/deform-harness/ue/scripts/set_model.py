r"""Step U5 (no GUI): gives MLD_Body a Neural Morph Model through the plugin (UMLDeformerAsset::SetModel).
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\set_model.py"
Rebuild the plugin first (it gained SetNeuralMorphModel / TrainMLDeformer). UNVERIFIED on UE."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import unreal

from dh_common import GAME, fail, load, log

path = f'{GAME}/MLD_Body'
mld = load(path)
if not unreal.DeformHarnessExportLibrary.set_neural_morph_model(mld):
    fail('SetNeuralMorphModel failed (see log)')
model = mld.get_editor_property('model') if 'model' in dir(mld) else None
log(f'model after U5: {type(model).__name__ if model else "not readable from Python (expected; configure_mld.py checks it)"}')
unreal.EditorAssetLibrary.save_asset(path)
