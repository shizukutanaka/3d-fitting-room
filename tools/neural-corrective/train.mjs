// Trains the tiny pose -> corrective-coefficient network used by
// src/neuralcorrective.ts. No dependencies: this is a tiny fully connected
// neural network (tanh hidden layer, linear output layer) trained with Adam.
//
// The target is the biomechanical bootstrap prior documented in
// docs/NEURAL-CORRECTIVE.md: soft-tissue correction grows nonlinearly
// with joint flexion, shoulder correction is driven by the magnitude of
// the shoulder angle, elbow correction is slightly modulated by arm
// elevation, and breathing is signed. When measured Chaos/ML data is
// available, replace the target function — the network format and runtime
// stay unchanged.

import { writeFileSync } from 'node:fs';

const INPUTS = [
  'leftShoulderFlex',
  'leftShoulderAbduction',
  'leftElbowFlexion',
  'rightShoulderFlex',
  'rightShoulderAbduction',
  'rightElbowFlexion',
  'breath',
];
const OUTPUTS = ['leftElbow', 'rightElbow', 'leftShoulder', 'rightShoulder', 'chestBreath'];
const INPUT_DIM = INPUTS.length;
const HIDDEN = 24;
const OUTPUT_DIM = OUTPUTS.length;
const SAMPLES = 4096;
const RIDGE = 1e-4;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rand = mulberry32(20261207);
const uniform = (lo, hi) => lo + (hi - lo) * rand();

function target(x) {
  const [lsf, lsa, le, rsf, rsa, re, breath] = x;
  const shoulder = (f, a) => Math.tanh(1.35 * Math.hypot(f, a));
  const elbow = (e, a) => Math.tanh(1.45 * e) * (0.92 + 0.08 * Math.tanh(1.5 * a));
  return [
    elbow(le, lsa),
    elbow(re, rsa),
    shoulder(lsf, lsa),
    shoulder(rsf, rsa),
    0.75 * Math.tanh(1.8 * breath) + 0.25 * breath,
  ];
}

const hiddenWeights = new Float64Array(HIDDEN * INPUT_DIM);
const hiddenBias = new Float64Array(HIDDEN);
for (let h = 0; h < HIDDEN; h++) {
  for (let i = 0; i < INPUT_DIM; i++) hiddenWeights[h * INPUT_DIM + i] = uniform(-0.8, 0.8);
  hiddenBias[h] = uniform(-0.15, 0.15);
}

const xs = [];
const ys = [];
for (let s = 0; s < SAMPLES; s++) {
  const x = [
    uniform(-1, 1),
    uniform(-1, 1),
    uniform(-0.18, 1),
    uniform(-1, 1),
    uniform(-1, 1),
    uniform(-0.18, 1),
    uniform(-1, 1),
  ];
  xs.push(x);
  ys.push(target(x));
}

function hidden(x, out = new Float64Array(HIDDEN)) {
  for (let h = 0; h < HIDDEN; h++) {
    let z = hiddenBias[h];
    for (let i = 0; i < INPUT_DIM; i++) z += hiddenWeights[h * INPUT_DIM + i] * x[i];
    out[h] = Math.tanh(z);
  }
  return out;
}

// Full-batch-style mini-batch backpropagation for the output layer and the
// hidden layer together (Adam updates). The network is tiny, so plain
// dependency-free JavaScript is fast enough and keeps the training reproducible.
const outputWeights = new Float64Array(OUTPUT_DIM * HIDDEN);
const outputBias = new Float64Array(OUTPUT_DIM);
for (let o = 0; o < OUTPUT_DIM; o++) {
  for (let h = 0; h < HIDDEN; h++) outputWeights[o * HIDDEN + h] = uniform(-0.08, 0.08);
}

const params = [hiddenWeights, hiddenBias, outputWeights, outputBias];
const moments = params.map((a) => new Float64Array(a.length));
const velocities = params.map((a) => new Float64Array(a.length));
const grads = params.map((a) => new Float64Array(a.length));
const act = new Float64Array(HIDDEN);
const z1 = new Float64Array(HIDDEN);
const deltaHidden = new Float64Array(HIDDEN);
const deltaOut = new Float64Array(OUTPUT_DIM);
const BATCH = 256;
const STEPS = 7000;
const LR = 0.012;

