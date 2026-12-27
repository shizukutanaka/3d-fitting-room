import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CHARACTER } from '../src/character';
import { parseGlb } from '../src/glb';
import { DEFAULT_OUTFIT, type Outfit } from '../src/outfit';
import {
  buildSpringBoneSpec,
  buildVrmcSpringBoneExtension,
  createSpringBoneRuntime,
  reweightHemVertices,
  type Vec3Tuple,
} from '../src/springbone';

// Stub DOM canvas + model fetch so exportVrm/exportGlb run against the
// real mannequin GLB in Node (same harness as tests/wardrobe.test.ts).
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
  const buf = readFileSync(new URL(`../public/models/${m[1]}`, import.meta.url));
  return new Response(buf, { status: 200 });
}) as typeof fetch;

const { bakedNormals, exportGlb, exportVrm } = await import('../src/export3d');
const { buildAvatar } = await import('../src/avatar');
const { applyOutfit } = await import('../src/items');
const { FrameSkin, renderAvatarFrame } = await import('../src/scene');

const SAMPLE_BONES: Record<string, Vec3Tuple> = {
  hips: [0, 0.92, 0],
  upperChest: [0, 1.32, 0],
  head: [0, 1.56, 0],
  leftUpperLeg: [0.09, 0.88, 0],
  leftLowerLeg: [0.09, 0.48, 0],
  leftFoot: [0.09, 0.08, 0],
  rightUpperLeg: [-0.09, 0.88, 0],
  rightLowerLeg: [-0.09, 0.48, 0],
  rightFoot: [-0.09, 0.08, 0],
};

describe('VRMC_springBone spec builder', () => {
  it('returns an empty spec when no flowing hem is present (no unskinned hair ghost bones)', () => {
    const spec = buildSpringBoneSpec({
      flowingHem: null,
      bones: SAMPLE_BONES,
      height: 1.7,
    });
    expect(spec.chains).toHaveLength(0);
    expect(spec.colliders).toHaveLength(0);
    expect(spec.colliderGroups).toHaveLength(0);
  });

  it('adds 4 radial hem chains and leg colliders when a flowing hem is present', () => {
    const spec = buildSpringBoneSpec({
      flowingHem: { topY: 0.92, bottomY: 0.2, radiusX: 0.16, radiusZ: 0.14 },
      bones: SAMPLE_BONES,
      height: 1.7,
    });
    expect(spec.chains.map((c) => c.name)).toEqual(['hemFront', 'hemBack', 'hemLeft', 'hemRight']);
    for (const c of spec.chains) {
      expect(c.parentBone).toBe('hips');
      expect(c.joints).toHaveLength(3);
      expect(c.colliderGroups).toContain('legs');
    }
    expect(spec.colliders.length).toBe(5);
  });

  it('reweightHemVertices shifts lower hem vertices to spring joints while keeping weights normalized', () => {
    const spec = buildSpringBoneSpec({
      flowingHem: { topY: 0.9, bottomY: 0.3, radiusX: 0.15, radiusZ: 0.14 },
      bones: SAMPLE_BONES,
      height: 1.7,
    });
    const hemChains = spec.chains;
    const idxMap = new Map<string, number>([['hips', 0]]);
    let next = 1;
    for (const c of hemChains) for (const j of c.joints) idxMap.set(j.name, next++);

    // Two vertices: one above waist (untouched), one at front hem bottom (reweighted).
    const positions = new Float32Array([
      0, 1.0, 0.15,
      0, 0.3, 0.18,
    ]);
    const skinJoints = new Uint8Array([0, 0, 0, 0, 0, 0, 0, 0]);
    const skinWeights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0]);

    reweightHemVertices(positions, skinJoints, skinWeights, hemChains, idxMap, 0, 0);

    // Waist vertex untouched
    expect(skinJoints[0]).toBe(0);
    expect(skinWeights[0]).toBeCloseTo(1, 5);
    // Front hem bottom vertex has weight on hemFront_1
    const front1 = idxMap.get('hemFront_1')!;
    const slots = [0, 1, 2, 3].map((k) => ({ j: skinJoints[4 + k], w: skinWeights[4 + k] }));
    const springSlot = slots.find((s) => s.j === front1);
    expect(springSlot).toBeDefined();
    expect(springSlot!.w).toBeGreaterThan(0.5);
    const total = slots.reduce((acc, s) => acc + s.w, 0);
    expect(total).toBeCloseTo(1, 5);
  });

  it('fails loudly if a referenced bone node is missing', () => {
    const spec = buildSpringBoneSpec({
      flowingHem: { topY: 0.92, bottomY: 0.2, radiusX: 0.16, radiusZ: 0.14 },
      bones: SAMPLE_BONES,
      height: 1.7,
    });
    expect(() => buildVrmcSpringBoneExtension(spec, new Map())).toThrow(/missing node/);
  });
});

