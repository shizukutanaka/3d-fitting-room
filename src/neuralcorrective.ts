// Pose-space neural corrective deformation ("neural soft-body" bootstrap).
//
// The production mannequin is skinned by linear blend skinning (LBS). LBS is
// fast but loses volume around strongly bent joints and cannot represent the
// small soft-tissue motion of breathing. This module adds a compact learned
// corrective field *before* GPU skinning: a neural network maps the semantic
// pose to a few dimensionless coefficients, and each coefficient scales a
// precomputed volume-restoring displacement field in bind space. The skinned
// result is therefore still rendered entirely by the normal three.js pipeline;
// no CPU re-skinning or extra render pass is introduced.
//
// The bundled weights are a bootstrap prior trained by
// tools/neural-corrective/train.mjs, not a substitute for the UE/Chaos
// measurements in the deformation harness. The network and field format are
// deliberately small and replaceable: measured data can retrain the same
// input/output layout without changing the runtime.

import * as THREE from 'three';
import { NEURAL_CORRECTIVE_MODEL } from './neuralcorrectiveweights';

/** Semantic pose input in radians, except `breath` which is normalized [-1, 1]. */
export interface NeuralPoseInput {
  leftShoulderFlex: number;
  /** Upper-arm abduction change from the source bind pose, radians. */
  leftShoulderAbduction: number;
  /** Elbow flexion, positive radians. */
  leftElbowFlexion: number;
  rightShoulderFlex: number;
  rightShoulderAbduction: number;
  rightElbowFlexion: number;
  /** Signed breathing phase, normalized [-1, 1]. */
  breath: number;
}

export const NEURAL_INPUT_RANGE = {
  shoulderFlex: 1.2,
  shoulderAbduction: 2.2,
  elbowFlexion: 2.4,
} as const;

export const NEURAL_OUTPUT_COUNT = NEURAL_CORRECTIVE_MODEL.outputNames.length;
export const NEURAL_OUTPUT_NAMES: readonly string[] = NEURAL_CORRECTIVE_MODEL.outputNames;

const INPUT_COUNT = NEURAL_CORRECTIVE_MODEL.inputNames.length;
const HIDDEN_COUNT = NEURAL_CORRECTIVE_MODEL.hiddenBias.length;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Normalize semantic joint angles into the network's training range. */
export function normalizeNeuralPose(pose: NeuralPoseInput): Float32Array {
  const s = NEURAL_INPUT_RANGE;
  const out = new Float32Array(INPUT_COUNT);
  out[0] = clamp(pose.leftShoulderFlex / s.shoulderFlex, -1, 1);
  out[1] = clamp(pose.leftShoulderAbduction / s.shoulderAbduction, -1, 1);
  out[2] = clamp(pose.leftElbowFlexion / s.elbowFlexion, -1, 1);
  out[3] = clamp(pose.rightShoulderFlex / s.shoulderFlex, -1, 1);
  out[4] = clamp(pose.rightShoulderAbduction / s.shoulderAbduction, -1, 1);
  out[5] = clamp(pose.rightElbowFlexion / s.elbowFlexion, -1, 1);
  out[6] = clamp(pose.breath, -1, 1);
  return out;
}

function rawInfer(normalized: ArrayLike<number>, out: Float32Array): void {
  const model = NEURAL_CORRECTIVE_MODEL;
  const hidden = new Float32Array(HIDDEN_COUNT);
  for (let h = 0; h < HIDDEN_COUNT; h++) {
    let z = model.hiddenBias[h];
    for (let i = 0; i < INPUT_COUNT; i++) z += model.hiddenWeights[h * INPUT_COUNT + i] * normalized[i];
    hidden[h] = Math.tanh(z);
  }
  for (let o = 0; o < NEURAL_OUTPUT_COUNT; o++) {
    let z = model.outputBias[o];
    for (let h = 0; h < HIDDEN_COUNT; h++) z += model.outputWeights[o * HIDDEN_COUNT + h] * hidden[h];
    out[o] = z;
  }
}

let zeroBaseline: Float32Array | null = null;

/** Run the corrective network. Output coefficients are dimensionless,
 *  normally within [-1, 1], and are exactly zero at the neutral input. */
