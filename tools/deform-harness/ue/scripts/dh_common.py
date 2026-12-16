"""Shared settings for the stage-2 UE scripts. Paths are relative to the repo checkout."""
import json
import os

import unreal

REPO = os.environ.get('DEFORM_REPO', os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..', '..', '..')))
WORK = os.path.join(REPO, 'evidence', 'deform-stage2')
GAME = '/Game/DeformHarness'
FPS = 30


def log(msg):
    unreal.log(f'[deform-harness] {msg}')


def fail(msg):
    unreal.log_error(f'[deform-harness] {msg}')
    # SystemExit left UnrealEditor-Cmd running after configure_mld.py failed; an exception ends the commandlet with an error
    raise RuntimeError(msg)


def load(path):
    a = unreal.EditorAssetLibrary.load_asset(path)
    if a is None:
        fail(f'asset {path} not found')
    return a


def poses_meta(name):
    with open(os.path.join(WORK, name), encoding='utf8') as f:
        d = json.load(f)
    return {'frames': len(d['frames']), 'hash': d.get('poseSequenceHash')}