describe('GLB and VRM baked normals', () => {
  it.each(['uint16', 'uint32', 'unindexed'])('matches Three.js bytes for %s triangles', (kind) => {
    const positions = new Float32Array([
      0, 0, 0, 1, 0, 0, 0, 1, 0,
      0.71, -0.13, 1.3, -0.02, 0.9, 0.4, 0.1, -2.1, -0.8,
      1, 0, 0, 1, 0, 0, 1, 0, 0,
    ]);
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    if (kind !== 'unindexed') {
      // Unequal areas at shared vertices, a degenerate face and unused vertices.
      const Index = kind === 'uint16' ? Uint16Array : Uint32Array;
      geometry.setIndex(new THREE.BufferAttribute(new Index([0, 1, 2, 2, 1, 3, 2, 3, 4, 2, 4, 5, 2, 2, 5]), 1));
    }
    geometry.computeVertexNormals();
    const expected = geometry.getAttribute('normal').array;
    const actual = bakedNormals(positions, geometry.index);
    expect(new Uint8Array(actual.buffer)).toEqual(new Uint8Array(expected.buffer));
  });
});

describe('VRM export VRMC_springBone integration', { timeout: 60000 }, () => {
  it('bakes layered hems only once and matches Three.js skinning byte for byte', async () => {
    const avatar = await import('../src/avatar');
    const outfit: Outfit = { ...DEFAULT_OUTFIT, topStyle: 'dressLong', outerStyle: 'coat' };
    const sample = avatar.createPoseSampler();
    const sampled: string[] = [];
    const sampler = vi.spyOn(avatar, 'createPoseSampler').mockReturnValue((mesh, frame, visit) => {
      sampled.push(mesh.name);
      sample(mesh, frame, visit);
    });
    try {
      const actual = await exportVrm(outfit, 'b', 'long');
      expect(sampled.filter((name) => name === 'G_dressLong')).toHaveLength(1);
      expect(sampled.filter((name) => name === 'G_coat')).toHaveLength(1);
      sampler.mockReturnValue((mesh, frame, visit) => {
        const v = new THREE.Vector3();
        for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
          visit(mesh.getVertexPosition(i, v).applyMatrix4(frame), i);
        }
      });
      const reference = await exportVrm(outfit, 'b', 'long');
      expect(Buffer.from(actual.bytes).equals(reference.bytes)).toBe(true);
    } finally {
      sampler.mockRestore();
    }
  });

  it('writes VRMC_springBone with hem springs and reweighted skirt mesh', async () => {
    const outfit: Outfit = {
      ...DEFAULT_OUTFIT,
      topStyle: 'tee',
      bottomStyle: 'skirtLong',
      outerStyle: 'none',
      character: { ...DEFAULT_CHARACTER },
    };
    const { bytes } = await exportVrm(outfit, 'a', 'standard');
    const parsed = parseGlb(bytes)!;
    expect(parsed).not.toBeNull();
    const json = parsed.json as any;

    expect(json.extensionsUsed).toContain('VRMC_vrm');
    expect(json.extensionsUsed).toContain('VRMC_springBone');
    const sb = json.extensions.VRMC_springBone;
    expect(sb.specVersion).toBe('1.0');
    expect(sb.colliders.length).toBeGreaterThan(0);
    expect(sb.colliderGroups.length).toBeGreaterThan(0);

    const springNames: string[] = sb.springs.map((s: any) => s.name);
    expect(springNames).toEqual(['hemFront', 'hemBack', 'hemLeft', 'hemRight']);

    // Every spring joint node must exist in skin.joints and form a parent-child chain.
    const skinJointSet = new Set<number>(json.skins[0].joints);
    for (const spring of sb.springs) {
      expect(spring.joints.length).toBeGreaterThanOrEqual(2);
      for (let i = 0; i < spring.joints.length; i++) {
        const nodeIdx: number = spring.joints[i].node;
        expect(skinJointSet.has(nodeIdx)).toBe(true);
        if (i + 1 < spring.joints.length) {
          const nextIdx: number = spring.joints[i + 1].node;
          expect(json.nodes[nodeIdx].children).toContain(nextIdx);
        }
      }
    }

    // Skirt mesh must reference at least one hem spring joint in JOINTS_0.
    const skirtMesh = json.meshes.find((m: any) => m.name === 'G_skirtLong');
    expect(skirtMesh).toBeDefined();
    const prim = skirtMesh.primitives[0];
    const jointsAcc = json.accessors[prim.attributes.JOINTS_0];
    const jView = json.bufferViews[jointsAcc.bufferView];
    const jData = new Uint8Array(
      parsed.bin.buffer,
      parsed.bin.byteOffset + jView.byteOffset,
      jointsAcc.count * 4,
    );
    const hemJointIndices = new Set<number>();
    for (const spring of sb.springs) {
      if (spring.name.startsWith('hem')) {
        for (const j of spring.joints) hemJointIndices.add(j.node);
      }
    }
    let weightedToHem = 0;
    for (let i = 0; i < jData.length; i++) {
      if (hemJointIndices.has(jData[i])) weightedToHem++;
    }
    expect(weightedToHem).toBeGreaterThan(0);
  });

  it('omits VRMC_springBone when wearing non-flowing bottoms and in plain GLB', async () => {
    const outfit: Outfit = {
      ...DEFAULT_OUTFIT,
      topStyle: 'tee',
      bottomStyle: 'pants',
      outerStyle: 'none',
    };
    const vrm = parseGlb((await exportVrm(outfit, 'a', 'standard')).bytes)!.json as any;
    expect(vrm.extensionsUsed).toContain('VRMC_vrm');
    expect(vrm.extensionsUsed).not.toContain('VRMC_springBone');
    expect(vrm.extensions?.VRMC_springBone).toBeUndefined();
    expect(vrm.skins[0].joints).toHaveLength(22);

    const glb = parseGlb((await exportGlb(outfit, 'a', 'standard')).bytes)!.json as any;
    expect(glb.extensions?.VRMC_springBone).toBeUndefined();
    expect(glb.skins[0].joints).toHaveLength(22);
  });
});

