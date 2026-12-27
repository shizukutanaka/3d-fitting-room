// Neural surrogate soft-body physics (神経サロゲート軟体物理).
//
// The production mannequin is skinned by linear blend skinning (LBS). LBS is
// fast but loses volume around strongly bent joints and cannot represent the
// small soft-tissue motion of breathing. This module adds a compact learned
// corrective field *before* GPU skinning: a neural network maps the semantic
// pose to equilibrium coefficients. Each damped mode scales a sparse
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
const outputIndex = new Map(NEURAL_OUTPUT_NAMES.map((name, i) => [name, i]));

const INPUT_COUNT = NEURAL_CORRECTIVE_MODEL.inputNames.length;
const HIDDEN_COUNT = NEURAL_CORRECTIVE_MODEL.hiddenBias.length;
const COEFFICIENT_LIMIT = 1.15;

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Normalize semantic joint angles into the network's training range. */
export function normalizeNeuralPose(pose: NeuralPoseInput, out = new Float32Array(INPUT_COUNT)): Float32Array {
  const s = NEURAL_INPUT_RANGE;
  out[0] = clamp(pose.leftShoulderFlex / s.shoulderFlex, -1, 1);
  out[1] = clamp(pose.leftShoulderAbduction / s.shoulderAbduction, -1, 1);
  out[2] = clamp(pose.leftElbowFlexion / s.elbowFlexion, -1, 1);
  out[3] = clamp(pose.rightShoulderFlex / s.shoulderFlex, -1, 1);
  out[4] = clamp(pose.rightShoulderAbduction / s.shoulderAbduction, -1, 1);
  out[5] = clamp(pose.rightElbowFlexion / s.elbowFlexion, -1, 1);
  out[6] = clamp(pose.breath, -1, 1);
  return out;
}

