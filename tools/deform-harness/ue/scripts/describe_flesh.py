r"""Read-only (diagnosis of U4): lists the groups and attributes of FA_Body's collection, to see whether
the KinematicSkeletonConstraint of U3 produced any kinematic vertices and a skeleton transform source.
   UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\describe_flesh.py"
Writes evidence/deform-stage2/flesh-describe.json."""
import os
import sys

# -run=pythonscript does not put the script's folder on sys.path
_HERE = os.path.dirname(os.path.abspath(globals().get('__file__') or os.path.join(os.environ.get('DEFORM_REPO', ''), 'tools', 'deform-harness', 'ue', 'scripts', '_')))
if _HERE not in sys.path:
    sys.path.insert(0, _HERE)

import unreal

from dh_common import GAME, WORK, fail, load, log

out = os.path.join(WORK, 'flesh-describe.json')
if not unreal.DeformHarnessExportLibrary.describe_flesh(load(f'{GAME}/FA_Body'), out):
    fail('DescribeFlesh failed (see the log above)')
log(f'wrote {out}')
