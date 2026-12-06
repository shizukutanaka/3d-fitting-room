// Body rig for the deformation harness: loads a skinned body GLB in
// Node, poses its skeleton from semantic joint angles, and runs the
// fitting room's production deformation (linear blend skinning, the
// same skinIndex/skinWeight/boneInverses three.js uses on the GPU) on
// the CPU. Output positions are world space, metres.

import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/** Dominant-bone -> body part. Bones not listed map to their own name. */
export const PART_OF_BONE = {
  hips: 'pelvis',
  spine: 'abdomen',
  chest: 'chest',
  upperChest: 'chest',
  neck: 'headNeck',
  head: 'headNeck',
  leftShoulder: 'upperArm.L',
  leftUpperArm: 'upperArm.L',
  leftLowerArm: 'forearm.L',
  leftHand: 'hand.L',
  rightShoulder: 'upperArm.R',
  rightUpperArm: 'upperArm.R',
  rightLowerArm: 'forearm.R',
  rightHand: 'hand.R',
  leftUpperLeg: 'thigh.L',
  leftLowerLeg: 'shin.L',
  leftFoot: 'foot.L',
  leftToes: 'foot.L',
  rightUpperLeg: 'thigh.R',
  rightLowerLeg: 'shin.R',
  rightFoot: 'foot.R',
  rightToes: 'foot.R',
};

/** Bone whose origin anchors a part's volume (moves rigidly with it). */
export const PART_ANCHOR = {
  pelvis: 'hips',
  abdomen: 'spine',
  chest: 'chest',
  headNeck: 'neck',
  'upperArm.L': 'leftUpperArm',
  'forearm.L': 'leftLowerArm',
  'hand.L': 'leftHand',
  'upperArm.R': 'rightUpperArm',
  'forearm.R': 'rightLowerArm',
  'hand.R': 'rightHand',
  'thigh.L': 'leftUpperLeg',
  'shin.L': 'leftLowerLeg',
  'foot.L': 'leftFoot',
  'thigh.R': 'rightUpperLeg',
  'shin.R': 'rightLowerLeg',
  'foot.R': 'rightFoot',
};

/** Parts that meet at a joint. Intersections inside a part or across one of these
 * joints are deformation failures (collapse / candy-wrapper / fold-through);
 * between any other parts they are body-body contact, which stage 1 treats as
 * collision (known limit, not a measurement point). */
export const PART_JOINTS = [
  ['pelvis', 'abdomen'], ['abdomen', 'chest'], ['chest', 'headNeck'],
  ['chest', 'upperArm.L'], ['upperArm.L', 'forearm.L'], ['forearm.L', 'hand.L'],
  ['chest', 'upperArm.R'], ['upperArm.R', 'forearm.R'], ['forearm.R', 'hand.R'],
  ['pelvis', 'thigh.L'], ['thigh.L', 'shin.L'], ['shin.L', 'foot.L'],
  ['pelvis', 'thigh.R'], ['thigh.R', 'shin.R'], ['shin.R', 'foot.R'],
];

function pickBodyMesh(scene, meshName) {
  const skinned = [];
  scene.traverse((o) => {
    if (o.isSkinnedMesh) skinned.push(o);
  });
  if (skinned.length === 0) throw new Error('no skinned mesh in GLB');
  if (meshName) {
    const m = skinned.find((s) => s.name === meshName);
    if (!m) throw new Error(`skinned mesh "${meshName}" not found (have: ${skinned.map((s) => s.name).join(', ')})`);
    return m;
  }
  const byMaterial = skinned.find((s) => s.material?.name === 'mannequin');
  if (byMaterial) return byMaterial;
  return skinned.reduce((a, b) => (b.geometry.attributes.position.count > a.geometry.attributes.position.count ? b : a));
}

/**
 * @param {string} path GLB file
 * @param {{ mesh?: string }} [opts]
 */