function rawInfer(normalized: ArrayLike<number>, out: Float32Array, hidden: Float32Array): void {
  const model = NEURAL_CORRECTIVE_MODEL;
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

const zeroBaseline = new Float32Array(NEURAL_OUTPUT_COUNT);
rawInfer(new Float32Array(INPUT_COUNT), zeroBaseline, new Float32Array(HIDDEN_COUNT));

/** Run the corrective network. Output coefficients are dimensionless,
 *  normally within [-1, 1], and are exactly zero at the neutral input. */
export function inferNeuralCorrectives(
  pose: NeuralPoseInput,
  out = new Float32Array(NEURAL_OUTPUT_COUNT),
  normalized = new Float32Array(INPUT_COUNT),
  hidden = new Float32Array(HIDDEN_COUNT),
): Float32Array {
  rawInfer(normalizeNeuralPose(pose, normalized), out, hidden);
  for (let o = 0; o < NEURAL_OUTPUT_COUNT; o++) {
    out[o] = clamp(out[o] - zeroBaseline[o], -COEFFICIENT_LIMIT, COEFFICIENT_LIMIT);
  }
  return out;
}

/** Exact damped response about the network's current equilibrium. Solve
 *  once per mode, not per vertex; clothing and skin share the same motion. */
function advanceModes(position: Float32Array, velocity: Float32Array, target: Float32Array, dt?: number): void {
  // On a seek or after a suspended tab, don't replay stale motion.
  if (dt === undefined || !(dt >= 0 && dt <= 0.1)) {
    position.set(target);
    velocity.fill(0);
    return;
  }
  const decay = 24; // 1/s
  const frequency = 32; // damped angular frequency, rad/s
  const attenuation = Math.exp(-decay * dt);
  const cos = attenuation * Math.cos(frequency * dt);
  const sin = attenuation * Math.sin(frequency * dt) / frequency;
  const stiffness = decay * decay + frequency * frequency;
  for (let i = 0; i < position.length; i++) {
    const x = position[i] - target[i];
    const v = velocity[i];
    const next = target[i] + cos * x + sin * (v + decay * x);
    const bounded = clamp(next, -COEFFICIENT_LIMIT, COEFFICIENT_LIMIT);
    position[i] = bounded;
    velocity[i] = bounded === next ? cos * v - sin * (decay * v + stiffness * x) : 0;
  }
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

interface SparseChannel {
  offsets: Uint32Array;
  deltas: Float32Array;
  peak: number;
}

interface CorrectiveField {
  readonly channels: readonly (SparseChannel | undefined)[];
  readonly ranges: readonly { start: number; count: number }[];
}

/** One cache per source asset, shared only by its identical live clones. */
export interface NeuralFieldCache {
  fields?: readonly CorrectiveField[];
}

interface MeshCorrectiveState {
  mesh: THREE.SkinnedMesh;
  basePositions: Float32Array;
  channels: CorrectiveField['channels'];
  position: THREE.BufferAttribute;
  ranges: THREE.BufferAttribute['updateRanges'];
  dirty: boolean;
}

// Splitting smaller gaps costs more WebGL calls than the saved bandwidth warrants.
const MIN_UPLOAD_GAP = 6 * 1024 / Float32Array.BYTES_PER_ELEMENT;

/** Fitting may move vertices outside every channel. Keep the full range
 *  pending even if animation ticks again before the next draw. */
function queueFullUpload(position: THREE.BufferAttribute): void {
  position.clearUpdateRanges();
  position.addUpdateRange(0, position.array.length);
}

export interface NeuralCorrectiveRuntime {
  readonly meshCount: number;
  readonly channelCount: number;
  /** Omit elapsed seconds for a static sample without motion history. */
  apply(pose: NeuralPoseInput, dt?: number): { maxCoefficient: number; maxDisplacement: number; updatedVertices: number };
  /** Capture the current position attributes as the undeformed base. Fit
   *  offsets and calibration-time garment adjustments call this after they
   *  finish so the corrective pass never erases them. */
  captureBasePositions(): void;
  /** Restore every mesh to its captured base positions. */
  reset(): void;
  /** Test/diagnostic access to a channel displacement. */
  channelDisplacement(meshIndex: number, outputName: string, vertexIndex: number): [number, number, number];
}

interface ChannelBuilder extends SparseChannel {
  count: number;
  def: ChannelDef;
  output: number;
  center: THREE.Vector3;
  axis: THREE.Vector3;
}

function buildCorrectiveField(mesh: THREE.SkinnedMesh, builders: readonly ChannelBuilder[]): CorrectiveField {
  const { position, normal, skinIndex, skinWeight } = mesh.geometry.attributes;
  const channels = new Array<SparseChannel | undefined>(NEURAL_OUTPUT_COUNT).fill(undefined);
  const ranges: THREE.BufferAttribute['updateRanges'] = [];
  if (!mesh.skeleton || !skinIndex || !skinWeight || !builders.length) return { channels, ranges };

  // Each joint contributes to zero or more channels. Accumulate distal and
  // proximal weights separately so scaling happens after the four slots sum.
  const indices = new Map(mesh.skeleton.bones.map((bone, index) => [bone.name, index]));
  const roles: number[][] = [];
  const sums = new Float64Array(builders.length * 2);
  const touched = new Uint32Array(builders.length);
  builders.forEach((builder, c) => {
    builder.count = 0;
    builder.peak = 0;
    const { def } = builder;
    for (const name of def.distalBones) {
      const index = indices.get(name);
      if (index !== undefined) (roles[index] ??= []).push(2 * c);
    }
    for (const name of def.proximalBones) {
      const index = indices.get(name);
      if (index !== undefined) (roles[index] ??= []).push(2 * c + 1);
    }
  });

  const p = new THREE.Vector3();
  const n = new THREE.Vector3();
  function addContribution(i: number, c: number, affected: boolean): boolean {
    const channel = builders[c];
    const { def, center, axis } = channel;
    const influence = clamp(sums[2 * c] + sums[2 * c + 1] * def.proximalScale, 0, 1);
    sums[2 * c] = sums[2 * c + 1] = 0;
    if (influence < 0.015) return false;
    let x = p.x - center.x;
    let y = p.y - center.y;
    let z = p.z - center.z;
    const axial = x * axis.x + y * axis.y + z * axis.z;
    const width = axial >= 0 ? def.downstreamWidth : def.upstreamWidth;
    const axialWeight = Math.exp(-0.5 * (axial / width) ** 2);
    // Radial falloff can only reduce the weight.
    if (axialWeight * influence < 0.01) return false;
    x -= axis.x * axial;
    y -= axis.y * axial;
    z -= axis.z * axial;
    const radialLen = Math.sqrt(x * x + y * y + z * z);
    const radialExcess = Math.max(0, radialLen - def.radius);
    const radialWeight = radialExcess === 0 ? 1 : Math.exp(-0.5 * (radialExcess / def.radialFalloff) ** 2);
    const weight = axialWeight * radialWeight * influence;
    if (weight < 0.01) return false;

    if (!normal) n.set(x, y, z).normalize();
    else if (!affected) n.fromBufferAttribute(normal, i).transformDirection(mesh.bindMatrix);
    if (radialLen > 1e-6) {
      const inv = 1 / radialLen;
      const mix = def.radialMix;
      x = n.x * (1 - mix) + x * inv * mix;
      y = n.y * (1 - mix) + y * inv * mix;
      z = n.z * (1 - mix) + z * inv * mix;
    } else {
      x = n.x;
      y = n.y;
      z = n.z;
    }
    const lengthSq = x * x + y * y + z * z;
    if (lengthSq < 1e-10) return false;
    const length = def.maxDisplacement * weight;
    const scale = 1 / Math.sqrt(lengthSq);
    channel.peak = Math.max(channel.peak, length);
    const slot = channel.count++;
    channel.offsets[slot] = i * 3;
    channel.deltas[slot * 3] = x * scale * length;
    channel.deltas[slot * 3 + 1] = y * scale * length;
    channel.deltas[slot * 3 + 2] = z * scale * length;
    return true;
  }

  function addVertex(i: number): void {
    let count = 0;
    for (let k = 0; k < 4; k++) {
      const targets = roles[skinIndex.getComponent(i, k)];
      if (!targets) continue;
      const weight = skinWeight.getComponent(i, k);
      if (weight <= 0) continue;
      for (let j = 0; j < targets.length; j++) {
        const role = targets[j];
        const c = role >> 1;
        // Only positive weights accumulate. Visit each channel once,
        // even when several bones contribute to both roles.
        if (sums[2 * c] === 0 && sums[2 * c + 1] === 0) touched[count++] = c;
        sums[role] += weight;
      }
    }
    if (!count) return;
    p.fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix);
    let affected = false;
    for (let j = 0; j < count; j++) {
      if (addContribution(i, touched[j], affected)) affected = true;
    }

    // Include all channels, even those at rest: old displacement must be cleared.
    if (!affected) return;
    const start = i * 3;
    const last = ranges.at(-1);
    if (last && start - last.start - last.count < MIN_UPLOAD_GAP) {
      last.count = start + 3 - last.start;
    } else {
      ranges.push({ start, count: 3 });
    }
  }
  for (let i = 0; i < position.count; i++) addVertex(i);
  for (const { output, offsets, deltas, peak, count } of builders) {
    if (count) channels[output] = { offsets: offsets.slice(0, count), deltas: deltas.slice(0, count * 3), peak };
  }
  return { channels, ranges };
}

/** Compile once in bind pose, after hem reweighting but before character
 *  calibration. Only numeric data survives, never the rig or its bones. */
function buildNeuralCorrectiveFields(
  meshes: readonly THREE.SkinnedMesh[],
  bones: ReadonlyMap<string, THREE.Bone>,
): readonly CorrectiveField[] {
  const positions = new Map<string, THREE.Vector3>();
  function joint(name: string) {
    const bone = bones.get(name);
    if (!bone) return;
    const cached = positions.get(name);
    if (cached) return cached;
    const position = bone.getWorldPosition(new THREE.Vector3());
    positions.set(name, position);
    return position;
  }
  // A channel gets at most one entry per vertex. Reuse the largest
  // mesh's capacity, copying only the populated prefix into each field.
  const capacity = meshes.reduce((max, mesh) => Math.max(max, mesh.geometry.attributes.position.count), 0);
  const builders: ChannelBuilder[] = [];
  for (const def of CHANNEL_DEFS) {
    const output = outputIndex.get(def.output);
    const center = joint(def.centerBone);
    const start = joint(def.axisStartBone);
    const end = joint(def.axisEndBone);
    if (output === undefined || !center || !start || !end) continue;
    const axis = end.clone().sub(start);
    if (axis.lengthSq() < 1e-10) continue;
    builders.push({
      def, output, center, axis: axis.normalize(),
      offsets: new Uint32Array(capacity),
      deltas: new Float32Array(capacity * 3),
      count: 0, peak: 0,
    });
  }
  return meshes.map((mesh) => buildCorrectiveField(mesh, builders));
}

/** Bind in the same traversal order as the original asset. Each clone
 *  owns its positions, motion history and pending Three.js uploads. */
export function createNeuralCorrectiveRuntime(
  meshes: readonly THREE.SkinnedMesh[],
  bones: ReadonlyMap<string, THREE.Bone>,
  cache: NeuralFieldCache = {},
): NeuralCorrectiveRuntime {
  const targets = meshes.filter((mesh) => mesh.geometry.hasAttribute('position'));
  const fields = cache.fields ??= buildNeuralCorrectiveFields(targets, bones);
  const states: MeshCorrectiveState[] = targets.map((mesh, i) => {
    const position = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const { channels, ranges } = fields[i];
    return {
      mesh,
      position,
      basePositions: new Float32Array(position.array),
      channels,
      // WebGLAttributes merges adjacent ranges in place.
      ranges: ranges.map((range) => ({ ...range })),
      dirty: false,
    };
  });

  const normalized = new Float32Array(INPUT_COUNT);
  const hidden = new Float32Array(HIDDEN_COUNT);
  const target = new Float32Array(NEURAL_OUTPUT_COUNT);
  const coefficients = new Float32Array(NEURAL_OUTPUT_COUNT);
  const velocity = new Float32Array(NEURAL_OUTPUT_COUNT);
  let initialized = false;

  function writePositions(state: MeshCorrectiveState): number {
    const arr = state.position.array as Float32Array;
    if (state.dirty) arr.set(state.basePositions);
    let maxDisplacement = 0;
    for (let c = 0; c < NEURAL_OUTPUT_COUNT; c++) {
      const coefficient = coefficients[c];
      if (Math.abs(coefficient) < 1e-5) continue;
      const channel = state.channels[c];
      if (!channel) continue;
      const { offsets, deltas, peak } = channel;
      maxDisplacement = Math.max(maxDisplacement, Math.abs(coefficient) * peak);
      for (let j = 0; j < offsets.length; j++) {
        const i = offsets[j];
        arr[i] += coefficient * deltas[3 * j];
        arr[i + 1] += coefficient * deltas[3 * j + 1];
        arr[i + 2] += coefficient * deltas[3 * j + 2];
      }
    }
    state.dirty = maxDisplacement > 0;
    return maxDisplacement;
  }

  return {
    meshCount: states.length,
    channelCount: NEURAL_OUTPUT_COUNT,
    apply(pose, dt) {
      inferNeuralCorrectives(pose, target, normalized, hidden);
      advanceModes(coefficients, velocity, target, initialized ? dt : undefined);
      initialized = true;
      let maxCoefficient = 0;
      for (let c = 0; c < NEURAL_OUTPUT_COUNT; c++) maxCoefficient = Math.max(maxCoefficient, Math.abs(coefficients[c]));
      let maxDisplacement = 0;
      let updatedVertices = 0;
      for (const state of states) {
        if (!state.mesh.visible) continue;
        const wasDirty = state.dirty;
        maxDisplacement = Math.max(maxDisplacement, writePositions(state));
        if (wasDirty || state.dirty) {
          // Three.js clears these after upload. Pending ranges already
          // cover every channel, including when a draw was skipped.
          if (!state.position.updateRanges.length) state.position.updateRanges.push(...state.ranges);
          state.position.needsUpdate = true;
          updatedVertices += state.position.count;
        }
      }
      return { maxCoefficient, maxDisplacement, updatedVertices };
    },
    captureBasePositions() {
      initialized = false;
      for (const state of states) {
        state.basePositions.set(state.position.array as Float32Array);
        queueFullUpload(state.position);
        state.dirty = true;
      }
    },
    reset() {
      initialized = false;
      for (const state of states) {
        (state.position.array as Float32Array).set(state.basePositions);
        queueFullUpload(state.position);
        state.position.needsUpdate = true;
        state.dirty = false;
      }
    },
    channelDisplacement(meshIndex, outputName, vertexIndex) {
      const state = states[meshIndex];
      const index = outputIndex.get(outputName);
      if (!state || index === undefined) return [0, 0, 0];
      const channel = state.channels[index];
      if (!channel) return [0, 0, 0];
      const base = channel.offsets.indexOf(vertexIndex * 3) * 3;
      if (base < 0) return [0, 0, 0];
      return [channel.deltas[base], channel.deltas[base + 1], channel.deltas[base + 2]];
    },
  };
}
