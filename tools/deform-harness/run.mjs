#!/usr/bin/env node
// Deformation harness CLI.
//
//   node tools/deform-harness/run.mjs measure --body public/models/mannequin-a.glb \
//        [--truth <reference cache>] [--candidate <cache>]... [--validation 5,7] \
//        [--loops 5] [--no-lbs] [--intersection-stride 1] [--out reports/deform/a]
//   node tools/deform-harness/run.mjs export-poses --body <glb> --out poses.json

import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, measure, prepare } from './harness.mjs';
import { renderMarkdown } from './report.mjs';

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
if (!args.body || !['measure', 'export-poses'].includes(cmd)) {
  console.error('usage: run.mjs measure|export-poses --body <glb> [...]  (see README.md)');
  process.exit(2);
}

if (cmd === 'export-poses') {
  const { config } = loadConfig();
  const prep = await prepare(args.body, { mesh: args.mesh, fps: config.run.fps });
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