describe('shared avatar frame', { timeout: 60000 }, () => {
  it.each(['a', 'b'] as const)('shares the player, avatar and bone texture across shadow and mirror passes on %s', async (figure) => {
    const scene = new THREE.Scene();
    const player = new THREE.Group();
    const camera = new THREE.PerspectiveCamera();
    player.add(camera);
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    scene.add(player, rig.root);
    applyOutfit(rig, { ...DEFAULT_OUTFIT, bottomStyle: 'skirtLong' });
    await rig.ready;
    const tip = rig.root.getObjectByName('hemFront_tip')!;
    const shadowTip = new THREE.Matrix4();
    const update = vi.spyOn(rig.root, 'updateMatrixWorld');
    const skeleton = (rig.root.getObjectByName('G_tee') as THREE.SkinnedMesh).skeleton;
    skeleton.computeBoneTexture();
    const texture = skeleton.boneTexture!;
    const unused = new THREE.Skeleton();
    const unusedUpdate = vi.spyOn(unused, 'update');
    const casterSkins = [new FrameSkin(skeleton), new FrameSkin(unused)];
    const checkShadowCasters = vi.fn(() => shadowTip.copy(tip.matrixWorld));
    const render = vi.fn(() => {
      if (scene.matrixWorldAutoUpdate) scene.updateMatrixWorld();
      expect(camera.matrixWorld.elements[12]).toBe(player.position.x);
      expect(tip.matrixWorld.equals(shadowTip)).toBe(true);
      const version = texture.version;
      for (let pass = 0; pass < 3; pass++) {
        skeleton.update();
        expect(texture.version).toBe(version + 1);
      }
    });
    const stage = { scene, camera, checkShadowCasters, casterSkins, renderer: { render } };
    const gaze = new THREE.Vector3(0, 1.5, 2);
    const start = tip.matrixWorld.clone();
    for (let frame = 0; frame < 10; frame++) {
      rig.root.rotation.y += 0.1;
      player.position.x += 0.2;
      renderAvatarFrame(stage, rig, frame / 90, gaze);
      expect(scene.matrixWorldAutoUpdate).toBe(true);
    }
    expect(update).toHaveBeenCalledTimes(10);
    expect(checkShadowCasters).toHaveBeenCalledTimes(10);
    expect(render).toHaveBeenCalledTimes(10);
    expect(unusedUpdate).not.toHaveBeenCalled();
    const version = texture.version;
    skeleton.update();
    expect(texture.version).toBe(version + 1);
    expect(shadowTip.equals(start)).toBe(false);
    expect(rig.springState().maxDeflectionRad).toBeGreaterThan(0.02);
  });

  it('restores automatic updates for later captures even if rendering fails', async () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const rig = buildAvatar(DEFAULT_CHARACTER);
    scene.add(rig.root);
    applyOutfit(rig, { ...DEFAULT_OUTFIT, bottomStyle: 'pants' });
    await rig.ready;
    const skeleton = (rig.root.getObjectByName('G_tee') as THREE.SkinnedMesh).skeleton;
    const update = vi.spyOn(skeleton, 'update');
    const renderer = {
      render() {
        skeleton.update();
        throw new Error('draw failed');
      },
    };
    const stage = { scene, camera, renderer, checkShadowCasters: vi.fn(), casterSkins: [new FrameSkin(skeleton)] };
    expect(() => renderAvatarFrame(stage, rig, 0, camera.position)).toThrow('draw failed');
    expect(scene.matrixWorldAutoUpdate).toBe(true);
    expect(skeleton.update).toBe(update);
    skeleton.update();
    expect(update).toHaveBeenCalledTimes(2);
    expect(rig.springState().segments).toBe(0);
  });
});

