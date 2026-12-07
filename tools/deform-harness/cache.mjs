// Deformation cache: how an external solver (UE ML Deformer, Chaos
// Flesh, any other) hands per-frame body vertex positions to the harness.
//
//   <dir>/manifest.json   see REQUIRED_* below
//   <dir>/frames.f32      little-endian float32, [loop][frame][vertex][xyz],
//                         world space, metres, vertex order = body GLB order
//   <dir>/rest.f32        required, [vertex][xyz] bind pose, checked against the GLB

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Manifest fields the spec requires on the reference (ground-truth) data. */
export const REQUIRED_REFERENCE = [
  'solver.name',
  'solver.version',
  'ueVersion',
  'tetResolution',
  'material',
  'poseSource',
  'split.validationSegments',
  'split.trainingSegments',
  'generatedAt',
  'reproSteps',
];
/** Fields every cache needs so the harness can line frames up. */
export const REQUIRED_COMMON = ['kind', 'poseSequenceHash', 'vertexCount', 'loops', 'frameCount'];
/** A candidate must say what it was trained on (leak check). */
export const REQUIRED_CANDIDATE = ['method.name', 'method.version', 'trainingSegments'];

const getPath = (o, p) => p.split('.').reduce((v, k) => (v == null ? undefined : v[k]), o);

export function missingFields(manifest) {
  const req = [...REQUIRED_COMMON, ...(manifest.kind === 'reference' ? REQUIRED_REFERENCE : REQUIRED_CANDIDATE)];
  return req.filter((p) => {
    const v = getPath(manifest, p);
    return v === undefined || v === null || v === '';
  });
}

export function writeCache(dir, manifest, frames, rest) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  writeFileSync(join(dir, 'frames.f32'), Buffer.from(frames.buffer, frames.byteOffset, frames.byteLength));
  if (rest) writeFileSync(join(dir, 'rest.f32'), Buffer.from(rest.buffer, rest.byteOffset, rest.byteLength));
}

/**
 * Opens and validates a cache against the body and pose sequence.
 * Throws with every problem found, never silently adapts.
 */
export function openCache(dir, { body, sequenceHash, frameCount, validationSegments, restTolerance, loops, segmentIds }) {
  const manifest = JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8'));
  const problems = missingFields(manifest).map((f) => `manifest is missing "${f}"`);
  if (manifest.poseSequenceHash && manifest.poseSequenceHash !== sequenceHash)
    problems.push(`poseSequenceHash ${manifest.poseSequenceHash} != harness sequence ${sequenceHash}`);
  if (manifest.vertexCount && manifest.vertexCount !== body.vertexCount)
    problems.push(`vertexCount ${manifest.vertexCount} != body ${body.vertexCount}`);
  if (manifest.frameCount && manifest.frameCount !== frameCount) problems.push(`frameCount ${manifest.frameCount} != sequence ${frameCount}`);
  if (manifest.loops && manifest.loops !== 1 && manifest.loops < loops)
    problems.push(`cache holds ${manifest.loops} loops but ${loops} are measured (use loops = 1 for a stateless producer, or regenerate)`);
  const segLists = manifest.kind === 'candidate'
    ? { trainingSegments: manifest.trainingSegments }
    : { 'split.validationSegments': manifest.split?.validationSegments, 'split.trainingSegments': manifest.split?.trainingSegments };
  for (const [name, list] of Object.entries(segLists)) {
    if (list == null) continue;
    if (!Array.isArray(list) || !list.every((s) => Number.isInteger(s) && segmentIds.includes(s)))
      problems.push(`${name} must be an array of segment ids (integers ${segmentIds.join(', ')}), got ${JSON.stringify(list)}`);
  }
  if (manifest.kind === 'candidate' && Array.isArray(manifest.trainingSegments)) {
    const leak = manifest.trainingSegments.filter((s) => validationSegments.includes(s));
    if (leak.length) problems.push(`trained on validation segment(s) ${leak.join(', ')}`);
  }
  const raw = readFileSync(join(dir, 'frames.f32'));
  const frames = new Float32Array(raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength));
  const expect = (manifest.loops ?? 1) * frameCount * body.vertexCount * 3;
  if (frames.length !== expect) problems.push(`frames.f32 holds ${frames.length} floats, expected ${expect}`);
  const restPath = join(dir, 'rest.f32');
  if (!existsSync(restPath)) problems.push('rest.f32 is missing (required to prove the vertex order matches the body)');
  else {
    const r = readFileSync(restPath);
    const rest = new Float32Array(r.buffer.slice(r.byteOffset, r.byteOffset + r.byteLength));
    let worst = 0;
    if (rest.length !== body.rest.length) problems.push('rest.f32 vertex count differs from the body');
    else for (let i = 0; i < rest.length; i++) worst = Math.max(worst, Math.abs(rest[i] - body.rest[i]));
    if (worst > restTolerance) problems.push(`rest.f32 differs from the body bind pose by ${(worst * 1000).toFixed(3)} mm (vertex order/units mismatch?)`);
  }
  if (problems.length) throw new Error(`cache ${dir}:\n  - ${problems.join('\n  - ')}`);
  const stride = frameCount * body.vertexCount * 3;
  const n3 = body.vertexCount * 3;
  return {
    dir,
    manifest,
    loops: manifest.loops,
    frame(loop, f) {
      const l = manifest.loops === 1 ? 0 : loop;
      return frames.subarray(l * stride + f * n3, l * stride + (f + 1) * n3);
    },
  };
}
