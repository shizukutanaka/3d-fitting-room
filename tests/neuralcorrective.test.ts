import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHARACTER } from '../src/character';
import {
  NEURAL_OUTPUT_NAMES,
  type NeuralFieldCache,
  createNeuralCorrectiveRuntime,
  inferNeuralCorrectives,
  normalizeNeuralPose,
  type NeuralPoseInput,
} from '../src/neuralcorrective';
import { DEFAULT_OUTFIT, type Outfit } from '../src/outfit';

const NEUTRAL: NeuralPoseInput = {
  leftShoulderFlex: 0,
  leftShoulderAbduction: 0,
  leftElbowFlexion: 0,
  rightShoulderFlex: 0,
  rightShoulderAbduction: 0,
  rightElbowFlexion: 0,
  breath: 0,
};

function outputIndex(name: string): number {
  return NEURAL_OUTPUT_NAMES.indexOf(name);
}

describe('neural corrective network', () => {
  it('normalizes and clamps semantic pose inputs', () => {
    const x = normalizeNeuralPose({
      ...NEUTRAL,
      leftShoulderFlex: 0.6,
      leftShoulderAbduction: 99,
      leftElbowFlexion: -99,
      breath: 2,
    });
    expect(x[0]).toBeCloseTo(0.5, 6);
    expect(x[1]).toBe(1);
    expect(x[2]).toBe(-1);
    expect(x[6]).toBe(1);
  });

  it('is exactly zero at neutral and excites the matching channels for elbow flexion', () => {
    const zero = inferNeuralCorrectives(NEUTRAL);
    for (const v of zero) expect(Math.abs(v)).toBeLessThan(1e-7);

    const left = inferNeuralCorrectives({ ...NEUTRAL, leftElbowFlexion: 1.8 });
    const right = inferNeuralCorrectives({ ...NEUTRAL, rightElbowFlexion: 1.8 });
    expect(left[outputIndex('leftElbow')]).toBeGreaterThan(0.35);
    expect(Math.abs(left[outputIndex('rightElbow')])).toBeLessThan(0.08);
    expect(right[outputIndex('rightElbow')]).toBeGreaterThan(0.35);
    expect(Math.abs(right[outputIndex('leftElbow')])).toBeLessThan(0.08);
  });

  it('shoulder and breathing channels are signed by the intended motion', () => {
    const raised = inferNeuralCorrectives({ ...NEUTRAL, rightShoulderAbduction: 1.8 });
    expect(raised[outputIndex('rightShoulder')]).toBeGreaterThan(0.25);
    const inhale = inferNeuralCorrectives({ ...NEUTRAL, breath: 1 });
    const exhale = inferNeuralCorrectives({ ...NEUTRAL, breath: -1 });
    expect(inhale[outputIndex('chestBreath')]).toBeGreaterThan(0.35);
    expect(exhale[outputIndex('chestBreath')]).toBeLessThan(-0.35);
  });
});

