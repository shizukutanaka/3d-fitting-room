import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { classifyIntersections, evaluateError, partVolumes, selfIntersections, stats, vertexErrorsMm, weldMap } from '../tools/deform-harness/metrics.mjs';
import { createPoser, loadBody, skinLBS } from '../tools/deform-harness/rig.mjs';
import { measure, prepare, lbsMethod } from '../tools/deform-harness/harness.mjs';
import { writeCache, missingFields } from '../tools/deform-harness/cache.mjs';

const GLB = new URL('../public/models/mannequin-a.glb', import.meta.url).pathname;

describe('deform harness metrics', () => {
  it('stats gives median / p95 / max', () => {
    const s = stats(Array.from({ length: 101 }, (_, i) => i));
    expect(s).toMatchObject({ median: 50, p95: 95, max: 100, n: 101 });
  });
  it('vertex error is Euclidean distance in mm', () => {
    expect(Array.from(vertexErrorsMm(new Float32Array([0.003, 0.004, 0]), new Float32Array([0, 0, 0])))[0]).toBeCloseTo(5, 4);
  });
  it('part volume of a closed cube is exact and rigid-motion invariant', () => {
    const v = [[0,0,0],[1,0,0],[1,1,0],[0,1,0],[0,0,1],[1,0,1],[1,1,1],[0,1,1]];
    const idx = new Uint32Array([0,2,1,0,3,2, 4,5,6,4,6,7, 0,1,5,0,5,4, 1,2,6,1,6,5, 2,3,7,2,7,6, 3,0,4,3,4,7]);
    const tri = new Array(12).fill('box');
    const pos = new Float32Array(v.flat());
    expect(partVolumes(pos, idx, tri, new Map([['box', [0.3, 0.2, 0.1]]])).get('box')).toBeCloseTo(1, 6);
    const m = new THREE.Matrix4().makeRotationY(0.7).setPosition(2, 0, 1);
    const moved = new Float32Array(24);
    const p = new THREE.Vector3();
    for (let i = 0; i < 8; i++) p.fromArray(pos, i * 3).applyMatrix4(m).toArray(moved, i * 3);
    const a = new THREE.Vector3(0.3, 0.2, 0.1).applyMatrix4(m);
    expect(partVolumes(moved, idx, tri, new Map([['box', a.toArray()]])).get('box')).toBeCloseTo(1, 5);
  });
  it('self-intersection counts crossing triangles, not neighbours', () => {
    const pos = new Float32Array([0,0,0, 1,0,0, 0,1,0,  0.2,0.2,-0.5, 0.2,0.2,0.5, 0.6,0.2,0,  1,0,0, 1,1,0, 0,1,0]);
    const idx = new Uint32Array([0,1,2, 3,4,5, 6,7,8]);
    const weld = weldMap(pos);
    expect(selfIntersections(pos, idx, weld, ['a', 'b', 'c']).pairs).toBe(1);
  });
  it('intersections inside a part or across a joint are failures, other pairs are contact', () => {
    const per = new Map([['thigh.L|thigh.L', 3], ['shin.L|thigh.L', 4], ['forearm.L|thigh.L', 5]]);
    expect(classifyIntersections(per, [['thigh.L', 'shin.L']])).toEqual({ joint: 7, contact: 5 });
  });
  it('self-intersection skips non-finite triangles instead of hanging', () => {
    const pos = new Float32Array([0,0,0, 1,0,0, Infinity,1,0]);
    expect(selfIntersections(pos, new Uint32Array([0,1,2]), weldMap(pos), ['a']).skipped).toBe(1);
  });
  it('error threshold is checked on every loop and rejects non-finite output', () => {
    const th = { medianMax: 2, p95Max: 5, maxMax: 10 };
    expect(evaluateError([{ median: 1, p95: 4, max: 9, nonFinite: 0 }], th).pass).toBe(true);
    expect(evaluateError([{ median: 1, p95: 4, max: 9, nonFinite: 0 }, { median: 1, p95: 4, max: 11, nonFinite: 0 }], th).failures[0]).toMatch(/loop 2/);
    expect(evaluateError([{ median: 1, p95: 4, max: 9, nonFinite: 3 }], th).pass).toBe(false);
  });
});