export async function loadBody(path, opts = {}) {
  const buf = readFileSync(path);
  const gltf = await new GLTFLoader().parseAsync(new Uint8Array(buf).buffer, '');
  const scene = gltf.scene;
  scene.updateMatrixWorld(true);
  const mesh = pickBodyMesh(scene, opts.mesh);
  const geo = mesh.geometry;
  const pos = geo.attributes.position;
  const n = pos.count;
  const rest = new Float32Array(n * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
    rest[i * 3] = v.x;
    rest[i * 3 + 1] = v.y;
    rest[i * 3 + 2] = v.z;
  }
  const si = geo.attributes.skinIndex;
  const sw = geo.attributes.skinWeight;
  const skinIndex = new Uint16Array(n * 4);
  const skinWeight = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let k = 0; k < 4; k++) {
      skinIndex[i * 4 + k] = si.getComponent(i, k);
      skinWeight[i * 4 + k] = sw.getComponent(i, k);
    }
  }
  const index = geo.index ? Uint32Array.from(geo.index.array) : Uint32Array.from({ length: n }, (_, i) => i);
  const bones = mesh.skeleton.bones;
  const boneInverses = mesh.skeleton.boneInverses;
  const boneNames = bones.map((b) => b.name);
  const vertexPart = new Array(n);
  for (let i = 0; i < n; i++) {
    let best = 0;
    for (let k = 1; k < 4; k++) if (skinWeight[i * 4 + k] > skinWeight[i * 4 + best]) best = k;
    const name = boneNames[skinIndex[i * 4 + best]];
    vertexPart[i] = PART_OF_BONE[name] ?? name;
  }
  return { path, scene, mesh, meshName: mesh.name, vertexCount: n, rest, skinIndex, skinWeight, index, bones, boneInverses, boneNames, vertexPart };
}

const AX = new THREE.Vector3(1, 0, 0);
const AY = new THREE.Vector3(0, 1, 0);
const AZ = new THREE.Vector3(0, 0, 1);

/**
 * Poses the skeleton from semantic joint angles (radians, see poses.mjs).
 * Rotations are about world axes expressed in each bone's rest frame,
 * the same convention as setJoint in src/avatar.ts.
 */
