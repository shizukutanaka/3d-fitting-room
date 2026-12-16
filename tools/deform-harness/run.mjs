#!/usr/bin/env node
// Deformation harness CLI.
//
//   node tools/deform-harness/run.mjs measure --body public/models/mannequin-a.glb \
//        [--truth <reference cache>] [--candidate <cache>]... [--validation 5,7] \
//        [--loops 5] [--no-lbs] [--intersection-stride 1] [--out reports/deform/a]
//   node tools/deform-harness/run.mjs export-poses --body <glb> --out poses.json
//   node tools/deform-harness/run.mjs export-poses --body <glb> --validation 7 \
//        --training-random 15000 --seed 1 --out training-poses.json
//   node tools/deform-harness/run.mjs export-anim --body <glb> --poses poses.json --out anim.glb
//   node tools/deform-harness/run.mjs import-ue --body <glb> --dump <UE dump dir> --manifest <fields.json> --out <cache dir>

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, measure, prepare } from './harness.mjs';
import { renderMarkdown } from './report.mjs';
import { randomTrainingFrames } from './training-poses.mjs';
import { writeAnimatedGlb } from './anim-glb.mjs';
import { importDump } from './ue-import.mjs';
import { writeCache } from './cache.mjs';
import { skinLBS } from './rig.mjs';

function parse(argv) {
  const o = { _: [], candidates: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) o._.push(a);
    else if (a === '--no-lbs') o.lbs = false;
    else if (a === '--candidate') o.candidates.push(argv[++i]);
    else o[a.slice(2).replace(/-(\w)/g, (_, c) => c.toUpperCase())] = argv[++i];
  }
  return o;
}

const args = parse(process.argv.slice(2));
const cmd = args._[0];
if (!args.body || !['measure', 'export-poses', 'export-anim', 'import-ue'].includes(cmd)) {
  console.error('usage: run.mjs measure|export-poses|export-anim|import-ue --body <glb> [...]  (see README.md)');
  process.exit(2);
}