describe('deform harness rig and poses', async () => {
  const body = await loadBody(GLB);
  const poser = createPoser(body);
  const wp = (n) => poser.boneWorldPosition(n);
  it('LBS at bind pose reproduces the bind positions', () => {
    const bm = poser.apply({ armAbd: [poser.restAbd.left, poser.restAbd.right] });
    const out = skinLBS(body, bm, new Float32Array(body.rest.length));
    let worst = 0;
    for (let i = 0; i < out.length; i++) worst = Math.max(worst, Math.abs(out[i] - body.rest[i]));
    expect(worst).toBeLessThan(1e-5);
  });
  it('arm abduction 1.5 rad raises the left arm to near-horizontal on its own side', () => {
    poser.apply({ armAbd: [1.5, 0.1] });
    const d = wp('leftLowerArm').sub(wp('leftUpperArm')).normalize();
    expect(Math.sign(d.x)).toBe(Math.sign(wp('leftUpperArm').x));
    expect(Math.abs(d.y)).toBeLessThan(0.15);
  });
  it('hip flexion moves the knee forward, knee flexion moves the foot back, spine bend moves the head forward', () => {
    poser.apply({});
    const knee0 = wp('leftLowerLeg').z, head0 = wp('head').z;
    poser.apply({ hipFlex: [0.8, 0] });
    expect(wp('leftLowerLeg').z).toBeGreaterThan(knee0 + 0.1);
    poser.apply({ knee: [1.2, 0] });
    expect(wp('leftFoot').z).toBeLessThan(wp('leftLowerLeg').z - 0.1);
    poser.apply({ spineBend: 0.6 });
    expect(wp('head').z).toBeGreaterThan(head0 + 0.1);
  });
  it('squat keeps the feet within 5 cm (no IK, analytic hips drop) and segment 7 reaches a deep squat', async () => {
    const prep = await prepare(GLB, { fps: 30 });
    const s7 = prep.segments.find((s) => s.id === 7);
    prep.poser.apply({});
    const foot0 = prep.poser.boneWorldPosition('leftFoot');
    let deepest = 0;
    for (const pose of s7.frames) {
      prep.poser.apply(pose);
      expect(prep.poser.boneWorldPosition('leftFoot').distanceTo(foot0)).toBeLessThan(0.05);
      deepest = Math.max(deepest, pose.hipsDrop ?? 0);
    }
    expect(deepest).toBeGreaterThan(0.3);
    expect(prep.segments.map((s) => s.id)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });
});

describe('deform harness end to end', async () => {
  const prep = await prepare(GLB, { fps: 30 });
  const n = prep.body.vertexCount;
  const lbs = lbsMethod(prep.body);
  const frames = new Float32Array(prep.frames.length * n * 3);
  prep.frames.forEach((fr, f) => frames.set(lbs.deform(fr), f * n * 3));
  const common = { poseSequenceHash: prep.hash, vertexCount: n, loops: 1, frameCount: prep.frames.length };
  const reference = { ...common, kind: 'reference', solver: { name: 'test', version: '0' }, ueVersion: 'n/a', tetResolution: 'n/a', material: {}, poseSource: 'harness', split: { validationSegments: [7], trainingSegments: [1, 2, 3, 4, 5, 6] }, generatedAt: 'now', reproSteps: 'unit test' };
  const dir = mkdtempSync(join(tmpdir(), 'deform-'));
  writeCache(join(dir, 'truth'), reference, frames, prep.body.rest);
  const shifted = frames.map((v, i) => (i % 3 === 0 ? v + 0.001 : v));
  writeCache(join(dir, 'cand'), { ...common, kind: 'candidate', method: { name: 'shift', version: '1' }, trainingSegments: [1, 2] }, shifted, prep.body.rest);
  writeCache(join(dir, 'leak'), { ...common, kind: 'candidate', method: { name: 'leak', version: '1' }, trainingSegments: [7] }, shifted, prep.body.rest);

  it('reference = LBS gives zero error for LBS and 1 mm for a 1 mm shift', async () => {
    const r = await measure({ body: GLB, truth: join(dir, 'truth'), candidates: [join(dir, 'cand')], validation: [], loops: 2, intersectionStride: 200 });
    const [l, c] = r.results;
    expect(l.unseenPoseError.perLoop[0].max).toBeLessThan(1e-3);
    expect(l.unseenPoseError.pass).toBe(true);
    expect(l.frameTime.source).toBe('measured');
    expect(c.unseenPoseError.perLoop[1].median).toBeCloseTo(1, 2);
    expect(c.frameTime.source).toBe('unmeasurable');
    expect(c.temporalJitter.max).toBeLessThan(1e-3);
    expect(r.split.validation).toEqual([7]);
  }, 120000);
  it('rejects a candidate trained on a validation segment and a reference missing manifest fields', async () => {
    await expect(measure({ body: GLB, truth: join(dir, 'truth'), candidates: [join(dir, 'leak')], validation: [], loops: 1, lbs: false })).rejects.toThrow(/validation segment/);
    expect(missingFields({ ...reference, ueVersion: undefined })).toContain('ueVersion');
    writeCache(join(dir, 'str'), { ...common, kind: 'candidate', method: { name: 'str', version: '1' }, trainingSegments: ['7'] }, shifted, prep.body.rest);
    await expect(measure({ body: GLB, truth: join(dir, 'truth'), candidates: [join(dir, 'str')], validation: [], loops: 1, lbs: false })).rejects.toThrow(/segment ids/);
    writeCache(join(dir, 'short'), { ...common, loops: 2, kind: 'candidate', method: { name: 'short', version: '1' }, trainingSegments: [1] }, new Float32Array(shifted.length * 2), prep.body.rest);
    await expect(measure({ body: GLB, truth: join(dir, 'truth'), candidates: [join(dir, 'short')], validation: [], loops: 3, lbs: false })).rejects.toThrow(/loops/);
  }, 60000);
});

describe('stage-2 random training poses', () => {
  it('never comes near a validation frame and is reproducible', async () => {
    const { randomTrainingFrames, poseVector } = await import('../tools/deform-harness/training-poses.mjs');
    const exclude = [{ armAbd: [1, 1], elbow: [0.5, 0.5], hipFlex: [0.4, 0.4], knee: [0.6, 0.6] }];
    const a = randomTrainingFrames({ frames: 300, fps: 30, seed: 3, exclude, minDistance: 0.3 });
    const b = randomTrainingFrames({ frames: 300, fps: 30, seed: 3, exclude, minDistance: 0.3 });
    expect(a.frames).toHaveLength(300);
    expect(JSON.stringify(a.frames)).toBe(JSON.stringify(b.frames));
    const e = poseVector(exclude[0]);
    for (const p of a.frames) expect(Math.max(...poseVector(p).map((x, i) => Math.abs(x - e[i])))).toBeGreaterThanOrEqual(0.3);
  });
});

describe('stage-2 animated GLB export', () => {
  it('replays the harness poses exactly', async () => {
    const { readFileSync } = await import('node:fs');
    const { GLTFLoader } = await import('three/examples/jsm/loaders/GLTFLoader.js');
    const { writeAnimatedGlb } = await import('../tools/deform-harness/anim-glb.mjs');
    const prep = await prepare(GLB, { fps: 30 });
    const frames = [0, 100, 300, 600, 900, prep.frames.length - 1];
    const poses = {
      fps: 30,
      bones: prep.body.boneNames,
      frames: prep.frames.map((fr) => {
        prep.poser.apply(fr.pose);
        return { q: prep.body.bones.map((b) => b.quaternion.toArray()), hips: prep.body.bones[prep.body.boneNames.indexOf('hips')].position.toArray() };
      }),
    };
    const out = join(mkdtempSync(join(tmpdir(), 'anim-')), 'anim.glb');
    writeAnimatedGlb(GLB, poses, out, 'representative');
    const g = await new GLTFLoader().parseAsync(new Uint8Array(readFileSync(out)).buffer, '');
    let mesh;
    g.scene.traverse((o) => { if (o.isSkinnedMesh && o.name === prep.body.meshName && !mesh) mesh = o; });
    const mixer = new THREE.AnimationMixer(g.scene);
    mixer.clipAction(g.animations[0]).play();
    const bm = new Float32Array(prep.body.bones.length * 16);
    const m = new THREE.Matrix4();
    const a = new Float32Array(prep.body.vertexCount * 3);
    const b = new Float32Array(prep.body.vertexCount * 3);
    let worst = 0;
    for (const f of frames) {
      mixer.setTime(f / 30);
      g.scene.updateMatrixWorld(true);
      mesh.skeleton.bones.forEach((bone, i) => { m.multiplyMatrices(bone.matrixWorld, mesh.skeleton.boneInverses[i]); bm.set(m.elements, i * 16); });
      skinLBS(prep.body, bm, a);
      skinLBS(prep.body, prep.frames[f].boneMatrices, b);
      for (let i = 0; i < a.length; i++) worst = Math.max(worst, Math.abs(a[i] - b[i]));
    }
    expect(worst).toBeLessThan(1e-5);
  });
});

describe('stage-2 UE dump import', () => {
  it('finds axes/units, remaps shuffled vertices, checks frame alignment and the LBS guard', async () => {
    const { writeFileSync, mkdirSync } = await import('node:fs');
    const { importDump } = await import('../tools/deform-harness/ue-import.mjs');
    const prep = await prepare(GLB, { fps: 30 });
    const n = prep.body.vertexCount;
    const lbsFrames = prep.frames.map((fr) => skinLBS(prep.body, fr.boneMatrices, new Float32Array(n * 3)));
    // UE-like: centimetres, Z up, X/Y swapped, vertices in reverse order plus one extra seam duplicate
    const order = Array.from({ length: n }, (_, i) => n - 1 - i).concat([0]);
    const toUe = (p) => { const o = new Float32Array(order.length * 3); order.forEach((i, j) => { o[j * 3] = -p[i * 3 + 2] * 100; o[j * 3 + 1] = p[i * 3] * 100; o[j * 3 + 2] = p[i * 3 + 1] * 100; }); return o; };
    const write = (shift) => {
      const dir = mkdtempSync(join(tmpdir(), 'uedump-'));
      const fc = lbsFrames.length;
      const frames = new Float32Array(fc * order.length * 3);
      for (let f = 0; f < fc; f++) frames.set(toUe(lbsFrames[Math.min(fc - 1, Math.max(0, f + shift))]), f * order.length * 3);
      writeFileSync(join(dir, 'meta.json'), JSON.stringify({ vertexCount: order.length, frameCount: fc, loops: 1, fps: 30 }));
      writeFileSync(join(dir, 'rest.f32'), Buffer.from(toUe(prep.body.rest).buffer));
      writeFileSync(join(dir, 'frames.f32'), Buffer.from(frames.buffer));
      return dir;
    };
    const r = importDump({ dump: write(0), body: prep.body, lbsFrames, restTolerance: 1e-4 });
    expect(r.record.transform.scale).toBe(0.01);
    expect(r.record.restWorstMm).toBeLessThan(0.01);
    expect(r.record.maxDistanceFromLbsMm).toBeLessThan(0.01);
    for (let i = 0; i < n * 3; i++) expect(Math.abs(r.frames[500 * n * 3 + i] - lbsFrames[500][i])).toBeLessThan(1e-5);
    expect(() => importDump({ dump: write(1), body: prep.body, lbsFrames, restTolerance: 1e-4 })).toThrow(/frame alignment/);
  });
});
