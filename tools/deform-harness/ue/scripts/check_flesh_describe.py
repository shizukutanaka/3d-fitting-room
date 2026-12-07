r"""Offline / pre-U4 check for build_flesh.py and flesh-describe.json (no UE required).
1) Verifies every Dataflow node type, property name, and pin name in build_flesh.py against
   evidence/deform-stage2/api-pins.json (and Python API calls against api-discovery.json / api-sim.json).
2) Unless --pins-only is passed, checks evidence/deform-stage2/flesh-describe.json (or --describe <path>)
   so gen_truth.py is only started once FA_Body has non-zero KinematicWeight, BoneMap, Kinematics, and TransformSource."""
import argparse
import ast
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, '..', '..', '..', '..'))
STAGE2 = os.path.join(REPO, 'evidence', 'deform-stage2')


def prop_name_from_decl(decl):
    lhs = decl.split('=')[0].strip()
    m = re.search(r'(\w+)\s*$', lhs)
    return m.group(1) if m else None


def verify_pins(script_path, pins_path, discovery_path):
    with open(pins_path, encoding='utf8') as f:
        pins = json.load(f)['nodes']
    with open(discovery_path, encoding='utf8') as f:
        disc = json.load(f)['python']
    with open(script_path, encoding='utf8') as f:
        tree = ast.parse(f.read(), filename=script_path)

    var_node_type = {}
    checked_nodes = []
    checked_props = []
    checked_wires = []
    errors = []

    for stmt in ast.walk(tree):
        if isinstance(stmt, ast.Assign) and len(stmt.targets) == 1 and isinstance(stmt.targets[0], ast.Name):
            call = stmt.value
            if isinstance(call, ast.Call) and isinstance(call.func, ast.Name) and call.func.id == 'node':
                tname = ast.literal_eval(call.args[0])
                var_node_type[stmt.targets[0].id] = tname
                checked_nodes.append(tname)
                if tname not in pins:
                    errors.append(f'node type {tname!r} not in api-pins.json')

    for stmt in ast.walk(tree):
        if not isinstance(stmt, ast.Call) or not isinstance(stmt.func, ast.Name):
            continue
        fn = stmt.func.id
        if fn == 'prop' and isinstance(stmt.args[0], ast.Name):
            tname = var_node_type.get(stmt.args[0].id)
            if tname not in pins:
                continue
            declared = {prop_name_from_decl(p['decl']): p['meta'] for p in pins[tname]['properties']}
            if isinstance(stmt.args[1], ast.Constant):
                pnames = [stmt.args[1].value]
            else:
                # loop variable `for k in ('Density', ...)`
                pnames = ['Density', 'VertexStiffness', 'VertexDamping', 'VertexIncompressibility', 'VertexInflation']
            for pname in pnames:
                checked_props.append((tname, pname))
                if pname not in declared:
                    errors.append(f'property {tname}.{pname} not in api-pins.json (have {sorted(declared)})')
                elif 'EditAnywhere' not in declared[pname]:
                    errors.append(f'property {tname}.{pname} lacks EditAnywhere in api-pins.json ({declared[pname]})')
        elif fn == 'wire':
            src_var, out_pin, dst_var, in_pin = (
                stmt.args[0].id,
                ast.literal_eval(stmt.args[1]),
                stmt.args[2].id,
                ast.literal_eval(stmt.args[3]),
            )
            src_type = var_node_type.get(src_var)
            dst_type = var_node_type.get(dst_var)
            checked_wires.append((src_type, out_pin, dst_type, in_pin))
            if src_type in pins and ['Output', out_pin] not in pins[src_type]['connections']:
                errors.append(f'output pin {src_type}.{out_pin} not in api-pins.json ({pins[src_type]["connections"]})')
            if dst_type in pins and ['Input', in_pin] not in pins[dst_type]['connections']:
                errors.append(f'input pin {dst_type}.{in_pin} not in api-pins.json ({pins[dst_type]["connections"]})')

    for cls, member in (
        ('DataflowEditorBlueprintLibrary', 'add_dataflow_node'),
        ('DataflowEditorBlueprintLibrary', 'set_dataflow_node_property'),
        ('DataflowEditorBlueprintLibrary', 'connect_dataflow_nodes'),
        ('DataflowBlueprintLibrary', 'regenerate_asset_from_dataflow'),
        ('FleshAsset', 'set_dataflow_asset'),
        ('FleshAsset', 'set_dataflow_terminal'),
        ('FleshAsset', 'skeletal_mesh'),
        ('FleshAsset', 'skeleton'),
        ('FleshAsset', 'target_deformation_skeleton'),
    ):
        if member not in (disc.get(cls) or ()):
            errors.append(f'Python API {cls}.{member} not in api-discovery.json')

    if errors:
        for e in errors:
            print(f'PIN_ERROR: {e}', file=sys.stderr)
        return False
    print(f'PIN_OK: {len(checked_nodes)} nodes, {len(checked_props)} properties, {len(checked_wires)} connections verified against api-pins.json')
    return True