describe('in-app Verlet spring secondary motion (backlog #16)', { timeout: 60000 }, () => {
  it('shares a moving capsule across chains and refreshes its pose and scale each step', () => {
    const hips = new THREE.Bone();
    const leg = new THREE.Bone();
    const spec = buildSpringBoneSpec({
      flowingHem: { topY: 0.92, bottomY: 0.32, radiusX: 0.16, radiusZ: 0.14 },
      bones: SAMPLE_BONES,
      height: 1.7,
    });
    // A horizontal capsule spanning the left and right mid-hem joints
    // once rotated and scaled. Neither endpoint touches the cloth.
    spec.colliders = [{
      id: 'leg', bone: 'leftUpperLeg',
      shape: { capsule: { offset: [0, -0.2, 0], tail: [0, 0.2, 0], radius: 0.03 } },
    }];
    spec.colliderGroups = [{ name: 'legs', colliderIds: ['leg'] }];
    const rt = createSpringBoneRuntime(spec, new Map([['hips', hips], ['leftUpperLeg', leg]]));
    const left = rt.bones.get('hemLeft_1')!;
    const right = rt.bones.get('hemRight_1')!;
    const z = (bone: THREE.Bone) => bone.matrixWorld.elements[14];
    rt.step(0);
    const transform = vi.spyOn(leg.matrixWorld, 'decompose');
    rt.step(0.016);
    expect(z(left)).toBeCloseTo(0);
    expect(z(right)).toBeCloseTo(0);
    expect(transform).toHaveBeenCalledTimes(1);

    leg.rotation.z = Math.PI / 2;
    leg.position.set(0, -0.3, -0.07);
    leg.scale.setScalar(2);
    leg.updateMatrixWorld(true);
    rt.step(0.016);
    expect(z(left)).toBeGreaterThan(0.03);
    expect(z(right)).toBeCloseTo(z(left), 8);
    expect(transform).toHaveBeenCalledTimes(2);
    rt.step(0);
    expect(transform).toHaveBeenCalledTimes(2);
  });

  it('deflects under parent motion, respects colliders, and settles back to rest', () => {
    const root = new THREE.Group();
    const bones = new Map<string, THREE.Bone>();
    for (const [name, pos] of Object.entries(SAMPLE_BONES)) {
      const b = new THREE.Bone();
      b.name = name;
      b.position.set(...pos);
      root.add(b);
      bones.set(name, b);
    }
    root.updateMatrixWorld(true);

    const spec = buildSpringBoneSpec({
      flowingHem: { topY: 0.92, bottomY: 0.25, radiusX: 0.16, radiusZ: 0.14 },
      bones: SAMPLE_BONES,
      height: 1.7,
    });
    const rt = createSpringBoneRuntime(spec, bones);
    expect(rt.segmentCount).toBeGreaterThan(0);

    // First step initializes rest tails with zero deflection.
    rt.step(0.016);
    expect(rt.maxDeflectionRad()).toBeCloseTo(0, 5);

    // Sudden lateral movement triggers Verlet inertia deflection.
    root.position.x = 0.2;
    root.updateMatrixWorld(true);
    rt.step(0.016);
    const peak = rt.maxDeflectionRad();
    expect(peak).toBeGreaterThan(0.05);
    expect(Number.isFinite(peak)).toBe(true);

    // Holding still lets stiffness + drag damp the swing down.
    for (let i = 0; i < 120; i++) rt.step(0.016);
    expect(rt.maxDeflectionRad()).toBeLessThan(peak);

    // Reset snaps back cleanly to zero.
    rt.reset();
    expect(rt.maxDeflectionRad()).toBeCloseTo(0, 5);
  });

  it.each(['a', 'b'] as const)('pauses unworn hems and resumes at the current pose on %s', async (figure) => {
    const pants: Outfit = { ...DEFAULT_OUTFIT, bottomStyle: 'pants', outerStyle: 'jacket' };
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    applyOutfit(rig, pants);
    await rig.ready;
    const tip = rig.root.getObjectByName('hemFront_tip')!;
    const hip = rig.root.getObjectByName('hips')!;
    const idle = { segments: 0, maxDeflectionRad: 0 };
    let frame = 0;
    const turn = () => {
      rig.root.rotation.y += 0.12;
      rig.tick(frame++ / 90);
      rig.root.updateMatrixWorld(true);
    };
    const checkPaused = () => {
      const frozen = tip.matrixWorld.clone();
      const body = hip.matrixWorld.clone();
      for (let i = 0; i < 10; i++) turn();
      expect(rig.springState()).toEqual(idle);
      expect(tip.matrixWorld.equals(frozen)).toBe(true);
      expect(hip.matrixWorld.equals(body)).toBe(false);
    };
    checkPaused();
    for (const worn of [
      { ...pants, bottomStyle: 'skirtLong' },
      { ...pants, outerStyle: 'cardigan' },
      { ...pants, topStyle: 'dress' },
    ] as const) {
      applyOutfit(rig, worn);
      expect(rig.springState().segments).toBeGreaterThan(0);
      expect(rig.springState().maxDeflectionRad).toBeCloseTo(0, 5);
      rig.tick(frame++ / 90);
      expect(rig.springState().maxDeflectionRad).toBeLessThan(0.05);
      const rest = tip.matrixWorld.clone();
      for (let i = 0; i < 10; i++) turn();
      expect(tip.matrixWorld.equals(rest)).toBe(false);
      expect(rig.springState().maxDeflectionRad).toBeGreaterThan(0.02);
      applyOutfit(rig, pants);
      rig.setCharacter({ ...DEFAULT_CHARACTER, height: 1.9 });
      checkPaused();
    }
  });

  it('drives flowing garment hem vertices in the live AvatarRig during tick()', async () => {
    const outfit: Outfit = {
      ...DEFAULT_OUTFIT,
      topStyle: 'tee',
      bottomStyle: 'skirtLong',
      outerStyle: 'none',
      character: { ...DEFAULT_CHARACTER },
    };
    const rig = buildAvatar(outfit.character);
    applyOutfit(rig, outfit);
    await rig.ready;

    expect(rig.springState().segments).toBeGreaterThan(0);

    // Initialize springs at rest, then spin the turntable and tick.
    rig.tick(0);
    const skirt = rig.root.getObjectByName('G_skirtLong') as THREE.SkinnedMesh;
    expect(skirt).toBeDefined();

    // Sample a low hem vertex before and after rapid rotation.
    const posAttr = skirt.geometry.getAttribute('position');
    let lowIdx = 0;
    let minY = Infinity;
    const v = new THREE.Vector3();
    for (let i = 0; i < posAttr.count; i++) {
      const y = posAttr.getY(i);
      if (y < minY) {
        minY = y;
        lowIdx = i;
      }
    }
    skirt.getVertexPosition(lowIdx, v);
    const beforeLocal = v.clone();

    for (let i = 1; i <= 10; i++) {
      rig.root.rotation.y += 0.15;
      rig.tick(i * 0.016);
    }
    expect(rig.springState().maxDeflectionRad).toBeGreaterThan(0.02);

    skirt.getVertexPosition(lowIdx, v);
    expect(v.distanceTo(beforeLocal)).toBeGreaterThan(0.001);
  });
});