export function createPoser(body) {
  const byName = new Map(body.bones.map((b) => [b.name, b]));
  const get = (n) => byName.get(n) ?? null;
  const joints = new Map();
  for (const b of body.bones) {
    const inv = b.getWorldQuaternion(new THREE.Quaternion()).invert();
    joints.set(b.name, {
      bone: b,
      rest: b.quaternion.clone(),
      restPos: b.position.clone(),
      ax: AX.clone().applyQuaternion(inv),
      ay: AY.clone().applyQuaternion(inv),
      az: AZ.clone().applyQuaternion(inv),
    });
  }
  const wp = (n) => get(n).getWorldPosition(new THREE.Vector3());
  const restAbd = {};
  for (const side of ['left', 'right']) {
    const d = wp(`${side}LowerArm`).sub(wp(`${side}UpperArm`));
    restAbd[side] = Math.atan2(Math.abs(d.x), -d.y);
  }
  const thigh = wp('leftLowerLeg').distanceTo(wp('leftUpperLeg'));
  const shin = wp('leftFoot').distanceTo(wp('leftLowerLeg'));
  const leftSign = Math.sign(wp('leftUpperArm').x) || 1;
  const hips = get('hips');
  const hipsParentInv = new THREE.Matrix4().copy(hips.parent.matrixWorld).invert();

  const qa = new THREE.Quaternion();
  const set = (name, x, y, z) => {
    const j = joints.get(name);
    if (!j) return;
    j.bone.quaternion.copy(j.rest);
    if (z) j.bone.quaternion.multiply(qa.setFromAxisAngle(j.az, z));
    if (x) j.bone.quaternion.multiply(qa.setFromAxisAngle(j.ax, x));
    if (y) j.bone.quaternion.multiply(qa.setFromAxisAngle(j.ay, y));
  };
  const boneMatrices = new Float32Array(body.bones.length * 16);
  const m = new THREE.Matrix4();
  const off = new THREE.Vector3();

  /** @param {import('./poses.mjs').Pose} p */
  function apply(p) {
    const j = joints.get('hips');
    const worldRest = j.restPos.clone().applyMatrix4(hips.parent.matrixWorld);
    off.set(0, -(p.hipsDrop ?? 0), p.hipsShift ?? 0);
    hips.position.copy(worldRest.add(off).applyMatrix4(hipsParentInv));
    set('hips', p.pelvisPitch ?? 0, p.pelvisYaw ?? 0, 0);
    const bend = (p.spineBend ?? 0) / 3;
    const twist = (p.spineTwist ?? 0) / 3;
    const breath = p.breath ?? 0;
    set('spine', bend, twist, 0);
    set('chest', bend + breath, twist, 0);
    set('upperChest', bend - breath, twist, 0);
    set('neck', p.headPitch ?? 0, 0, 0);
    set('head', 0, 0, 0);
    for (const [i, side] of [[0, 'left'], [1, 'right']]) {
      const s = side === 'left' ? leftSign : -leftSign;
      const abd = p.armAbd?.[i] ?? restAbd[side];
      set(`${side}Shoulder`, 0, 0, 0);
      set(`${side}UpperArm`, -(p.armFlex?.[i] ?? 0), 0, s * (abd - restAbd[side]));
      set(`${side}LowerArm`, -(p.elbow?.[i] ?? 0), 0, 0);
      set(`${side}Hand`, 0, 0, 0);
      const hf = p.hipFlex?.[i] ?? 0;
      const kn = p.knee?.[i] ?? 0;
      set(`${side}UpperLeg`, -hf - (p.pelvisPitch ?? 0), -(p.pelvisYaw ?? 0), 0);
      set(`${side}LowerLeg`, kn, 0, 0);
      set(`${side}Foot`, p.footFlat?.[i] ? hf - kn : 0, 0, 0);
      set(`${side}Toes`, 0, 0, 0);
    }
    hips.parent.updateMatrixWorld(true);
    for (let b = 0; b < body.bones.length; b++) {
      m.multiplyMatrices(body.bones[b].matrixWorld, body.boneInverses[b]);
      boneMatrices.set(m.elements, b * 16);
    }
    return boneMatrices;
  }

  function boneWorldPosition(name, out = new THREE.Vector3()) {
    const b = get(name);
    return b ? b.getWorldPosition(out) : null;
  }

  return { apply, boneWorldPosition, restAbd, thigh, shin, leftSign };
}

/** Linear blend skinning, world space. `out` is n*3 floats. */
export function skinLBS(body, boneMatrices, out) {
  const { rest, skinIndex, skinWeight, vertexCount } = body;
  for (let i = 0; i < vertexCount; i++) {
    const x = rest[i * 3];
    const y = rest[i * 3 + 1];
    const z = rest[i * 3 + 2];
    let ox = 0;
    let oy = 0;
    let oz = 0;
    for (let k = 0; k < 4; k++) {
      const w = skinWeight[i * 4 + k];
      if (w === 0) continue;
      const e = skinIndex[i * 4 + k] * 16;
      const M = boneMatrices;
      ox += w * (M[e] * x + M[e + 4] * y + M[e + 8] * z + M[e + 12]);
      oy += w * (M[e + 1] * x + M[e + 5] * y + M[e + 9] * z + M[e + 13]);
      oz += w * (M[e + 2] * x + M[e + 6] * y + M[e + 10] * z + M[e + 14]);
    }
    out[i * 3] = ox;
    out[i * 3 + 1] = oy;
    out[i * 3 + 2] = oz;
  }
  return out;
}