export function inferNeuralCorrectives(pose: NeuralPoseInput, out = new Float32Array(NEURAL_OUTPUT_COUNT)): Float32Array {
  const normalized = normalizeNeuralPose(pose);
  rawInfer(normalized, out);
  if (!zeroBaseline) {
    zeroBaseline = new Float32Array(NEURAL_OUTPUT_COUNT);
    rawInfer(new Float32Array(INPUT_COUNT), zeroBaseline);
  }
  for (let o = 0; o < NEURAL_OUTPUT_COUNT; o++) out[o] = clamp(out[o] - zeroBaseline[o], -1.15, 1.15);
  return out;
}

interface ChannelDef {
  output: string;
  centerBone: string;
  axisStartBone: string;
  axisEndBone: string;
  distalBones: readonly string[];
  proximalBones: readonly string[];
  proximalScale: number;
  upstreamWidth: number;
  downstreamWidth: number;
  radius: number;
  radialFalloff: number;
  maxDisplacement: number;
  radialMix: number;
}

const CHANNEL_DEFS: readonly ChannelDef[] = [
  {
    output: 'leftElbow',
    centerBone: 'leftLowerArm',
    axisStartBone: 'leftUpperArm',
    axisEndBone: 'leftLowerArm',
    distalBones: ['leftLowerArm', 'leftHand'],
    proximalBones: ['leftUpperArm'],
    proximalScale: 0.7,
    upstreamWidth: 0.09,
    downstreamWidth: 0.15,
    radius: 0.06,
    radialFalloff: 0.04,
    maxDisplacement: 0.016,
    radialMix: 0.35,
  },
  {
    output: 'rightElbow',
    centerBone: 'rightLowerArm',
    axisStartBone: 'rightUpperArm',
    axisEndBone: 'rightLowerArm',
    distalBones: ['rightLowerArm', 'rightHand'],
    proximalBones: ['rightUpperArm'],
    proximalScale: 0.7,
    upstreamWidth: 0.09,
    downstreamWidth: 0.15,
    radius: 0.06,
    radialFalloff: 0.04,
    maxDisplacement: 0.016,
    radialMix: 0.35,
  },
  {
    output: 'leftShoulder',
    centerBone: 'leftUpperArm',
    axisStartBone: 'leftUpperArm',
    axisEndBone: 'leftLowerArm',
    distalBones: ['leftUpperArm', 'leftLowerArm'],
    proximalBones: ['leftShoulder', 'chest', 'upperChest'],
    proximalScale: 0.65,
    upstreamWidth: 0.12,
    downstreamWidth: 0.16,
    radius: 0.09,
    radialFalloff: 0.06,
    maxDisplacement: 0.013,
    radialMix: 0.3,
  },
  {
    output: 'rightShoulder',
    centerBone: 'rightUpperArm',
    axisStartBone: 'rightUpperArm',
    axisEndBone: 'rightLowerArm',
    distalBones: ['rightUpperArm', 'rightLowerArm'],
    proximalBones: ['rightShoulder', 'chest', 'upperChest'],
    proximalScale: 0.65,
    upstreamWidth: 0.12,
    downstreamWidth: 0.16,
    radius: 0.09,
    radialFalloff: 0.06,
    maxDisplacement: 0.013,
    radialMix: 0.3,
  },
  {
    output: 'chestBreath',
    centerBone: 'chest',
    axisStartBone: 'spine',
    axisEndBone: 'upperChest',
    distalBones: ['chest', 'upperChest'],
    proximalBones: ['spine'],
    proximalScale: 0.45,
    upstreamWidth: 0.13,
    downstreamWidth: 0.17,
    radius: 0.17,
    radialFalloff: 0.09,
    maxDisplacement: 0.0045,
    radialMix: 0.25,
  },
];

/** Garments whose cloth is close enough to the soft-tissue deformation
 *  that they should receive the same corrective field. Loose lower hems
 *  are already handled by the spring-bone solver. */
export const NEURAL_CORRECTIVE_GARMENTS: ReadonlySet<string> = new Set([
  'base',
  'tee',
  'blouse',
  'hoodie',
  'dress',
  'dressLong',
  'jacket',
  'cardigan',
  'coat',
]);

interface MeshCorrectiveState {
  mesh: THREE.SkinnedMesh;
  basePositions: Float32Array;
  channels: Float32Array[];
  position: THREE.BufferAttribute;
  dirty: boolean;
}

