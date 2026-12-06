// Representative pose sequence: seven fitting-room actions, each
// starting from the base posture, moving, and returning to it.
// SOURCE: hand-authored keyframes written for this harness from the
// seven actions in the stage-1 spec. They are NOT motion capture of a
// real try-on; every report states this.

import { createHash } from 'node:crypto';

/**
 * @typedef {{
 *   hipsDrop?: number, hipsShift?: number, pelvisPitch?: number, pelvisYaw?: number,
 *   spineBend?: number, spineTwist?: number, breath?: number, headPitch?: number,
 *   armAbd?: [number, number], armFlex?: [number, number], elbow?: [number, number],
 *   hipFlex?: [number, number], knee?: [number, number], footFlat?: [boolean, boolean],
 * }} Pose
 */

export const POSE_SOURCE = 'hand-authored keyframes (tools/deform-harness/poses.mjs), not motion capture';

/** Base posture: arms hanging slightly away from the body (as 'stand' in src/avatar.ts). */
export const BASE = { armAbd: [0.1, 0.1], elbow: [0.08, 0.08] };

const lerp = (a, b, t) => a + (b - a) * t;
const ease = (t) => t * t * (3 - 2 * t);

function mix(a, b, t) {
  const out = {};
  for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const va = a[k] ?? BASE[k] ?? (Array.isArray(b[k]) ? b[k].map((x) => (typeof x === 'boolean' ? x : 0)) : 0);
    const vb = b[k] ?? BASE[k] ?? (Array.isArray(a[k]) ? a[k].map((x) => (typeof x === 'boolean' ? x : 0)) : 0);
    if (Array.isArray(va)) out[k] = va.map((x, i) => (typeof x === 'boolean' ? x || vb[i] : lerp(x, vb[i], t)));
    else out[k] = lerp(va, vb, t);
  }
  return out;
}

/** keys: [timeSec, pose][], first and last pose = BASE. */
export function sampleKeys(keys, fps) {
  const dur = keys[keys.length - 1][0];
  const n = Math.round(dur * fps);
  const frames = [];
  for (let f = 0; f < n; f++) {
    const t = f / fps;
    let k = 0;
    while (k < keys.length - 2 && keys[k + 1][0] <= t) k++;
    const [t0, p0] = keys[k];
    const [t1, p1] = keys[k + 1];
    frames.push(mix({ ...BASE, ...p0 }, { ...BASE, ...p1 }, ease(Math.min(1, (t - t0) / (t1 - t0)))));
  }
  return frames;
}

/** Hips drop/shift that keep both feet planted for a symmetric squat. */
function squatPose(poser, hf, kn, extra) {
  const L1 = poser.thigh;
  const L2 = poser.shin;
  const tilt = kn - hf;
  const drop = L1 + L2 - (L1 * Math.cos(hf) + L2 * Math.cos(tilt));
  const ankleZ = L1 * Math.sin(hf) - L2 * Math.sin(tilt);
  return { hipsDrop: drop, hipsShift: -ankleZ, hipFlex: [hf, hf], knee: [kn, kn], footFlat: [true, true], ...extra };
}

/**
 * @param {ReturnType<import('./rig.mjs').createPoser>} poser
 * @param {number} fps
 * @returns {{ id: number, name: string, frames: Pose[] }[]}
 */
export function buildSegments(poser, fps) {
  const B = {};
  const breathFrames = (dur) => {
    const n = Math.round(dur * fps);
    return Array.from({ length: n }, (_, f) => ({ ...BASE, breath: 0.012 * Math.sin((2 * Math.PI * f) / (fps * 3.5)) }));
  };
  const armsUp = { armAbd: [1.5, 1.5], elbow: [0.05, 0.05] };
  const leftUp = { armAbd: [1.35, 0.1], elbow: [1.6, 0.08] };
  const rightUp = { armAbd: [0.1, 1.35], elbow: [0.08, 1.6] };
  const step = (i) => {
    const hf = [0, 0];
    const kn = [0, 0];
    hf[i] = 0.65;
    kn[i] = 1.1;
    const af = i === 0 ? [-0.3, 0.3] : [0.3, -0.3];
    return { hipFlex: hf, knee: kn, armFlex: af };
  };
  const walk = [[0, B]];
  for (let s = 0; s < 6; s++) {
    walk.push([0.4 + s * 0.7, step(s % 2)]);
    walk.push([0.75 + s * 0.7, B]);
  }
  walk.push([walk[walk.length - 1][0] + 0.5, B]);
  const bottom = squatPose(poser, 1.55, 2.25, { spineBend: 0.35, armFlex: [1.2, 1.2], elbow: [0.2, 0.2] });
  const half = squatPose(poser, 0.8, 1.2, { spineBend: 0.18, armFlex: [0.6, 0.6] });
  const flat = squatPose(poser, 0, 0, {});
  return [
    { id: 1, name: 'static (base posture, breathing)', frames: breathFrames(3.5) },
    { id: 2, name: 'both arms up sideways -> down', frames: sampleKeys([[0, B], [0.4, B], [1.9, armsUp], [2.5, armsUp], [4.0, B], [4.4, B]], fps) },
    { id: 3, name: 'one arm at a time up, elbow bent', frames: sampleKeys([[0, B], [0.3, B], [1.6, leftUp], [2.1, leftUp], [3.4, B], [3.8, B], [5.1, rightUp], [5.6, rightUp], [6.9, B], [7.2, B]], fps) },
    { id: 4, name: 'upper body twist left / right', frames: sampleKeys([[0, B], [0.3, B], [1.3, { spineTwist: 0.55 }], [1.7, { spineTwist: 0.55 }], [3.2, { spineTwist: -0.55 }], [3.6, { spineTwist: -0.55 }], [4.6, B], [4.9, B]], fps) },
    { id: 5, name: 'bend forward', frames: sampleKeys([[0, B], [0.3, B], [1.8, { pelvisPitch: 0.45, spineBend: 0.6, headPitch: -0.2 }], [2.4, { pelvisPitch: 0.45, spineBend: 0.6, headPitch: -0.2 }], [3.9, B], [4.2, B]], fps) },
    { id: 6, name: 'walk in place (6 steps)', frames: sampleKeys(walk, fps) },
    { id: 7, name: 'squat -> stand (stress)', frames: sampleKeys([[0, { ...B, ...flat }], [0.3, flat], [1.2, half], [2.1, bottom], [2.7, bottom], [3.6, half], [4.5, flat], [4.8, flat]], fps) },
  ];
}

/** Stable hash of the sequence, so external caches can prove they used it. */
export function sequenceHash(segments) {
  const h = createHash('sha256');
  for (const s of segments) h.update(JSON.stringify([s.id, s.frames.map((p) => Object.entries(p).sort())]));
  return h.digest('hex');
}