describe('neural corrective displacement fields', () => {
  const flexed = { ...NEUTRAL, leftElbowFlexion: 2 };

  function elbowRig(secondY = 1.45, cache?: NeuralFieldCache) {
    const upper = new THREE.Bone();
    upper.name = 'leftUpperArm';
    upper.position.set(0, 1.2, 0);
    const lower = new THREE.Bone();
    lower.name = 'leftLowerArm';
    lower.position.set(0, -0.28, 0);
    upper.add(lower);
    upper.updateMatrixWorld(true);

    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array([
      0.04, 0.93, 0, // near elbow
      0.04, secondY, 0, // far up the body
    ]);
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array([1, 0, 0, 1, 0, 0]), 3));
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(new Uint16Array([1, 0, 0, 0, 0, 0, 0, 0]), 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array([1, 0, 0, 0, 1, 0, 0, 0]), 4));
    const mesh = new THREE.SkinnedMesh(geo, new THREE.MeshBasicMaterial());
    mesh.bind(new THREE.Skeleton([upper, lower]));

    const rt = createNeuralCorrectiveRuntime([mesh], new Map([
      ['leftUpperArm', upper],
      ['leftLowerArm', lower],
    ]), cache);
    return { rt, mesh, positions };
  }

  it('shares only bind-pose fields between clones, not refits, motion or upload ranges', () => {
    const cache: NeuralFieldCache = {};
    const a = elbowRig(3, cache);
    const fields = cache.fields;
    expect(fields).toBeDefined();
    a.rt.apply(flexed);
    const b = elbowRig(3, cache);
    expect(cache.fields).toBe(fields);
    const rest = b.positions.slice();
    b.rt.apply(NEUTRAL, 1 / 90);
    expect(b.positions).toEqual(rest);
    b.rt.apply(flexed);
    expect(b.positions).toEqual(a.positions);
    const posA = a.mesh.geometry.attributes.position as THREE.BufferAttribute;
    const posB = b.mesh.geometry.attributes.position as THREE.BufferAttribute;
    expect(posA.updateRanges[0]).not.toBe(posB.updateRanges[0]);
    posA.clearUpdateRanges();
    a.rt.reset();
    a.positions[0] += 0.02;
    a.rt.captureBasePositions();
    b.rt.reset();
    expect(b.positions).toEqual(rest);
  });

  it('keeps each mesh’s sparse offsets, displacements and peak independent', () => {
    const full = elbowRig(0.92);
    const sparse = elbowRig(0.92);
    const empty = elbowRig();
    sparse.positions[1] = 2;
    empty.positions[1] = 2;
    const bones = new Map(full.mesh.skeleton.bones.map((bone) => [bone.name, bone]));
    const cache: NeuralFieldCache = {};
    createNeuralCorrectiveRuntime([full.mesh, sparse.mesh, empty.mesh], bones, cache);
    const [a, b, c] = cache.fields!.map((field) => field.channels[outputIndex('leftElbow')]);
    expect(a!.offsets).toEqual(new Uint32Array([0, 3]));
    expect(a!.deltas.slice(0, 3)).toEqual(new Float32Array(full.rt.channelDisplacement(0, 'leftElbow', 0)));
    expect(b!.offsets).toEqual(new Uint32Array([3]));
    expect(b!.deltas).toEqual(a!.deltas.slice(3));
    expect(b!.peak).toBeLessThan(a!.peak);
    expect(c).toBeUndefined();
  });

  it('blends normalized weights by bone role in different joint orders', () => {
    const { mesh } = elbowRig();
    const { mesh: mixed } = elbowRig();
    const [upper, lower] = mixed.skeleton.bones;
    mixed.bind(new THREE.Skeleton([lower, new THREE.Bone(), upper]));
    mixed.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([0, 1, 2, 1, 1, 1, 1, 1], 4));
    mixed.geometry.setAttribute('skinWeight', new THREE.Uint8BufferAttribute([120, 55, 80, 0, 255, 0, 0, 0], 4, true));
    const rt = createNeuralCorrectiveRuntime([mesh, mixed], new Map([[upper.name, upper], [lower.name, lower]]));
    const [full] = rt.channelDisplacement(0, 'leftElbow', 0);
    expect(full).toBeGreaterThan(0);
    expect(rt.channelDisplacement(1, 'leftElbow', 0)[0]).toBeCloseTo(full * (120 + 0.7 * 80) / 255, 8);
  });

  it('reads each influence once for overlapping elbow and shoulder fields', () => {
    const { mesh, rt: reference } = elbowRig();
    const [upper, lower] = mesh.skeleton.bones;
    const { geometry } = mesh;
    const indices = new THREE.Uint16BufferAttribute([1, 1, 0, 0, 0, 0, 0, 0], 4);
    const weights = new THREE.Uint8BufferAttribute([128, 127, 0, 0, 0, 0, 0, 0], 4, true);
    geometry.setAttribute('skinIndex', indices);
    geometry.setAttribute('skinWeight', weights);
    const indexRead = vi.spyOn(indices, 'getComponent');
    const weightRead = vi.spyOn(weights, 'getComponent');
    const rt = createNeuralCorrectiveRuntime([mesh], new Map([[upper.name, upper], [lower.name, lower]]));
    expect(indexRead).toHaveBeenCalledTimes(8);
    expect(weightRead).toHaveBeenCalledTimes(8);
    for (const output of ['leftElbow', 'leftShoulder']) {
      const full = reference.channelDisplacement(0, output, 0);
      expect(full[0]).toBeGreaterThan(0);
      expect(rt.channelDisplacement(0, output, 0)).toEqual(full);
      expect(rt.channelDisplacement(0, output, 1)).toEqual([0, 0, 0]);
    }
  });

  it('clears rejected weights and emits one offset for mixed roles on the joint axis', () => {
    const { mesh } = elbowRig();
    const [upper, lower] = mesh.skeleton.bones;
    const { geometry } = mesh;
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0.92, 0, 0, 0.92, 0, 0, 2, 0, 0, 0.92, 0,
    ], 3));
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute([
      1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
    ], 3));
    geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute([
      1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 1,
    ], 4));
    geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute([
      0.01, 0, 0, 0, 0.01, 0, 0, 0, 1, 0, 0, 0, 0.25, 0.25, 0.25, 0.25,
    ], 4));
    const cache: NeuralFieldCache = {};
    const rt = createNeuralCorrectiveRuntime([mesh], new Map([[upper.name, upper], [lower.name, lower]]), cache);
    const elbow = cache.fields![0].channels[outputIndex('leftElbow')]!;
    expect(elbow.offsets).toEqual(new Uint32Array([9]));
    expect(rt.channelDisplacement(0, 'leftElbow', 3)).toEqual([Math.fround(0.016 * (0.5 + 0.5 * 0.7)), 0, 0]);
  });

  it('derives a separate radial direction for each joint when normals are absent', () => {
    const { mesh } = elbowRig();
    const [upper, lower] = mesh.skeleton.bones;
    const chest = new THREE.Bone();
    chest.name = 'chest';
    chest.position.set(0, 0.92, 0);
    const spine = new THREE.Bone();
    spine.name = 'spine';
    const top = new THREE.Bone();
    top.name = 'upperChest';
    top.position.set(1, 0, 0);
    mesh.bind(new THREE.Skeleton([chest, lower]));
    mesh.geometry.deleteAttribute('normal');
    mesh.geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(new Uint16Array(8), 4));
    const bones = new Map([upper, lower, chest, spine, top].map((b) => [b.name, b]));
    const rt = createNeuralCorrectiveRuntime([mesh], bones);
    const shoulder = rt.channelDisplacement(0, 'leftShoulder', 0);
    const breath = rt.channelDisplacement(0, 'chestBreath', 0);
    expect(shoulder[0]).toBeGreaterThan(0);
    expect(shoulder[1]).toBeCloseTo(0, 8);
    expect(breath[0]).toBeCloseTo(0, 8);
    expect(breath[1]).toBeGreaterThan(0);
  });

  it('builds localized elbow displacement on a skinned test mesh', () => {
    const { rt, positions } = elbowRig();
    const near = rt.channelDisplacement(0, 'leftElbow', 0);
    const far = rt.channelDisplacement(0, 'leftElbow', 1);
    expect(Math.hypot(...near)).toBeGreaterThan(0.004);
    expect(Math.hypot(...far)).toBeLessThan(0.0005);

    const originalX = positions[0];
    const result = rt.apply(flexed);
    expect(result.maxCoefficient).toBeGreaterThan(0.3);
    expect(result.maxDisplacement).toBeGreaterThan(0.001);
    const coefficients = inferNeuralCorrectives(flexed);
    for (let vertex = 0; vertex < 2; vertex++) {
      const dx = NEURAL_OUTPUT_NAMES.reduce((sum, name, c) =>
        sum + rt.channelDisplacement(0, name, vertex)[0] * coefficients[c], 0);
      expect(positions[vertex * 3]).toBeCloseTo(originalX + dx, 7);
    }
    rt.reset();
    expect(positions[0]).toBe(originalX);
  });

  it('uploads the return to rest and refitted vertices outside the corrective range', () => {
    const { rt, mesh, positions } = elbowRig(3);
    const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    rt.apply(flexed);
    const elbow = [{ start: 0, count: 3 }];
    expect(pos.updateRanges).toEqual(elbow);
    pos.clearUpdateRanges();
    rt.apply(NEUTRAL);
    expect(pos.updateRanges).toEqual(elbow);
    rt.reset();
    positions[4] += 0.01;
    rt.captureBasePositions();
    rt.apply(flexed);
    expect(pos.updateRanges).toEqual([{ start: 0, count: positions.length }]);
    pos.clearUpdateRanges();
    rt.apply(flexed);
    expect(pos.updateRanges).toEqual(elbow);
  });

  it('lags, rebounds and settles at the learned equilibrium independently of the step rate', () => {
    const { rt, positions } = elbowRig();
    const rest = positions[0];
    rt.apply(flexed);
    const equilibrium = positions[0];
    const sample = (hz: number, frames: number) => {
      rt.apply(NEUTRAL);
      for (let i = 0; i < frames; i++) rt.apply(flexed, 1 / hz);
      return positions[0];
    };
    const early = sample(30, 1);
    expect(early).toBeGreaterThan(rest);
    expect(early).toBeLessThan(equilibrium);
    for (const hz of [60, 90, 120]) expect(sample(hz, hz / 30)).toBeCloseTo(early, 7);
    expect(sample(90, 9)).toBeGreaterThan(equilibrium);
    expect(sample(90, 90)).toBeCloseTo(equilibrium, 7);
  });

  it('discards stale velocity on a seek, pause or recalibration and restores hidden meshes', () => {
    const { rt, mesh, positions } = elbowRig();
    const rest = positions.slice();
    for (const dt of [-1, 0.5, NaN]) {
      rt.apply(NEUTRAL);
      rt.apply(flexed, 1 / 60);
      rt.apply(NEUTRAL, dt);
      rt.apply(NEUTRAL, 1 / 60);
      expect(positions).toEqual(rest);
    }
    rt.apply(flexed);
    mesh.visible = false;
    expect(rt.apply(NEUTRAL).updatedVertices).toBe(0);
    expect(positions[0]).toBeGreaterThan(rest[0]);
    mesh.visible = true;
    expect(rt.apply(NEUTRAL, 1 / 60).updatedVertices).toBe(2);
    expect(positions).toEqual(rest);
    expect(rt.apply(NEUTRAL, 1 / 60).updatedVertices).toBe(0);
    rt.apply(flexed, 1 / 60);
    rt.reset();
    positions[0] += 0.01;
    const fitted = positions.slice();
    rt.captureBasePositions();
    rt.apply(NEUTRAL, 1 / 60);
    expect(positions).toEqual(fitted);
  });
});

