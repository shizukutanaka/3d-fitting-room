// Extra training motion for learned deformers (stage 2, decision (b)):
// random keyframes, eased like the representative sequence so a dynamic
// reference solver sees continuous motion, and rejected wherever a sampled
// frame comes close to any validation-segment frame.

import { BASE, sampleKeys } from './poses.mjs';

/** Parameter ranges (radians / metres). Standing poses only; no hips drop. */
export const RANGES = {
  armAbd: [0, 1.6], armFlex: [-0.5, 1.3], elbow: [0, 1.8],
  spineBend: [-0.1, 0.6], spineTwist: [-0.6, 0.6], pelvisPitch: [0, 0.45], headPitch: [-0.3, 0.3],
  hipFlex: [0, 0.9], knee: [0, 1.3],
};
const PAIRED = new Set(['armAbd', 'armFlex', 'elbow', 'hipFlex', 'knee']);
const KEYS = Object.keys(RANGES);

/** Pose as a flat numeric vector over RANGES (missing -> BASE or 0). */
export function poseVector(p) {
  const v = [];
  for (const k of KEYS) {
    const x = p[k] ?? BASE[k] ?? (PAIRED.has(k) ? [0, 0] : 0);
    if (PAIRED.has(k)) v.push(x[0], x[1]);
    else v.push(x);
  }
  v.push(p.hipsDrop ?? 0);
  return v;
}

function rng(seed) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 2 ** 32);
}

/**
 * @param {{ frames: number, fps: number, seed: number, exclude: object[], minDistance: number, keySpacingSec?: number }} o
 * minDistance: L-infinity distance in poseVector space below which a frame counts as overlapping validation.
 * shared: training-side frames. Validation frames within minDistance of one of them (e.g. the base
 * posture every segment starts from) are already in training and are not excluded.
 */
export function randomTrainingFrames({ frames, fps, seed, exclude, shared = [], minDistance, keySpacingSec = 0.6 }) {
  const rand = rng(seed);
  const linf = (a, b) => Math.max(...a.map((x, i) => Math.abs(x - b[i])));
  const sh = shared.map(poseVector);
  const ex = exclude.map(poseVector).filter((e) => !sh.some((t) => linf(e, t) < minDistance));
  const near = (p) => {
    const v = poseVector(p);
    return ex.some((e) => e.every((x, i) => Math.abs(x - v[i]) < minDistance));
  };
  const randomPose = () => {
    const p = {};
    for (const [k, [lo, hi]] of Object.entries(RANGES)) {
      const r = () => lo + (hi - lo) * rand();
      p[k] = PAIRED.has(k) ? [r(), r()] : r();
    }
    return p;
  };
  const out = [];
  let rejected = 0;
  let prev = { ...BASE };
  while (out.length < frames) {
    const next = randomPose();
    const span = sampleKeys([[0, prev], [keySpacingSec, next]], fps);
    if (span.some(near)) {
      rejected++;
      if (rejected > 100000) throw new Error('cannot find training poses away from validation; lower minDistance');
      continue;
    }
    out.push(...span);
    prev = next;
  }
  return { frames: out.slice(0, frames), rejectedKeys: rejected, excludedValidationFrames: ex.length };
}
