// Turns a raw UE vertex dump (DeformHarnessExport plugin) into a harness cache.
//
//   <dump>/meta.json   { vertexCount, frameCount, loops, fps, units, source }
//   <dump>/rest.f32    [vertex][xyz] bind pose, UE space as dumped
//   <dump>/frames.f32  [loop][frame][vertex][xyz], UE space as dumped
//
// UE reorders and splits vertices on import and uses its own axes/units, so
// nothing is assumed: the axis permutation, signs and scale are searched, the
// vertex correspondence is found at the bind pose, and the frame alignment is
// checked against the harness LBS. Any doubt is an error, never a guess.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const PERMS = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
const SCALES = [1, 0.01, 0.1, 100];

function readF32(path) {
  const r = readFileSync(path);
  return new Float32Array(r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength));
}

/** All 48 signed axis permutations x candidate unit scales, as functions UE -> glTF. */
export function candidateTransforms() {
  const out = [];
  for (const perm of PERMS)
    for (let s = 0; s < 8; s++)
      for (const scale of SCALES) out.push({ perm, sign: [s & 1 ? -1 : 1, s & 2 ? -1 : 1, s & 4 ? -1 : 1], scale });
  return out;
}

export function applyTransform(t, src, dst = new Float32Array(src.length)) {
  for (let i = 0; i < src.length; i += 3)
    for (let k = 0; k < 3; k++) dst[i + k] = src[i + t.perm[k]] * t.sign[k] * t.scale;
  return dst;
}

/** For each `target` vertex, nearest `source` vertex; uniform grid with cell = `cell`. */
export function nearestMap(target, source, cell) {
  const grid = new Map();
  const key = (x, y, z) => `${x},${y},${z}`;
  for (let j = 0; j < source.length / 3; j++) {
    const k = key(Math.floor(source[j * 3] / cell), Math.floor(source[j * 3 + 1] / cell), Math.floor(source[j * 3 + 2] / cell));
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k).push(j);
  }
  const n = target.length / 3;
  const map = new Int32Array(n).fill(-1);
  let worst = 0;
  for (let i = 0; i < n; i++) {
    const x = target[i * 3], y = target[i * 3 + 1], z = target[i * 3 + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    let best = -1, bd = Infinity;
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++)
          for (const j of grid.get(key(cx + dx, cy + dy, cz + dz)) ?? []) {
            const d = (source[j * 3] - x) ** 2 + (source[j * 3 + 1] - y) ** 2 + (source[j * 3 + 2] - z) ** 2;
            if (d < bd) { bd = d; best = j; }
          }
    if (best < 0) return { map: null, worst: Infinity };
    map[i] = best;
    worst = Math.max(worst, Math.sqrt(bd));
  }
  return { map, worst };
}

function bbox(p) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[i + k]); hi[k] = Math.max(hi[k], p[i + k]); }
  return { lo, hi };
}

/** Finds the transform under which the UE bind pose equals the GLB bind pose within `tolerance` metres. */
export function fitRest(ueRest, glbRest, tolerance) {
  const gb = bbox(glbRest);
  const tmp = new Float32Array(ueRest.length);
  const hits = [];
  for (const t of candidateTransforms()) {
    applyTransform(t, ueRest, tmp);
    const b = bbox(tmp);
    if (![0, 1, 2].every((k) => Math.abs(b.lo[k] - gb.lo[k]) < 0.01 && Math.abs(b.hi[k] - gb.hi[k]) < 0.01)) continue;
    const r = nearestMap(glbRest, tmp, 0.005);
    if (r.worst <= tolerance) hits.push({ t, ...r });
  }
  if (hits.length !== 1)
    throw new Error(hits.length ? `ambiguous UE->glTF transform (${hits.length} fit)` : 'no axis/unit transform maps the UE bind pose onto the body GLB (different mesh, or not exported at the bind pose?)');
  return hits[0];
}

/**
 * @param {{ dump: string, body: any, lbsFrames: Float32Array[], restTolerance: number, frameOffset?: number }} o
 *   lbsFrames: harness LBS positions per frame (glTF space), used for frame alignment and the LBS-equality guard.
 */
