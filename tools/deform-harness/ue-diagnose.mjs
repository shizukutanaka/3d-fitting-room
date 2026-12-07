// Read-only look at a raw UE dump (no body GLB, no transform search), to tell
// apart the ways frames.f32 can disagree with rest.f32: a rigid offset or
// rotation (bbox/centroid move), a different vertex order (bbox same,
// per-index distance large, nearest-neighbour distance small), or a
// diverging simulation (bbox grows over frames, NaN).
//
//   node tools/deform-harness/ue-diagnose.mjs <dump dir>

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { nearestMap } from './ue-import.mjs';

const f32 = (p) => { const r = readFileSync(p); return new Float32Array(r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength)); };
const round = (v) => Math.round(v * 100) / 100;

function stats(p) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity], c = [0, 0, 0];
  let nan = 0;
  for (let i = 0; i < p.length; i += 3) {
    if (!Number.isFinite(p[i] + p[i + 1] + p[i + 2])) { nan++; continue; }
    for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], p[i + k]); hi[k] = Math.max(hi[k], p[i + k]); c[k] += p[i + k]; }
  }
  const n = p.length / 3 - nan;
  return { lo: lo.map(round), hi: hi.map(round), extent: hi.map((h, k) => round(h - lo[k])), centroid: c.map((v) => round(v / n)), nonFinite: nan };
}

function median(a) { return round(Float64Array.from(a).sort()[a.length >> 1]); }

function perIndex(a, b) {
  const d = new Float64Array(a.length / 3);
  for (let i = 0; i < d.length; i++) d[i] = Math.hypot(a[i * 3] - b[i * 3], a[i * 3 + 1] - b[i * 3 + 1], a[i * 3 + 2] - b[i * 3 + 2]);
  return { median: median(d), max: round(d.reduce((m, v) => Math.max(m, v), 0)) };
}

function nearest(a, b, cell) {
  const r = nearestMap(a, b, cell);
  if (!r.map) return { median: null, note: `some vertex has no neighbour within ${cell * 2} units` };
  const d = new Float64Array(a.length / 3);
  for (let i = 0; i < d.length; i++) { const j = r.map[i]; d[i] = Math.hypot(a[i * 3] - b[j * 3], a[i * 3 + 1] - b[j * 3 + 1], a[i * 3 + 2] - b[j * 3 + 2]); }
  let same = 0;
  for (let i = 0; i < d.length; i++) if (r.map[i] === i) same++;
  return { median: median(d), max: round(r.worst), sameIndexShare: round((same / d.length) * 100) / 100 };
}

const dir = process.argv[2];
if (!dir) { console.error('usage: node tools/deform-harness/ue-diagnose.mjs <dump dir>'); process.exit(2); }
const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'));
const rest = f32(join(dir, 'rest.f32'));
const frames = f32(join(dir, 'frames.f32'));
const m = rest.length / 3;
const total = frames.length / (m * 3);
const restStats = stats(rest);
const cell = Math.max(...restStats.extent) / 50;
const pick = [...new Set([0, 1, 2, 10, 100, Math.floor(total / 2), total - 1].filter((f) => f >= 0 && f < total))];
const out = { meta, units: 'UE units as dumped (normally cm)', vertexCount: m, totalFrames: total, rest: restStats, frames: [] };
for (const f of pick) {
  const fr = frames.subarray(f * m * 3, (f + 1) * m * 3);
  out.frames.push({ frame: f, ...stats(fr), vsRestSameIndex: perIndex(fr, rest), vsRestNearest: nearest(fr, rest, cell) });
}
const { frames: fs, ...head } = out;
console.log(JSON.stringify(head));
for (const f of fs) console.log(JSON.stringify(f));