if (cmd === 'import-ue') {
  const { config } = loadConfig();
  const prep = await prepare(args.body, { mesh: args.mesh, fps: config.run.fps });
  const lbsFrames = prep.frames.map((fr) => skinLBS(prep.body, fr.boneMatrices, new Float32Array(prep.body.vertexCount * 3)));
  const fields = JSON.parse(readFileSync(args.manifest, 'utf8'));
  const r = importDump({ dump: args.dump, body: prep.body, lbsFrames, restTolerance: config.cacheRestTolerance, frameOffset: Number(args.frameOffset ?? 0) });
  if (fields.kind === 'candidate' && r.record.maxDistanceFromLbsMm < 0.01)
    throw new Error('candidate equals plain LBS everywhere (< 0.01 mm): the mesh deformer output was not captured');
  const manifest = {
    ...fields,
    poseSequenceHash: prep.hash,
    vertexCount: prep.body.vertexCount,
    loops: r.loops,
    frameCount: r.frameCount,
    import: { tool: 'tools/deform-harness/run.mjs import-ue', dump: args.dump, dumpMeta: r.meta, ...r.record },
  };
  writeCache(args.out, manifest, r.frames, r.rest);
  console.log(`wrote ${args.out}: ${r.loops} loop(s) x ${r.frameCount} frames; ${JSON.stringify(r.record)}`);
} else if (cmd === 'export-anim') {
  const poses = JSON.parse(readFileSync(args.poses, 'utf8'));
  const out = args.out ?? 'anim.glb';
  const r = writeAnimatedGlb(args.body, poses, out, args.name ?? (poses.kind === 'training' ? 'training' : 'representative'));
  console.log(`wrote ${out}: ${r.frames} frames, ${r.bones} bones`);
} else if (cmd === 'export-poses') {
  const { config } = loadConfig();
  const prep = await prepare(args.body, { mesh: args.mesh, fps: config.run.fps });
  const validation = (args.validation ?? '').split(',').filter(Boolean).map(Number);
  const val = [...new Set([...config.split.validationSegmentsFixed, ...validation])];
  const frameRecord = (pose) => {
    prep.poser.apply(pose);
    return { q: prep.body.bones.map((b) => b.quaternion.toArray().map((v) => +v.toFixed(7))), hips: prep.body.bones.find((b) => b.name === 'hips').position.toArray().map((v) => +v.toFixed(7)) };
  };
  if (args.trainingRandom) {
    const exclude = prep.frames.filter((f) => val.includes(f.seg)).map((f) => f.pose);
    const minDistance = Number(args.minDistance ?? 0.2);
    const seed = Number(args.seed ?? 1);
    const seqTraining = prep.frames.filter((f) => !val.includes(f.seg));
    const rand = randomTrainingFrames({ frames: Number(args.trainingRandom), fps: config.run.fps, seed, exclude, shared: seqTraining.map((f) => f.pose), minDistance });
    const t = {
      kind: 'training',
      poseSequenceHash: prep.hash,
      fps: config.run.fps,
      bones: prep.body.boneNames,
      validationSegments: val,
      trainingSegments: prep.segments.map((s) => s.id).filter((id) => !val.includes(id)),
      random: { frames: rand.frames.length, seed, minDistance, rejectedKeys: rand.rejectedKeys, excludedValidationFrames: rand.excludedValidationFrames, validationFrames: exclude.length, generator: 'tools/deform-harness/training-poses.mjs' },
      note: 'frames = training segments of the representative sequence, then random motion; no frame within minDistance (L-inf, poseVector) of a validation frame',
      frames: [...seqTraining.map((f) => frameRecord(f.pose)), ...rand.frames.map(frameRecord)],
    };
    writeFileSync(args.out ?? 'training-poses.json', JSON.stringify(t));
    console.log(`wrote ${args.out ?? 'training-poses.json'}: ${t.frames.length} frames (${seqTraining.length} from segments ${t.trainingSegments.join(',')}, ${rand.frames.length} random), validation ${val.join(',')}`);
    process.exit(0);
  }
  const out = {
    poseSequenceHash: prep.hash,
    fps: config.run.fps,
    bones: prep.body.boneNames,
    segments: prep.segments.map((s) => ({ id: s.id, name: s.name, firstFrame: s.firstFrame, frames: s.frameCount })),
    note: 'per frame: local quaternion [x,y,z,w] per bone (glTF node order of the skin joints), hips local position [x,y,z]',
    frames: prep.frames.map((fr) => {
      prep.poser.apply(fr.pose);
      return { q: prep.body.bones.map((b) => b.quaternion.toArray().map((v) => +v.toFixed(7))), hips: prep.body.bones.find((b) => b.name === 'hips').position.toArray().map((v) => +v.toFixed(7)) };
    }),
  };
  writeFileSync(args.out ?? 'poses.json', JSON.stringify(out));
  console.log(`wrote ${args.out ?? 'poses.json'}: ${out.frames.length} frames, hash ${prep.hash}`);
} else {
  const validation = (args.validation ?? '').split(',').filter(Boolean).map(Number);
  const result = await measure({
    body: args.body,
    mesh: args.mesh,
    truth: args.truth,
    candidates: args.candidates,
    validation,
    loops: args.loops ? Number(args.loops) : undefined,
    lbs: args.lbs,
    intersectionStride: args.intersectionStride ? Number(args.intersectionStride) : undefined,
    log: (s) => console.error(s),
  });
  const dir = args.out ?? 'deform-report';
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'result.json'), JSON.stringify(result, null, 2) + '\n');
  writeFileSync(join(dir, 'report.md'), renderMarkdown(result));
  console.log(`wrote ${join(dir, 'result.json')} and ${join(dir, 'report.md')}`);
}