export function importDump({ dump, body, lbsFrames, restTolerance, frameOffset = 0 }) {
  const meta = JSON.parse(readFileSync(join(dump, 'meta.json'), 'utf8'));
  const ueRest = readF32(join(dump, 'rest.f32'));
  const ueFrames = readF32(join(dump, 'frames.f32'));
  const m = ueRest.length / 3;
  const frameCount = lbsFrames.length;
  const loops = meta.loops ?? 1;
  if (meta.vertexCount !== m) throw new Error(`meta.vertexCount ${meta.vertexCount} != rest.f32 ${m}`);
  if (meta.frameCount !== frameCount) throw new Error(`dump has ${meta.frameCount} frames, harness sequence has ${frameCount}`);
  if (ueFrames.length !== loops * frameCount * m * 3) throw new Error(`frames.f32 holds ${ueFrames.length} floats, expected ${loops * frameCount * m * 3}`);

  const fit = fitRest(ueRest, body.rest, restTolerance);
  const n = body.vertexCount;
  const conv = new Float32Array(m * 3);
  const frames = new Float32Array(loops * frameCount * n * 3);
  for (let l = 0; l < loops; l++)
    for (let f = 0; f < frameCount; f++) {
      const src = ueFrames.subarray((l * frameCount + f) * m * 3, (l * frameCount + f + 1) * m * 3);
      applyTransform(fit.t, src, conv);
      const dst = frames.subarray((l * frameCount + f) * n * 3, (l * frameCount + f + 1) * n * 3);
      for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) dst[i * 3 + k] = conv[fit.map[i] * 3 + k];
    }
  const rest = new Float32Array(n * 3);
  const ueRestConv = applyTransform(fit.t, ueRest);
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) rest[i * 3 + k] = ueRestConv[fit.map[i] * 3 + k];

  const medianAt = (frame, lbs) => {
    const d = new Float32Array(n);
    for (let i = 0; i < n; i++) d[i] = Math.hypot(frame[i * 3] - lbs[i * 3], frame[i * 3 + 1] - lbs[i * 3 + 1], frame[i * 3 + 2] - lbs[i * 3 + 2]);
    return d.sort()[n >> 1];
  };
  const offsets = {};
  for (let o = -2; o <= 2; o++) {
    let sum = 0, cnt = 0;
    for (let f = 2; f < frameCount - 2; f += 5) {
      sum += medianAt(frames.subarray(f * n * 3, (f + 1) * n * 3), lbsFrames[f + o]);
      cnt++;
    }
    offsets[o] = (sum / cnt) * 1000;
  }
  const best = Number(Object.entries(offsets).sort((a, b) => a[1] - b[1])[0][0]);
  if (best !== frameOffset)
    throw new Error(`frame alignment: dump frame f matches harness frame f${best >= 0 ? '+' : ''}${best} best (mean median distance to LBS per offset, mm: ${JSON.stringify(offsets)}); fix the export or pass --frame-offset ${best} after checking why`);
  if (frameOffset !== 0) throw new Error('non-zero frame offsets are not resampled; re-export with the correct start frame');

  let maxFromLbs = 0;
  for (let f = 0; f < frameCount; f++) {
    const fr = frames.subarray(f * n * 3, (f + 1) * n * 3);
    const lbs = lbsFrames[f];
    for (let i = 0; i < n * 3; i += 3) maxFromLbs = Math.max(maxFromLbs, Math.hypot(fr[i] - lbs[i], fr[i + 1] - lbs[i + 1], fr[i + 2] - lbs[i + 2]));
  }
  return {
    meta, frames, rest, loops, frameCount,
    record: {
      ueVertexCount: m,
      transform: { perm: fit.t.perm, sign: fit.t.sign, scale: fit.t.scale },
      restWorstMm: fit.worst * 1000,
      frameOffsetMeanMedianMm: offsets,
      maxDistanceFromLbsMm: maxFromLbs * 1000,
    },
  };
}