export interface NeuralCorrectiveRuntime {
  readonly meshCount: number;
  readonly channelCount: number;
  /** Apply a pose and rewrite affected bind-pose position attributes. */
  apply(pose: NeuralPoseInput): { maxCoefficient: number; maxDisplacement: number; updatedVertices: number };
  /** Capture the current position attributes as the undeformed base. Fit
   *  offsets and calibration-time garment adjustments call this after they
   *  finish so the corrective pass never erases them. */
  captureBasePositions(): void;
  /** Restore every mesh to its captured base positions. */
  reset(): void;
  /** Test/diagnostic access to a channel displacement. */
  channelDisplacement(meshIndex: number, outputName: string, vertexIndex: number): [number, number, number];
}

function boneWeightSets(mesh: THREE.SkinnedMesh, def: ChannelDef): { distal: Set<number>; proximal: Set<number> } {
  const indices = new Map<string, number>();
  mesh.skeleton.bones.forEach((bone, index) => indices.set(bone.name, index));
  const pick = (names: readonly string[]) =>
    new Set(names.map((name) => indices.get(name)).filter((index): index is number => index !== undefined));
  return { distal: pick(def.distalBones), proximal: pick(def.proximalBones) };
}

function buildChannel(mesh: THREE.SkinnedMesh, def: ChannelDef, bonePositions: ReadonlyMap<string, THREE.Vector3>): Float32Array {
  const center = bonePositions.get(def.centerBone);
  const axisStart = bonePositions.get(def.axisStartBone);
  const axisEnd = bonePositions.get(def.axisEndBone);
  const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
  if (!center || !axisStart || !axisEnd || !pos) return new Float32Array(0);
  const axis = axisEnd.clone().sub(axisStart);
  if (axis.lengthSq() < 1e-10) return new Float32Array(0);
  axis.normalize();

  const normal = mesh.geometry.getAttribute('normal') as THREE.BufferAttribute | undefined;
  const skinIndex = mesh.geometry.getAttribute('skinIndex') as THREE.BufferAttribute | undefined;
  const skinWeight = mesh.geometry.getAttribute('skinWeight') as THREE.BufferAttribute | undefined;
  const weightSets = boneWeightSets(mesh, def);
  const out = new Float32Array(pos.count * 3);
  if (!skinIndex || !skinWeight) return out;

  const p = new THREE.Vector3();
  const toVertex = new THREE.Vector3();
  const radial = new THREE.Vector3();
  const dir = new THREE.Vector3();
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    let distal = 0;
    let proximal = 0;
    for (let k = 0; k < 4; k++) {
      const boneIndex = skinIndex.getComponent(i, k);
      const weight = skinWeight.getComponent(i, k);
      if (weight <= 0) continue;
      if (weightSets.distal.has(boneIndex)) distal += weight;
      if (weightSets.proximal.has(boneIndex)) proximal += weight;
    }
    const influence = clamp(distal + proximal * def.proximalScale, 0, 1);
    if (influence < 0.015) continue;

    p.fromBufferAttribute(pos, i).applyMatrix4(mesh.bindMatrix);
    toVertex.copy(p).sub(center);
    const axial = toVertex.dot(axis);
    radial.copy(toVertex).addScaledVector(axis, -axial);
    const radialLen = radial.length();
    const width = axial >= 0 ? def.downstreamWidth : def.upstreamWidth;
    const axialWeight = Math.exp(-0.5 * (axial / width) ** 2);
    const radialExcess = Math.max(0, radialLen - def.radius);
    const radialWeight = radialExcess === 0 ? 1 : Math.exp(-0.5 * (radialExcess / def.radialFalloff) ** 2);
    const weight = axialWeight * radialWeight * influence;
    if (weight < 0.01) continue;

    if (normal) n.fromBufferAttribute(normal, i).transformDirection(mesh.bindMatrix);
    else n.copy(radial).normalize();
    if (radialLen > 1e-6) {
      radial.divideScalar(radialLen);
      dir.copy(n).multiplyScalar(1 - def.radialMix).addScaledVector(radial, def.radialMix);
    } else {
      dir.copy(n);
    }
    if (dir.lengthSq() < 1e-10) continue;
    dir.normalize().multiplyScalar(def.maxDisplacement * weight);
    out[i * 3] = dir.x;
    out[i * 3 + 1] = dir.y;
    out[i * 3 + 2] = dir.z;
  }
  return out;
}