// Live-rig integration. DOM/canvas/fetch stubs mirror wardrobe.test.ts.
const canvasStub = { width: 0, height: 0, style: {}, getContext: () => ctxStub };
const ctxStub: unknown = new Proxy(function () {}, {
  get: (_t, prop) => (prop === 'canvas' ? canvasStub : ctxStub),
  set: () => true,
  apply: () => ctxStub,
});
(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => (tag === 'canvas' ? canvasStub : {}),
};
vi.stubEnv('BASE_URL', 'http://test.invalid/');
(globalThis as { ProgressEvent?: unknown }).ProgressEvent ??= class extends Event {
  lengthComputable = false;
  loaded = 0;
  total = 0;
};
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const m = /\/models\/(.+)$/.exec(url);
  if (!m) return realFetch(input);
  const dir = process.env.BENCH_NEURAL === 'dist' ? 'dist' : 'public';
  const buf = readFileSync(new URL(`../${dir}/models/${m[1]}`, import.meta.url));
  return new Response(buf, { status: 200 });
}) as typeof fetch;

const { buildAvatar } = await import('../src/avatar');
const { applyOutfit } = await import('../src/items');

describe('live avatar neural corrective integration', { timeout: 30000 }, () => {
  it.runIf(process.env.BENCH_NEURAL)('measures avatar preparation and tick cost without rendering', async () => {
    const median = (times: number[]) => times.sort((a, b) => a - b)[Math.floor(times.length / 2)];
    for (const figure of ['a', 'b'] as const) {
      const firstLoad = performance.now();
      const rig = buildAvatar(DEFAULT_OUTFIT.character, figure);
      applyOutfit(rig, { ...DEFAULT_OUTFIT, outerStyle: 'jacket' });
      await rig.ready;
      console.log(figure, 'first load ms', performance.now() - firstLoad);
      const times: number[] = [];
      for (let i = 0; i < 8; i++) {
        const start = performance.now();
        for (let j = 0; j < 240; j++) {
          if (j % 60 === 0) rig.applyPose(j % 120 === 0 ? 'peace' : 'stand');
          rig.tick((i * 240 + j) / 90);
        }
        if (i > 0) times.push((performance.now() - start) / 240);
      }
      console.log(figure, 'median ms/tick', median(times));
      const remounts: number[] = [];
      const edits: number[] = [];
      for (let i = 0; i < 7; i++) {
        const start = performance.now();
        const next = buildAvatar(DEFAULT_OUTFIT.character, figure);
        applyOutfit(next, { ...DEFAULT_OUTFIT, outerStyle: 'jacket' });
        await next.ready;
        const mounted = performance.now();
        remounts.push(mounted - start);
        for (let j = 0; j < 20; j++) next.setCharacter({ ...DEFAULT_CHARACTER, build: 1 + j / 100 });
        edits.push((performance.now() - mounted) / 20);
      }
      console.log(figure, 'median ms/remount', median(remounts), 'ms/edit', median(edits));
    }
  });

  it('reuses fields only for the same figure and skips the solver on static exports', async () => {
    const neural = await import('../src/neuralcorrective');
    const create = vi.spyOn(neural, 'createNeuralCorrectiveRuntime');
    try {
      const rig = buildAvatar(DEFAULT_CHARACTER, 'a');
      applyOutfit(rig, { ...DEFAULT_OUTFIT, topStyle: 'dressLong', pose: 'cheer' });
      await rig.ready;
      const fields = create.mock.calls[0][2]?.fields;
      expect(fields).toBeDefined();
      rig.tick(0);
      await rig.setBody('b', 'standard');
      expect(create.mock.calls[1][2]?.fields).not.toBe(fields);
      const exported = buildAvatar(DEFAULT_CHARACTER, 'a', 'standard', false);
      await exported.ready;
      expect(create).toHaveBeenCalledTimes(2);
      await rig.setBody('a', 'standard');
      expect(create.mock.calls[2][2]?.fields).toBe(fields);
    } finally {
      create.mockRestore();
    }
  });

  it.each(['a', 'b'] as const)('keeps sparse uploads in sync across skipped draws and refits on %s', async (figure) => {
    const rig = buildAvatar(DEFAULT_OUTFIT.character, figure);
    applyOutfit(rig, { ...DEFAULT_OUTFIT, outerStyle: 'jacket' });
    await rig.ready;
    const buffers = new Map<THREE.BufferAttribute, Float32Array>();
    rig.root.traverseVisible((mesh) => {
      if (!(mesh instanceof THREE.SkinnedMesh)) return;
      const pos = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
      buffers.set(pos, new Float32Array(pos.array));
      pos.clearUpdateRanges();
    });
    rig.applyPose('peace');
    for (let frame = 1; frame <= 60; frame++) {
      if (frame === 25) rig.setCharacter({ ...DEFAULT_CHARACTER, build: 1.15 });
      if (frame === 30) rig.applyPose('stand');
      rig.tick(frame / 90);
      if (frame % 5 !== 0) continue;
      let sent = 0;
      let full = 0;
      let calls = 0;
      for (const [pos, gpu] of buffers) {
        if (pos.updateRanges.length) full += gpu.length;
        for (const { start, count } of pos.updateRanges) {
          gpu.set(pos.array.subarray(start, start + count), start);
          sent += count;
          calls++;
        }
        pos.clearUpdateRanges();
        expect(gpu.every((value, i) => value === pos.array[i])).toBe(true);
      }
      expect(sent).toBeGreaterThan(0);
      if (frame === 25) expect(sent).toBe(full);
      else expect(sent).toBeLessThan(full * 0.75);
      expect(calls).toBeLessThanOrEqual(6);
    }
  });

  it.each(['a', 'b'] as const)('advances garment motion with elapsed time on mannequin %s', async (figure) => {
    const rig = buildAvatar(DEFAULT_OUTFIT.character, figure);
    applyOutfit(rig, DEFAULT_OUTFIT);
    await rig.ready;
    rig.tick(0);
    const tee = rig.root.getObjectByName('G_tee') as THREE.SkinnedMesh;
    const positions = tee.geometry.getAttribute('position').array;
    const rest = positions.slice();
    rig.applyPose('cheer');
    rig.tick(0);
    expect(positions).toEqual(rest);
    rig.tick(1 / 90);
    expect(positions.some((value, i) => Math.abs(value - rest[i]) > 1e-6)).toBe(true);
    expect(positions.every(Number.isFinite)).toBe(true);
  });

  it('rewrites bind-pose positions near the posed elbow without moving distant head vertices', async () => {
    const outfit: Outfit = {
      ...DEFAULT_OUTFIT,
      pose: 'peace',
      character: { ...DEFAULT_CHARACTER },
    };
    const rig = buildAvatar(outfit.character);
    applyOutfit(rig, outfit);
    await rig.ready;
    rig.tick(0);

    const body = rig.root.getObjectByName('GEO-body_female_realistic') as THREE.SkinnedMesh;
    expect(body?.isSkinnedMesh).toBe(true);
    const pos = body.geometry.getAttribute('position') as THREE.BufferAttribute;
    const before = new Float32Array(pos.array as Float32Array);

    // Peace raises the right arm and bends the right elbow. Ease most of the way there.
    for (let i = 1; i <= 50; i++) rig.tick(i / 60);

    let elbowMax = 0;
    let headMax = 0;
    for (let i = 0; i < pos.count; i++) {
      const dx = pos.getX(i) - before[i * 3];
      const dy = pos.getY(i) - before[i * 3 + 1];
      const dz = pos.getZ(i) - before[i * 3 + 2];
      const d = Math.hypot(dx, dy, dz);
      const x = before[i * 3];
      const y = before[i * 3 + 1];
      const z = before[i * 3 + 2];
      if (x < -0.12 && x > -0.42 && y > 0.75 && y < 1.25) elbowMax = Math.max(elbowMax, d);
      if (y > 1.42 && Math.abs(x) < 0.12 && z > -0.02) headMax = Math.max(headMax, d);
    }
    expect(elbowMax).toBeGreaterThan(0.001);
    expect(headMax).toBeLessThan(elbowMax * 0.2);
  });


  it('does not bake corrective displacement into the baseline when the character is refreshed', async () => {
    const rig = buildAvatar(DEFAULT_OUTFIT.character);
    applyOutfit(rig, DEFAULT_OUTFIT);
    await rig.ready;
    const body = rig.root.getObjectByName('GEO-body_female_realistic') as THREE.SkinnedMesh;
    const pos = body.geometry.getAttribute('position') as THREE.BufferAttribute;

    const runDeterministicSequence = () => {
      rig.setCharacter(DEFAULT_OUTFIT.character);
      for (let i = 1; i <= 40; i++) rig.tick(i / 60);
      return new Float32Array(pos.array as Float32Array);
    };

    const first = runDeterministicSequence();
    const second = runDeterministicSequence();
    let maxDrift = 0;
    for (let i = 0; i < first.length; i++) maxDrift = Math.max(maxDrift, Math.abs(first[i] - second[i]));
    expect(maxDrift).toBeLessThan(1e-5);
  });

  it('breathing produces a small signed chest correction while preserving finite positions', async () => {
    const rig = buildAvatar(DEFAULT_OUTFIT.character);
    applyOutfit(rig, DEFAULT_OUTFIT);
    await rig.ready;
    rig.tick(0);
    const body = rig.root.getObjectByName('GEO-body_female_realistic') as THREE.SkinnedMesh;
    const pos = body.geometry.getAttribute('position') as THREE.BufferAttribute;
    const before = new Float32Array(pos.array as Float32Array);

    rig.tick(Math.PI / 3.2); // breath = sin(pi/2) = 1
    let chestMax = 0;
    let finite = true;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (!Number.isFinite(x + y + z)) finite = false;
      const d = Math.hypot(x - before[i * 3], y - before[i * 3 + 1], z - before[i * 3 + 2]);
      if (y > 1.05 && y < 1.32 && Math.abs(x) < 0.22) chestMax = Math.max(chestMax, d);
    }
    expect(finite).toBe(true);
    expect(chestMax).toBeGreaterThan(0.0002);
    expect(chestMax).toBeLessThan(0.006);
  });
});