def verify_describe(describe_path):
    with open(describe_path, encoding='utf8') as f:
        d = json.load(f)
    transforms = d.get('Transform', {}).get('elements', 0)
    ts_elems = d.get('TransformSource', {}).get('elements', 0)
    verts = d.get('Vertices', {}).get('elements', 0)
    vattrs = d.get('Vertices', {}).get('attributes', {})
    kin_w = vattrs.get('KinematicWeight', {}).get('nonZero', 0)
    bone_map = vattrs.get('BoneMap', {}).get('nonZero', 0)
    mass_nz = vattrs.get('Mass', {}).get('nonZero', 0)
    stiff_nz = vattrs.get('Stiffness', {}).get('nonZero', 0)
    kin_elems = d.get('Kinematics', {}).get('elements', 0)
    tets = d.get('Tetrahedral', {}).get('elements', 0)
    bindings = d.get('MeshBindings', {}).get('elements', 0)

    summary = {
        'Transform.elements': transforms,
        'TransformSource.elements': ts_elems,
        'Vertices.elements': verts,
        'Tetrahedral.elements': tets,
        'Vertices.BoneMap.nonZero': bone_map,
        'Vertices.KinematicWeight.nonZero': kin_w,
        'Kinematics.elements': kin_elems,
        'Vertices.Mass.nonZero': mass_nz,
        'Vertices.Stiffness.nonZero': stiff_nz,
        'MeshBindings.elements': bindings,
    }
    print('DESCRIBE_SUMMARY:', json.dumps(summary))

    problems = []
    if transforms <= 1:
        problems.append(f'Transform.elements={transforms} (expected > 1: skeleton bones + tet transform)')
    if ts_elems < 1:
        problems.append(f'TransformSource.elements={ts_elems} (expected >= 1 for runtime bone transform lookup)')
    if tets <= 0 or verts <= 0:
        problems.append(f'empty tetrahedral mesh (Vertices={verts}, Tetrahedral={tets})')
    if bone_map <= 0:
        problems.append(f'Vertices.BoneMap.nonZero={bone_map} (expected > 0)')
    if kin_elems <= 0:
        problems.append(f'Kinematics.elements={kin_elems} (expected > 0)')
    if kin_w <= 0:
        problems.append(f'Vertices.KinematicWeight.nonZero={kin_w} (expected > 0)')
    elif kin_w >= verts:
        problems.append(f'Vertices.KinematicWeight.nonZero={kin_w} == Vertices.elements={verts} (all vertices locked; nothing dynamic)')
    if mass_nz <= 0 or stiff_nz <= 0:
        problems.append(f'material missing (Mass.nonZero={mass_nz}, Stiffness.nonZero={stiff_nz})')
    if bindings < 1:
        problems.append(f'MeshBindings.elements={bindings} (expected >= 1)')

    if problems:
        for p in problems:
            print(f'DESCRIBE_FAIL: {p}', file=sys.stderr)
        return False
    print('DESCRIBE_OK: FA_Body has skeleton transforms, TransformSource, non-zero BoneMap, and partial non-zero KinematicWeight')
    return True


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--pins-only', action='store_true', help='only verify build_flesh.py against api-pins.json')
    ap.add_argument('--describe', default=os.path.join(STAGE2, 'flesh-describe.json'), help='path to flesh-describe.json')
    args = ap.parse_args()

    ok = verify_pins(
        os.path.join(HERE, 'build_flesh.py'),
        os.path.join(STAGE2, 'api-pins.json'),
        os.path.join(STAGE2, 'api-discovery.json'),
    )
    if not ok:
        sys.exit(1)
    if not args.pins_only:
        if not verify_describe(args.describe):
            sys.exit(1)


if __name__ == '__main__':
    main()