/** Build the runtime for the body mesh and close-fitting garments. The
 *  meshes must already own their position attributes (the avatar does this
 *  before calling, so the shared GLB asset cache is never mutated). */
export function createNeuralCorrectiveRuntime(
  meshes: readonly THREE.SkinnedMesh[],
  bones: ReadonlyMap<string, THREE.Bone>,
): NeuralCorrectiveRuntime {
  const bonePositions = new Map<string, THREE.Vector3>();
  const tmp = new THREE.Vector3();
  for (const [name, bone] of bones) {
    bone.getWorldPosition(tmp);
    bonePositions.set(name, tmp.clone());
  }
  const outputIndex = new Map<string, number>();
  NEURAL_OUTPUT_NAMES.forEach((name, index) => outputIndex.set(name, index));

  const states: MeshCorrectiveState[] = [];
  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute | undefined;
    if (!position) continue;
    const channels = new Array<Float32Array>(NEURAL_OUTPUT_COUNT);
    for (let i = 0; i < NEURAL_OUTPUT_COUNT; i++) channels[i] = new Float32Array(position.count * 3);
    for (const def of CHANNEL_DEFS) {
      const index = outputIndex.get(def.output);
      if (index === undefined) continue;
      channels[index] = buildChannel(mesh, def, bonePositions);
    }
    states.push({
      mesh,
      position,
      basePositions: new Float32Array(position.array),
      channels,
      dirty: false,
    });
  }

  const coefficients = new Float32Array(NEURAL_OUTPUT_COUNT);

  function writePositions(state: MeshCorrectiveState): { maxDisplacement: number; active: boolean } {
    const arr = state.position.array as Float32Array;
    arr.set(state.basePositions);
    let maxDisplacement = 0;
    let active = false;
    for (let c = 0; c < NEURAL_OUTPUT_COUNT; c++) {
      const coefficient = coefficients[c];
      if (Math.abs(coefficient) < 1e-5) continue;
      const channel = state.channels[c];
      if (channel.length !== arr.length) continue;
      active = true;
      for (let i = 0; i < arr.length; i += 3) {
        const dx = coefficient * channel[i];
        const dy = coefficient * channel[i + 1];
        const dz = coefficient * channel[i + 2];
        arr[i] += dx;
        arr[i + 1] += dy;
        arr[i + 2] += dz;
        const len = Math.hypot(dx, dy, dz);
        if (len > maxDisplacement) maxDisplacement = len;
      }
    }
    if (active || state.dirty) {
      state.position.needsUpdate = true;
      state.dirty = active;
    }
    return { maxDisplacement, active };
  }

  return {
    meshCount: states.length,
    channelCount: NEURAL_OUTPUT_COUNT,
    apply(pose) {
      inferNeuralCorrectives(pose, coefficients);
      let maxCoefficient = 0;
      for (let c = 0; c < NEURAL_OUTPUT_COUNT; c++) maxCoefficient = Math.max(maxCoefficient, Math.abs(coefficients[c]));
      let maxDisplacement = 0;
      let updatedVertices = 0;
      for (const state of states) {
        if (!state.mesh.visible) continue;
        const result = writePositions(state);
        maxDisplacement = Math.max(maxDisplacement, result.maxDisplacement);
        if (result.active || state.dirty) updatedVertices += state.position.count;
      }
      return { maxCoefficient, maxDisplacement, updatedVertices };
    },
    captureBasePositions() {
      for (const state of states) {
        state.basePositions.set(state.position.array as Float32Array);
        state.dirty = true;
      }
    },
    reset() {
      for (const state of states) {
        (state.position.array as Float32Array).set(state.basePositions);
        state.position.needsUpdate = true;
        state.dirty = false;
      }
    },
    channelDisplacement(meshIndex, outputName, vertexIndex) {
      const state = states[meshIndex];
      const index = outputIndex.get(outputName);
      if (!state || index === undefined) return [0, 0, 0];
      const channel = state.channels[index];
      const base = vertexIndex * 3;
      return [channel[base] ?? 0, channel[base + 1] ?? 0, channel[base + 2] ?? 0];
    },
  };
}
