// Writes the pose frames (export-poses JSON) into a copy of the body GLB as a
// glTF animation, so DCC tools and UE import the exact harness motion.

import { readFileSync, writeFileSync } from 'node:fs';

function readGlb(path) {
  const b = readFileSync(path);
  if (b.readUInt32LE(0) !== 0x46546c67) throw new Error(`${path} is not a GLB`);
  const jl = b.readUInt32LE(12);
  const json = JSON.parse(b.subarray(20, 20 + jl).toString('utf8'));
  const bo = 20 + jl;
  const bl = b.readUInt32LE(bo);
  return { json, bin: Buffer.from(b.subarray(bo + 8, bo + 8 + bl)) };
}

function writeGlb(path, json, bin) {
  const pad = (buf, byte) => Buffer.concat([buf, Buffer.alloc((4 - (buf.length % 4)) % 4, byte)]);
  const j = pad(Buffer.from(JSON.stringify(json), 'utf8'), 0x20);
  const b = pad(bin, 0);
  const head = Buffer.alloc(12);
  head.writeUInt32LE(0x46546c67, 0);
  head.writeUInt32LE(2, 4);
  head.writeUInt32LE(12 + 8 + j.length + 8 + b.length, 8);
  const chunk = (len, type) => {
    const c = Buffer.alloc(8);
    c.writeUInt32LE(len, 0);
    c.writeUInt32LE(type, 4);
    return c;
  };
  writeFileSync(path, Buffer.concat([head, chunk(j.length, 0x4e4f534a), j, chunk(b.length, 0x004e4942), b]));
}

/**
 * @param {string} bodyPath source GLB (the harness body)
 * @param {{ fps: number, bones: string[], frames: { q: number[][], hips: number[] }[] }} poses export-poses JSON
 * @param {string} outPath
 * @param {string} name animation name
 */
export function writeAnimatedGlb(bodyPath, poses, outPath, name) {
  const { json, bin } = readGlb(bodyPath);
  const nodeOf = new Map(json.nodes.map((n, i) => [n.name, i]));
  const chunks = [bin];
  let offset = bin.length;
  json.bufferViews ??= [];
  json.accessors ??= [];
  const addAccessor = (floats, type, extra = {}) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) {
      chunks.push(Buffer.alloc(pad));
      offset += pad;
    }
    const buf = Buffer.from(new Float32Array(floats).buffer);
    json.bufferViews.push({ buffer: 0, byteOffset: offset, byteLength: buf.length });
    chunks.push(buf);
    offset += buf.length;
    const width = { SCALAR: 1, VEC3: 3, VEC4: 4 }[type];
    json.accessors.push({ bufferView: json.bufferViews.length - 1, componentType: 5126, count: floats.length / width, type, ...extra });
    return json.accessors.length - 1;
  };
  const n = poses.frames.length;
  const times = Array.from({ length: n }, (_, f) => f / poses.fps);
  const tIdx = addAccessor(times, 'SCALAR', { min: [0], max: [times[n - 1]] });
  const samplers = [];
  const channels = [];
  poses.bones.forEach((bone, b) => {
    const node = nodeOf.get(bone);
    if (node === undefined) throw new Error(`bone ${bone} has no glTF node`);
    samplers.push({ input: tIdx, output: addAccessor(poses.frames.flatMap((fr) => fr.q[b]), 'VEC4'), interpolation: 'LINEAR' });
    channels.push({ sampler: samplers.length - 1, target: { node, path: 'rotation' } });
  });
  samplers.push({ input: tIdx, output: addAccessor(poses.frames.flatMap((fr) => fr.hips), 'VEC3'), interpolation: 'LINEAR' });
  channels.push({ sampler: samplers.length - 1, target: { node: nodeOf.get('hips'), path: 'translation' } });
  json.animations = [{ name, samplers, channels }];
  const all = Buffer.concat(chunks);
  json.buffers[0].byteLength = all.length;
  writeGlb(outPath, json, all);
  return { frames: n, bones: poses.bones.length };
}