function adamUpdate(step) {
  const b1 = 0.9;
  const b2 = 0.999;
  const eps = 1e-8;
  for (let p = 0; p < params.length; p++) {
    const w = params[p];
    const m = moments[p];
    const v = velocities[p];
    const g = grads[p];
    for (let i = 0; i < w.length; i++) {
      m[i] = b1 * m[i] + (1 - b1) * g[i];
      v[i] = b2 * v[i] + (1 - b2) * g[i] * g[i];
      const mh = m[i] / (1 - Math.pow(b1, step));
      const vh = v[i] / (1 - Math.pow(b2, step));
      w[i] -= (LR * mh) / (Math.sqrt(vh) + eps);
      g[i] = 0;
    }
  }
}

for (let step = 1; step <= STEPS; step++) {
  let loss = 0;
  for (let bi = 0; bi < BATCH; bi++) {
    const si = Math.floor(rand() * SAMPLES);
    const x = xs[si];
    const y = ys[si];
    for (let h = 0; h < HIDDEN; h++) {
      let z = hiddenBias[h];
      for (let i = 0; i < INPUT_DIM; i++) z += hiddenWeights[h * INPUT_DIM + i] * x[i];
      z1[h] = z;
      act[h] = Math.tanh(z);
    }
    for (let o = 0; o < OUTPUT_DIM; o++) {
      let z = outputBias[o];
      for (let h = 0; h < HIDDEN; h++) z += outputWeights[o * HIDDEN + h] * act[h];
      deltaOut[o] = z - y[o];
      loss += deltaOut[o] * deltaOut[o];
    }
    for (let o = 0; o < OUTPUT_DIM; o++) {
      grads[3][o] += deltaOut[o] / BATCH;
      for (let h = 0; h < HIDDEN; h++) grads[2][o * HIDDEN + h] += (deltaOut[o] * act[h]) / BATCH;
    }
    for (let h = 0; h < HIDDEN; h++) {
      let dz = 0;
      for (let o = 0; o < OUTPUT_DIM; o++) dz += outputWeights[o * HIDDEN + h] * deltaOut[o];
      deltaHidden[h] = dz * (1 - act[h] * act[h]) / BATCH;
    }
    for (let h = 0; h < HIDDEN; h++) {
      grads[1][h] += deltaHidden[h];
      for (let i = 0; i < INPUT_DIM; i++) grads[0][h * INPUT_DIM + i] += deltaHidden[h] * x[i];
    }
  }
  adamUpdate(step);
  if (step % 1000 === 0) console.log(`step ${step}: batch mse ${(loss / (BATCH * OUTPUT_DIM)).toExponential(3)}`);
}

const tmp = new Float64Array(HIDDEN);

function predict(x) {
  const act = hidden(x, tmp);
  const out = new Float64Array(OUTPUT_DIM);
  for (let o = 0; o < OUTPUT_DIM; o++) {
    let v = outputBias[o];
    for (let h = 0; h < HIDDEN; h++) v += outputWeights[o * HIDDEN + h] * act[h];
    out[o] = v;
  }
  return out;
}
let maxErr = 0;
let rmse = 0;
for (let s = 0; s < SAMPLES; s++) {
  const p = predict(xs[s]);
  for (let o = 0; o < OUTPUT_DIM; o++) {
    const e = Math.abs(p[o] - ys[s][o]);
    maxErr = Math.max(maxErr, e);
    rmse += e * e;
  }
}
rmse = Math.sqrt(rmse / (SAMPLES * OUTPUT_DIM));
console.log(`validation rmse=${rmse.toExponential(3)} maxErr=${maxErr.toExponential(3)}`);
if (rmse > 0.03) throw new Error('bootstrap corrective network did not fit its target prior closely enough');

const fmt = (arr, perLine) => {
  const chunks = [];
  for (let i = 0; i < arr.length; i += perLine) {
    chunks.push(`    ${[...arr.slice(i, i + perLine)].map((v) => Number(v.toFixed(8))).join(', ')},`);
  }
  return chunks.join('\n');
};
const ts = `// Generated by tools/neural-corrective/train.mjs. Do not edit by hand.
// Tiny fully connected neural network trained with the script above (tanh hidden layer, linear output layer).
export const NEURAL_CORRECTIVE_MODEL = {
  inputNames: ${JSON.stringify(INPUTS)},
  outputNames: ${JSON.stringify(OUTPUTS)},
  hiddenWeights: [
${fmt(hiddenWeights, INPUT_DIM)}
  ],
  hiddenBias: [
${fmt(hiddenBias, HIDDEN)}
  ],
  outputWeights: [
${fmt(outputWeights, HIDDEN)}
  ],
  outputBias: [
${fmt(outputBias, OUTPUT_DIM)}
  ],
} as const;
`;
writeFileSync(new URL('../../src/neuralcorrectiveweights.ts', import.meta.url), ts);
