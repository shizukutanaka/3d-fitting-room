import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import {
  BOTTOM_STYLES,
  DEFAULT_OUTFIT,
  OUTER_STYLES,
  TOP_STYLES,
  sanitizeOutfit,
  type Outfit,
} from '../src/outfit';
import { decodeSeed, encodeSeed } from '../src/seed';
import { DEFAULT_CHARACTER } from '../src/character';
import type { ClothInput } from '../src/clothNormals';
import { bakeCoverage } from '../tools/bake-coverage';

function seedFromBytes(prefix: string, bytes: number[]): string {
  return prefix + Buffer.from(bytes).toString('base64url');
}

/** The v4 core (34 bytes) of a seed for the default outfit, as
 *  the older format versions carried it — built by hand so the
 *  compat tests do not depend on the current encoder. */
function v4Core(): number[] {
  const seed = encodeSeed(DEFAULT_OUTFIT);
  const bytes = [...Buffer.from(seed.slice(4), 'base64url')];
  return bytes.slice(0, 34);
}

describe('seed v6 (wardrobe block)', () => {
  it('round-trips outerwear and the new styles exactly', () => {
    const o: Outfit = {
      ...DEFAULT_OUTFIT,
      topStyle: 'dressLong',
      outerStyle: 'cardigan',
      outerColor: '#7a2e3a',
      bottomStyle: 'skirtLong',
      shoeStyle: 'pumps',
      shoeColor: '#c0c6cc',
    };
    const seed = encodeSeed(o);
    expect(seed.startsWith('FR6-')).toBe(true);
    const back = decodeSeed(seed);
    expect(back).not.toBeNull();
    expect(back!.outerStyle).toBe('cardigan');
    expect(back!.outerColor).toBe('#7a2e3a');
    expect(back!.topStyle).toBe('dressLong');
    expect(back!.bottomStyle).toBe('skirtLong');
    expect(back!.shoeColor).toBe('#c0c6cc');
    expect(encodeSeed(back!)).toBe(seed);
  });

  it('a v5 seed (no wardrobe block) loads with no outerwear', () => {
    const core = v4Core();
    core[0] = 5;
    const back = decodeSeed(seedFromBytes('FR5-', [...core, 0]));
    expect(back).not.toBeNull();
    expect(back!.outerStyle).toBe('none');
    expect(back!.name).toBe('');
  });

  it('a v6 seed with a name keeps both the name and the wardrobe', () => {
    const o: Outfit = { ...DEFAULT_OUTFIT, name: 'ミライ', outerStyle: 'coat', outerColor: '#26262b' };
    const back = decodeSeed(encodeSeed(o));
    expect(back!.name).toBe('ミライ');
    expect(back!.outerStyle).toBe('coat');
    expect(back!.outerColor).toBe('#26262b');
  });

  it('structurally broken v6 seeds are rejected whole', () => {
    const core = v4Core();
    core[0] = 6;
    // name length byte disagrees with the payload
    expect(decodeSeed(seedFromBytes('FR6-', [...core, 1, 2, 5, 0x41]))).toBeNull();
    // wardrobe block missing entirely
    expect(decodeSeed(seedFromBytes('FR6-', [...core, 0]))).toBeNull();
    // trailing garbage after a sound name block
    expect(decodeSeed(seedFromBytes('FR6-', [...core, 1, 2, 0, 0]))).toBeNull();
  });

  it('an out-of-range wardrobe byte clamps to the last catalog entry', () => {
    const core = v4Core();
    core[0] = 6;
    const back = decodeSeed(seedFromBytes('FR6-', [...core, 255, 255, 0]));
    expect(back).not.toBeNull();
    expect(OUTER_STYLES).toContain(back!.outerStyle);
    expect(back!.outerStyle).toBe(OUTER_STYLES[OUTER_STYLES.length - 1]);
  });
});

// items.ts/avatar.ts paint procedural textures on a 2D canvas
// (textures.ts). Under node there is no DOM, so a universal
// no-op canvas stands in: every context property reads back as
// the context itself (callable), every write is swallowed. The
// geometry — the thing under test — is pure math and real.
const canvasStub = { width: 0, height: 0, style: {}, getContext: () => ctxStub };
const ctxStub: unknown = new Proxy(function () {}, {
  get: (_t, prop) => (prop === 'canvas' ? canvasStub : ctxStub),
  set: () => true,
  apply: () => ctxStub,
});
(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => (tag === 'canvas' ? canvasStub : {}),
};
const { buildAvatar, coveredByGarments, createPoseSampler, keepGarmentsOutside } = await import('../src/avatar');
const { applyOutfit } = await import('../src/items');

// The mannequin GLBs are real files under public/models; under node
// they are served to GLTFLoader through a fetch stub. Baked maps go
// through the DOM image loader, which node lacks, so they load as null.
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

describe('wardrobe on the skinned mannequin (GLB garments, bone calibration)', { timeout: 60000 }, () => {
  it('fits each point to its own nearest normal and clears the thickest nearby lining', () => {
    const scene = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BufferGeometry());
    body.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.035, 0, 0], 3));
    body.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, -1], 3));
    const jacket = new THREE.Mesh(new THREE.BufferGeometry());
    jacket.name = 'G_jacket';
    // Same 4 cm cell, opposite push directions.
    jacket.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0.001, 0, 0, 0.034, 0, 0], 3));
    const base = new THREE.Mesh(new THREE.BufferGeometry());
    base.name = 'G_base';
    base.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.02, 0, 0, 0.01], 3));
    scene.add(body, jacket, base);
    const fit = keepGarmentsOutside(scene).get('jacket')!;
    expect(fit.restPos[2]).toBeCloseTo(0.031, 6);
    expect(fit.restPos[5]).toBeCloseTo(-0.031, 6);
  });

  it('keeps lining clearance around its original cell when a push crosses the boundary', () => {
    const scene = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BufferGeometry());
    body.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      -0.02, 0, 0, 0.039, 0, 0, 0.086, 0, 0,
    ], 3));
    body.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 1, 0, 0, 0, 1, 0], 3));
    const base = new THREE.Mesh(new THREE.BufferGeometry());
    base.name = 'G_base';
    base.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0.039, 0, 0], 3));
    const jacket = new THREE.Mesh(new THREE.BufferGeometry());
    jacket.name = 'G_jacket';
    jacket.geometry.setAttribute('position', new THREE.Float32BufferAttribute([-0.02, 0, 0, 0.086, 0, 0], 3));
    scene.add(jacket, body, base);
    const fit = keepGarmentsOutside(scene).get('jacket')!;
    expect(base.geometry.getAttribute('position').getX(0)).toBeCloseTo(0.042, 6);
    expect(fit.restPos[1]).toBeCloseTo(0.014, 6);
    expect(fit.restPos[4]).toBeCloseTo(0.011, 6);
  });

  it.each([0, 30])('keeps body and lining neighbours across the grid edge without wrapping (x = %im)', (x) => {
    const scene = new THREE.Group();
    scene.position.x = x;
    const body = new THREE.Mesh(new THREE.BufferGeometry());
    // At the origin z = 0.28 is the edge. An unchecked flat index for
    // the first point would wrap onto the second point in the next row.
    body.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0.01, 0.285, 0, 0.05, -0.275,
    ], 3));
    body.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([1, 0, 0, 1, 0, 0], 3));
    const base = new THREE.Mesh(new THREE.BufferGeometry());
    base.name = 'G_base';
    base.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0.02, 0.01, 0.285], 3));
    const jacket = new THREE.Mesh(new THREE.BufferGeometry());
    jacket.name = 'G_jacket';
    jacket.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0.01, 0.275, 0, 0.05, -0.275,
    ], 3));
    scene.add(body, jacket, base);
    const fit = keepGarmentsOutside(scene).get('jacket')!;
    expect(fit.restPos[0]).toBeCloseTo(0.031, 6);
    expect(fit.restPos[3]).toBeCloseTo(0.011, 6);
  });

  it('resolves successive contacts across body meshes before writing the final position', () => {
    const scene = new THREE.Group();
    const first = new THREE.Mesh(new THREE.BufferGeometry());
    first.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
    first.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([1, 0, 0], 3));
    const next = new THREE.Mesh(new THREE.BufferGeometry());
    next.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0.005, 0, 0], 3));
    next.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0], 3));
    const cloth = new THREE.Mesh(new THREE.BufferGeometry());
    cloth.name = 'G_pants';
    const pos = new THREE.Float32BufferAttribute([-0.001, 0, 0], 3);
    const write = vi.spyOn(pos, 'setXYZ');
    cloth.geometry.setAttribute('position', pos);
    scene.add(first, cloth, next);
    const fit = keepGarmentsOutside(scene).get('pants')!;
    expect(write).toHaveBeenCalledTimes(1);
    expect(fit.restPos).toEqual(new Float32Array([0.005, 0.005, 0]));
    expect(fit.localNormal).toEqual(new Float32Array([0, 1, 0]));
  });

  it('keeps the first normal for equally near vertices across a cell boundary', () => {
    const scene = new THREE.Group();
    const body = new THREE.Mesh(new THREE.BufferGeometry());
    body.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0.01, 0, 0, -0.01, 0, 0], 3));
    body.geometry.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, -1], 3));
    const cloth = new THREE.Mesh(new THREE.BufferGeometry());
    cloth.name = 'G_pants';
    cloth.geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
    scene.add(body, cloth);
    const fit = keepGarmentsOutside(scene).get('pants')!;
    // The negative cell is visited first, despite its higher vertex index.
    expect(fit.restPos[2]).toBeCloseTo(-0.005, 6);
  });

  it('collapses only all-long-edge spikes, preserving short edges and unused vertices', () => {
    const cloth = new THREE.Mesh(new THREE.BufferGeometry());
    cloth.name = 'G_pants';
    cloth.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0.2, 0, -0.01, 0, 0, 0.03, 0, 0, 0.5, 0, 0,
    ], 3));
    cloth.geometry.setIndex([0, 1, 2]);
    const fit = keepGarmentsOutside(cloth).get('pants')!;
    expect(fit.restPos).toEqual(new Float32Array([0.01, 0, 0, -0.01, 0, 0, 0.03, 0, 0, 0.5, 0, 0]));
  });

  it('tests coverage across cell boundaries in both directions without hiding hems or unrelated bones', () => {
    const scene = new THREE.Group();
    const cloth = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4));
    cloth.name = 'G_tee';
    cloth.position.z = 0.065;
    const body = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({ name: 'mannequin' }));
    body.geometry.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 0.045, // ray crosses the 0.06 cell boundary
      0, 0, 0.085, // reverse normal
      0, 0, 0.075, // surface already poking through
      0, 0, 0.025, // beyond reach
      0, 0, 0.045, // different bone
      0.18, 0.18, 0.045, // near an open corner
    ], 3));
    const normals = new THREE.BufferAttribute(new Float32Array(18), 3);
    for (let i = 0; i < normals.count; i++) normals.setZ(i, i === 1 ? -1 : 1);
    body.geometry.setAttribute('normal', normals);
    for (const mesh of [body, cloth]) {
      const count = mesh.geometry.getAttribute('position').count;
      const joints = new THREE.BufferAttribute(new Uint16Array(count * 4), 4);
      const weights = new THREE.BufferAttribute(new Float32Array(count * 4), 4);
      for (let i = 0; i < count; i++) weights.setX(i, 1);
      if (mesh === body) joints.setX(4, 1);
      mesh.geometry.setAttribute('skinIndex', joints);
      mesh.geometry.setAttribute('skinWeight', weights);
      scene.add(mesh);
    }
    expect(coveredByGarments(scene).body.get('tee')).toEqual(new Uint8Array([1, 1, 1, 0, 0, 0]));
  });

  it('only measures the drape when worn, once per loaded or recalibrated figure', async () => {
    const rig = buildAvatar(DEFAULT_CHARACTER);
    const fit = vi.spyOn(rig, 'fit');
    applyOutfit(rig, DEFAULT_OUTFIT);
    await rig.ready;
    rig.setCharacter(DEFAULT_CHARACTER);
    expect(fit).not.toHaveBeenCalled();
    applyOutfit(rig, { ...DEFAULT_OUTFIT, accessory: 'bag', outerStyle: 'jacket' });
    expect(fit).toHaveBeenCalledTimes(1);
    await rig.setBody('b', 'standard');
    expect(fit).toHaveBeenCalledTimes(2);
    expect(rig.bagAnchor.children).toHaveLength(1);
    rig.setCharacter(DEFAULT_CHARACTER);
    expect(fit).toHaveBeenCalledTimes(3);
    applyOutfit(rig, DEFAULT_OUTFIT);
    expect(rig.bagAnchor.children).toHaveLength(0);
    expect(fit).toHaveBeenCalledTimes(3);
  });

  it('fits only the incoming accessory after a combined character and wardrobe change', async () => {
    const rig = buildAvatar(DEFAULT_CHARACTER);
    applyOutfit(rig, { ...DEFAULT_OUTFIT, accessory: 'bag' });
    await rig.ready;
    const fit = vi.spyOn(rig, 'fit');
    const shown = { ...DEFAULT_CHARACTER, height: 1.88 };
    const next = { ...DEFAULT_OUTFIT, accessory: 'scarf', shoeStyle: 'pumps', outerStyle: 'coat' } as const;
    const heels = rig.root.getObjectByName('pump-heels')!;
    const before = rig.head.getWorldPosition(new THREE.Vector3()).y;
    applyOutfit(rig, next, shown);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(rig.head.getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(before);
    expect(rig.bagAnchor.children).toHaveLength(0);
    expect(rig.neckAnchor.children).toHaveLength(1);
    expect(heels.children).toHaveLength(2);
    applyOutfit(rig, { ...next, accessory: 'none' }, shown);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(rig.neckAnchor.children).toHaveLength(0);
    expect(heels.children).toHaveLength(2);
    applyOutfit(rig, DEFAULT_OUTFIT, DEFAULT_CHARACTER);
    expect(heels.children).toHaveLength(0);
    await rig.setBody('b', 'standard');
    expect(fit).toHaveBeenCalledTimes(1);
  });

  it.each(['a', 'b'] as const)('preserves moving cloth and fitted items during colour edits on %s', async (figure) => {
    const outfit: Outfit = {
      ...DEFAULT_OUTFIT, outerStyle: 'jacket', bottomStyle: 'skirtLong', shoeStyle: 'pumps', accessory: 'bag',
    };
    const rig = buildAvatar(outfit.character, figure);
    applyOutfit(rig, outfit);
    await rig.ready;
    for (let i = 0; i < 12; i++) {
      rig.root.rotation.y += 0.12;
      rig.tick(i / 90);
    }
    const spring = rig.springState();
    expect(spring.maxDeflectionRad).toBeGreaterThan(0.02);
    const positions = new Map<THREE.BufferAttribute, number>();
    rig.root.traverse((obj) => {
      if (!(obj instanceof THREE.SkinnedMesh)) return;
      const pos = obj.geometry.getAttribute('position') as THREE.BufferAttribute;
      positions.set(pos, pos.version);
    });
    const heels = rig.root.getObjectByName('pump-heels')!;
    const heel = heels.children[0];
    const bag = rig.bagAnchor.children[0];
    const fit = vi.spyOn(rig, 'fit');
    const edited = { ...outfit, topColor: '#123456', shoeColor: '#abcdef', hat: 'cap', pose: 'peace' } as const;
    applyOutfit(rig, edited, { ...outfit.character });
    expect(rig.topMaterial.color.getHexString()).toBe('123456');
    expect((heel as THREE.Mesh<THREE.BufferGeometry, THREE.MeshPhysicalMaterial>).material.color.getHexString()).toBe('abcdef');
    expect(rig.hatAnchor.children).toHaveLength(1);
    expect(heels.children[0]).toBe(heel);
    expect(rig.bagAnchor.children[0]).toBe(bag);
    expect(fit).not.toHaveBeenCalled();
    expect(rig.springState()).toEqual(spring);
    for (const [pos, version] of positions) expect(pos.version).toBe(version);

    applyOutfit(rig, { ...edited, outerStyle: 'coat' }, { ...outfit.character });
    expect(fit).toHaveBeenCalledTimes(1);
    expect(rig.bagAnchor.children[0]).not.toBe(bag);
  });

  it('refits for a changed display height or accessory even if the saved person is unchanged', async () => {
    const shown = { ...DEFAULT_CHARACTER };
    const outfit = { ...DEFAULT_OUTFIT, accessory: 'bag' } as const;
    const rig = buildAvatar(shown);
    applyOutfit(rig, outfit, shown);
    await rig.ready;
    const before = rig.head.getWorldPosition(new THREE.Vector3()).y;
    const fit = vi.spyOn(rig, 'fit');
    shown.height = 1.92;
    applyOutfit(rig, outfit, shown);
    expect(rig.head.getWorldPosition(new THREE.Vector3()).y).toBeGreaterThan(before);
    expect(fit).toHaveBeenCalledTimes(1);
    applyOutfit(rig, { ...outfit, accessory: 'scarf' }, shown);
    expect(fit).toHaveBeenCalledTimes(2);
    expect(rig.bagAnchor.children).toHaveLength(0);
    expect(rig.neckAnchor.children).toHaveLength(1);
  });

  it.each(['a', 'b'] as const)('matches Three.js skinning for accessory placement on figure %s', async (figure) => {
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    applyOutfit(rig, { ...DEFAULT_OUTFIT, topStyle: 'dressLong', outerStyle: 'jacket', pose: 'peace' });
    await rig.ready;
    rig.root.rotation.y = 0.45;
    for (let i = 0; i < 30; i++) rig.tick(i / 60);
    const fit = rig.fit()!;
    const toRoot = rig.root.matrixWorld.clone().invert();
    const neck = rig.root.getObjectByName('neck')!.getWorldPosition(new THREE.Vector3()).applyMatrix4(toRoot);
    const vertices: THREE.Vector3[] = [];
    const sample = createPoseSampler();
    rig.root.traverseVisible((m) => {
      if (!(m instanceof THREE.SkinnedMesh)) return;
      const transform = toRoot.clone().multiply(m.matrixWorld);
      const count = m.geometry.getAttribute('position').count;
      const offset = vertices.length;
      const original = vi.spyOn(m, 'getVertexPosition');
      sample(m, transform, (p) => vertices.push(p.clone()));
      expect(original).not.toHaveBeenCalled();
      original.mockRestore();
      expect(vertices.length - offset).toBe(count);
      const expected = new THREE.Vector3();
      let maxError = 0;
      for (let i = 0; i < count; i++) {
        const p = vertices[offset + i];
        m.getVertexPosition(i, expected).applyMatrix4(transform);
        maxError = Math.max(maxError, p.distanceTo(expected));
        p.set(Math.fround(p.x), Math.fround(p.y), Math.fround(p.z));
      }
      expect(maxError, m.name).toBe(0);
    });
    const reference = (x: number, y: number) => {
      for (const r of [0.012, 0.024, 0.04]) {
        let z = -Infinity;
        for (const p of vertices) {
          if (Math.abs(p.x - x) <= r && Math.abs(p.y - y) <= r) z = Math.max(z, p.z);
        }
        if (z > neck.z - 0.04) return z;
      }
      return neck.z + 0.06;
    };
    for (const x of [-0.12, -0.05, 0, 0.03, 0.13, 1.28]) {
      for (const y of [fit.neckY, fit.neckY - 0.1, fit.hipsY, fit.hipsY - 0.07]) {
        expect(fit.frontZ(x, y)).toBe(reference(x, y));
      }
    }
  });

  it('keeps nonstandard interleaved skin weights on the Three.js path', () => {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([1, 2, 3], 3));
    geometry.setAttribute('skinIndex', new THREE.Uint8BufferAttribute([0, 1, 0, 0], 4));
    const data = new THREE.InterleavedBuffer(new Uint8Array([99, 85, 170, 0, 0]), 5);
    geometry.setAttribute('skinWeight', new THREE.InterleavedBufferAttribute(data, 4, 1, true));
    const mesh = new THREE.SkinnedMesh(geometry);
    const bones = [new THREE.Bone(), new THREE.Bone()];
    mesh.bind(new THREE.Skeleton(bones));
    bones[1].position.y = 3;
    bones[1].updateMatrixWorld();
    const frame = new THREE.Matrix4().makeTranslation(0, 0, 2);
    const sample = createPoseSampler();
    const points: THREE.Vector3[] = [];
    sample(mesh, frame, (p) => points.push(p.clone()));
    expect(points).toEqual([mesh.getVertexPosition(0, new THREE.Vector3()).applyMatrix4(frame)]);
  });

  let baked: Uint8Array<ArrayBuffer> | undefined;
  async function loadWithWorker(worker: new () => unknown) {
    baked ??= new Uint8Array(await bakeCoverage(readFileSync(new URL('../public/models/mannequin-a.glb', import.meta.url))));
    vi.resetModules();
    const { buildAvatar: fresh } = await import('../src/avatar');
    const request = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(baked));
    try {
      const rig = fresh(DEFAULT_CHARACTER, 'a', 'standard', true, worker as new () => Worker);
      await rig.ready;
      return { rig, fresh };
    } finally {
      request.mockRestore();
    }
  }

  it('shares worker maps across rigs and regenerates missing maps after fitting', async () => {
    const reference = buildAvatar(DEFAULT_CHARACTER);
    await reference.ready;
    const maps: Uint8Array[] = [];
    const terminate = vi.fn();
    const scope = {} as {
      onmessage(event: { data: ClothInput[] }): void;
      postMessage(data: 'started' | Uint8Array[]): void;
    };
    class ClothWorker {
      terminate = terminate;
      onmessage!: (event: { data: unknown }) => void;
      postMessage(batch: ClothInput[]) {
        scope.postMessage = (data) => {
          if (data !== 'started') {
            maps.push(...data);
            data[0] = new Uint8Array(1);
          }
          this.onmessage({ data });
        };
        scope.onmessage({ data: batch });
      }
    }
    vi.stubGlobal('self', scope);
    try {
      await import('../src/clothWorker');
      const { rig, fresh } = await loadWithWorker(ClothWorker);
      const clone = fresh(DEFAULT_CHARACTER);
      await clone.ready;
      expect(terminate).toHaveBeenCalledTimes(1);
      expect(maps).toHaveLength(12);
      let reused = 0;
      for (const style of [...TOP_STYLES, ...OUTER_STYLES, ...BOTTOM_STYLES]) {
        if (style === 'none') continue;
        const texture = (root: THREE.Group) => {
          const mesh = root.getObjectByName('G_' + style) as THREE.Mesh;
          return (mesh.material as THREE.MeshPhysicalMaterial).normalMap!;
        };
        const actual = texture(rig.root);
        const expected = texture(reference.root);
        expect(actual).toBe(texture(clone.root));
        expect(actual.repeat).toEqual(expected.repeat);
        expect(actual.offset).toEqual(expected.offset);
        expect(Buffer.compare(actual.image.data, expected.image.data), style).toBe(0);
        if (maps.includes(actual.image.data)) reused++;
      }
      expect(reused).toBe(maps.length - 1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('finishes fitting while WebPs are pending but waits for them before mounting', async () => {
    const normal = new THREE.Texture();
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const textures = vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockImplementation(async (url) => {
      await pending;
      if (url.endsWith('-normal.webp')) return normal;
      throw new Error('missing AO');
    });
    const terminate = vi.fn();
    class WorkerStub {
      terminate = terminate;
      onmessage!: (event: { data: unknown }) => void;
      postMessage() { this.onmessage({ data: [] }); }
    }
    try {
      const mounted = vi.fn();
      const loading = loadWithWorker(WorkerStub).then(({ rig }) => { mounted(); return rig; });
      await vi.waitFor(() => expect(terminate).toHaveBeenCalledOnce(), { timeout: 5000 });
      expect(mounted).not.toHaveBeenCalled();
      finish();
      const rig = await loading;
      const materials: THREE.MeshPhysicalMaterial[] = [];
      rig.root.traverse((mesh) => {
        if (mesh instanceof THREE.Mesh && mesh.material.name === 'mannequin') materials.push(mesh.material);
      });
      expect(materials[0].normalMap).toBe(normal);
      expect(materials[0].aoMap).toBeNull();
    } finally {
      finish();
      textures.mockRestore();
    }
  });

  it('prepares the live rig before its WebPs arrive and releases it if the switch is cancelled', async () => {
    vi.resetModules();
    const { buildAvatar } = await import('../src/avatar');
    const rig = buildAvatar(DEFAULT_CHARACTER, 'a');
    await rig.ready;
    const original = rig.root.getObjectByName('mannequin-a')!;
    const neural = vi.spyOn(await import('../src/neuralcorrective'), 'createNeuralCorrectiveRuntime');
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => { finish = resolve; });
    const normal = new THREE.Texture();
    const ao = new THREE.Texture();
    const textures = vi.spyOn(THREE.TextureLoader.prototype, 'loadAsync').mockImplementation(async (url) => {
      if (url.endsWith('-normal.webp')) return normal;
      await pending;
      return ao;
    });
    try {
      const switching = rig.setBody('b', 'standard');
      await vi.waitFor(() => expect(neural).toHaveBeenCalledOnce(), { timeout: 5000 });
      const [meshes, , cache] = neural.mock.calls[0];
      expect(cache?.fields).toBeDefined();
      const pendingBody = meshes.find((m) => (m.material as THREE.Material).name === 'mannequin')!;
      const discarded = vi.fn();
      pendingBody.geometry.addEventListener('dispose', discarded);
      expect(rig.root.getObjectByName('mannequin-a')).toBe(original);
      expect(rig.root.getObjectByName('mannequin-b')).toBeUndefined();
      await rig.setBody('a', 'standard');
      finish();
      await switching;
      expect(discarded).toHaveBeenCalledOnce();
      expect(rig.root.getObjectByName('mannequin-a')).toBe(original);
      expect(rig.figure()).toBe('a');

      await rig.setBody('b', 'standard');
      expect(textures).toHaveBeenCalledTimes(2);
      expect(rig.figure()).toBe('b');
      expect(neural.mock.calls[1][2]?.fields).toBe(cache!.fields);
      const body = rig.root.getObjectByName(pendingBody.name) as THREE.SkinnedMesh;
      expect(body.geometry).not.toBe(pendingBody.geometry);
      const material = body.material as THREE.MeshPhysicalMaterial;
      expect(material.normalMap).toBe(normal);
      expect(material.aoMap).toBe(ao);
    } finally {
      finish();
      textures.mockRestore();
      neural.mockRestore();
    }
  });

  it.each(['error', 'timeout'] as const)('finishes loading after a cloth worker %s', async (failure) => {
    const terminate = vi.fn();
    class FailedWorker {
      terminate = terminate;
      onerror!: (event: Event) => void;
      postMessage() {
        if (failure === 'error') this.onerror(new Event('error'));
      }
    }
    const { rig } = await loadWithWorker(FailedWorker);
    const tee = rig.root.getObjectByName('G_tee') as THREE.Mesh;
    expect((tee.material as THREE.MeshPhysicalMaterial).normalMap).toBeInstanceOf(THREE.DataTexture);
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('retries a failed GLB request and ignores a late switch after reselecting the original', async () => {
    // Use an isolated asset cache even when another test loaded both models.
    vi.resetModules();
    const { buildAvatar } = await import('../src/avatar');
    const terminate = vi.fn();
    const worker = vi.fn(() => ({ terminate }) as unknown as Worker);
    const rig = buildAvatar(DEFAULT_CHARACTER, 'a', 'standard', true, worker);
    await rig.ready;
    const request = vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('offline'));
    try {
      await expect(rig.setBody('b', 'standard')).rejects.toThrow('offline');
      expect(terminate).toHaveBeenCalledTimes(2);
      expect(rig.figure()).toBe('a');
      const pending = rig.setBody('b', 'standard');
      await rig.setBody('a', 'standard');
      await pending;
      expect(rig.figure()).toBe('a');
      await rig.setBody('b', 'standard');
      expect(rig.figure()).toBe('b');
      expect(request).toHaveBeenCalledTimes(2);
    } finally {
      request.mockRestore();
    }
  });

  async function dressed(outfit: Outfit) {
    const rig = buildAvatar(outfit.character);
    applyOutfit(rig, outfit);
    await rig.ready;
    const visible = new Set<string>();
    let nan = false;
    rig.root.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh && obj.name.startsWith('G_') && obj.visible) visible.add(obj.name.slice(2));
      if (obj instanceof THREE.Mesh) {
        const pos = obj.geometry.getAttribute('position');
        for (let i = 0; i < pos.count; i++) {
          if (!Number.isFinite(pos.getX(i) + pos.getY(i) + pos.getZ(i))) nan = true;
        }
      }
    });
    return { rig, visible, nan };
  }

  it('every top shows its own skinned garment, plus the outer shell when worn', async () => {
    for (const topStyle of TOP_STYLES) {
      for (const outerStyle of OUTER_STYLES) {
        const { visible, nan } = await dressed({ ...DEFAULT_OUTFIT, topStyle, outerStyle });
        expect(nan).toBe(false);
        expect(visible.has(topStyle)).toBe(true);
        expect(visible.has('base')).toBe(true);
        if (outerStyle !== 'none') expect(visible.has(outerStyle)).toBe(true);
      }
    }
  });

  it('only the body material carries the skin wrap program', async () => {
    const { rig } = await dressed({ ...DEFAULT_OUTFIT, topStyle: 'tee', outerStyle: 'jacket' });
    const keys = new Map<string, string>();
    rig.root.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      const mat = obj.material as THREE.Material;
      const garment = obj.name.startsWith('G_') || obj.parent?.name.startsWith('G_');
      keys.set(garment ? `garment:${obj.name}` : mat.name, mat.customProgramCacheKey());
    });
    expect(keys.get('mannequin')).toBe('skin-wrap');
    const garments = [...keys].filter(([name]) => name.startsWith('garment:'));
    expect(garments.length).toBeGreaterThan(3);
    for (const [, key] of garments) expect(key).not.toBe('skin-wrap');
  });

  it.each(['a', 'b'] as const)('shares a neutral texel for plain colour and roughness on figure %s', async (figure) => {
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    await rig.ready;
    const material = (id: string) =>
      (rig.root.getObjectByName(`G_${id}`) as THREE.SkinnedMesh).material as THREE.MeshPhysicalMaterial;
    const base = material('base');
    const cardigan = material('cardigan');
    const white = base.map as THREE.DataTexture;
    expect(white).toBeInstanceOf(THREE.DataTexture);
    expect(white.image).toMatchObject({ width: 1, height: 1 });
    expect(white.image.data).toEqual(new Uint8Array([255, 255, 255, 255]));
    expect(white.version).toBeGreaterThan(0);
    expect(base.roughnessMap).toBe(white);
    expect(cardigan.map).toBe(white);
    expect(cardigan.roughnessMap).toBe(material('coat').roughnessMap);
    expect(cardigan.roughnessMap).not.toBe(white);
    expect(material('sneakers').map).not.toBe(white);
    expect(material('coat').map).not.toBe(white);
  });

  it('garments carry a wrinkle and hem normal map without gaining triangles; footwear and the base layer have none', async () => {
    const { rig } = await dressed({ ...DEFAULT_OUTFIT, topStyle: 'tee', outerStyle: 'jacket' });
    const glb = readFileSync('public/models/mannequin-a.glb');
    const jsonLen = glb.readUInt32LE(12);
    const gltf = JSON.parse(glb.subarray(20, 20 + jsonLen).toString());
    let seen = 0;
    rig.root.traverse((obj) => {
      if (!(obj instanceof THREE.SkinnedMesh) || !obj.name.startsWith('G_')) return;
      const id = obj.name.slice(2);
      const mat = obj.material as THREE.MeshPhysicalMaterial;
      const plain = id === 'base' || id === 'boots' || id === 'sneakers' || id === 'shoesLow';
      expect(mat.normalMap === null, id).toBe(plain);
      expect(mat.bumpMap, id).not.toBeNull();
      const node = gltf.nodes.find((n: { name: string }) => n.name === obj.name);
      const source = gltf.meshes[node.mesh].primitives.reduce(
        (sum: number, p: { indices: number }) => sum + gltf.accessors[p.indices].count,
        0,
      );
      expect(obj.geometry.getIndex()!.count, id).toBe(source);
      seen++;
    });
    expect(seen).toBeGreaterThan(10);
  });

  it('every bottom shows (dresses suppress them all)', async () => {
    for (const bottomStyle of BOTTOM_STYLES) {
      if (bottomStyle === 'none') continue;
      const withTop = await dressed({ ...DEFAULT_OUTFIT, topStyle: 'tee', bottomStyle });
      expect(withTop.visible.has(bottomStyle)).toBe(true);
      const withDress = await dressed({ ...DEFAULT_OUTFIT, topStyle: 'dressLong', bottomStyle });
      expect(withDress.visible.has(bottomStyle)).toBe(false);
    }
  });

  it('Body Scale Calibration moves the joints to the landmark ratios', async () => {
    for (const height of [1.5, 1.74, 1.9]) {
      const { rig } = await dressed({ ...DEFAULT_OUTFIT, character: { ...DEFAULT_CHARACTER, height } });
      rig.root.updateMatrixWorld(true);
      const y = (name: string) => {
        const o = rig.root.getObjectByName(name);
        // heights from the podium top the mannequin stands on
        return o ? o.getWorldPosition(new THREE.Vector3()).y - rig.root.position.y : NaN;
      };
      // Knee joint at ~0.28H, hip joint just above the 0.47H inseam.
      expect(y('leftLowerLeg') / height).toBeCloseTo(0.28, 1);
      expect(y('leftUpperLeg') / height).toBeGreaterThan(0.47);
      expect(y('leftUpperLeg') / height).toBeLessThan(0.56);
      // Garments re-fit: the skinned top grows with the body.
      const top = rig.root.getObjectByName('G_tee') as THREE.SkinnedMesh;
      const box = new THREE.Box3();
      top.computeBoundingBox();
      box.copy(top.boundingBox!).applyMatrix4(top.matrixWorld);
      expect(Number.isFinite(box.max.y)).toBe(true);
    }
  });

  it('the mannequin stands on the podium and no garment dips inside the body', async () => {
    const rig = buildAvatar(DEFAULT_OUTFIT.character);
    applyOutfit(rig, DEFAULT_OUTFIT);
    await rig.ready;
    rig.root.updateMatrixWorld(true);
    const meshes = new Map<string, THREE.SkinnedMesh>();
    rig.root.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh) meshes.set(m.name, m);
    });
    const body = [...meshes].filter(([n]) => !n.startsWith('G_')).map(([, m]) => m);
    let minY = Infinity;
    const bp: number[] = [];
    const bn: number[] = [];
    const v = new THREE.Vector3();
    for (const m of body) {
      const pos = m.geometry.getAttribute('position');
      const nor = m.geometry.getAttribute('normal');
      for (let i = 0; i < pos.count; i++) {
        minY = Math.min(minY, m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).y);
        bp.push(pos.getX(i), pos.getY(i), pos.getZ(i));
        bn.push(nor.getX(i), nor.getY(i), nor.getZ(i));
      }
    }
    // podium top surface is y = 0.12 (scene.ts)
    expect(minY).toBeGreaterThan(0.115);
    expect(minY).toBeLessThan(0.13);
    // Bind-pose gap to the nearest body vertex, along its normal.
    for (const g of ['G_base', 'G_tee', 'G_shorts', 'G_pants', 'G_hoodie', 'G_dress']) {
      const pos = meshes.get(g)!.geometry.getAttribute('position');
      let minGap = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        let best = Infinity;
        let bi = 0;
        for (let j = 0; j < bp.length / 3; j++) {
          const d = (x - bp[3 * j]) ** 2 + (y - bp[3 * j + 1]) ** 2 + (z - bp[3 * j + 2]) ** 2;
          if (d < best) {
            best = d;
            bi = j;
          }
        }
        const gap = (x - bp[3 * bi]) * bn[3 * bi] + (y - bp[3 * bi + 1]) * bn[3 * bi + 1] + (z - bp[3 * bi + 2]) * bn[3 * bi + 2];
        minGap = Math.min(minGap, gap);
      }
      expect(minGap, g).toBeGreaterThan(0.0025);
    }
  });

  it.each(['a', 'b'] as const)('both dresses cover the front base edge and keep the skirt outside the bodice on %s', async (figure) => {
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    await rig.ready;
    const base = rig.root.getObjectByName('G_base') as THREE.SkinnedMesh;
    const liningMaterial = base.material as THREE.MeshPhysicalMaterial;
    const original = liningMaterial.color.clone();
    base.geometry.computeBoundingBox();
    const baseTop = base.geometry.boundingBox!.max.y;
    const height = baseTop / 0.79;
    for (const topStyle of ['dress', 'dressLong'] as const) {
      const topColor = topStyle === 'dress' ? '#efa7c2' : '#5585a8';
      applyOutfit(rig, { ...DEFAULT_OUTFIT, topStyle, topColor, outerStyle: 'none' });
      expect(base.visible).toBe(true);
      expect(liningMaterial.transparent).toBe(false);
      expect(liningMaterial.color.equals(new THREE.Color(topColor))).toBe(true);
      const dress = rig.root.getObjectByName('G_' + topStyle) as THREE.SkinnedMesh;
      // Work in bind space so both garments share the same reference frame.
      const cloth = new THREE.Mesh(dress.geometry, dress.material);
      const lining = new THREE.Mesh(base.geometry, base.material);
      const ray = new THREE.Raycaster();
      ray.ray.direction.set(0, 0, -1);
      let minNeckGap = Infinity;
      for (let s = -29; s <= 29; s++) {
        ray.ray.origin.set(s * 0.005, baseTop - 0.003, 1);
        const front = ray.intersectObject(cloth, false)[0].point.z;
        const inner = ray.intersectObject(lining, false)[0].point.z;
        expect(inner).toBeGreaterThan(0);
        minNeckGap = Math.min(minNeckGap, front - inner);
      }
      // The lathed skirt is skinned to hips and legs only, unlike the
      // bodice. Measure the two surfaces independently across their join.
      const { skinIndex, skinWeight } = dress.geometry.attributes;
      const spine = dress.skeleton.bones.findIndex((b) => b.name === 'spine');
      const onBodice = (i: number) => [0, 1, 2, 3].some((k) =>
        skinIndex.getComponent(i, k) === spine && skinWeight.getComponent(i, k) > 0);
      let minWaistGap = Infinity;
      let samples = 0;
      for (const fraction of [0.584, 0.591, 0.597]) {
        for (let s = -20; s <= 20; s++) {
          ray.ray.origin.set(s * 0.005, height * fraction, 1);
          const hits = ray.intersectObject(cloth, false).filter((hit) => hit.point.z > 0);
          const bodice = hits.find((hit) => onBodice(hit.face!.a));
          const skirt = hits.find((hit) => !onBodice(hit.face!.a));
          if (bodice && skirt) {
            minWaistGap = Math.min(minWaistGap, skirt.point.z - bodice.point.z);
            samples++;
          }
        }
      }
      expect(samples, topStyle).toBe(123);
      expect(minNeckGap, topStyle).toBeGreaterThan(0.001);
      expect(minWaistGap, topStyle).toBeGreaterThan(0.002);
    }
    applyOutfit(rig, { ...DEFAULT_OUTFIT, topStyle: 'tee' });
    expect(liningMaterial.color.equals(original)).toBe(true);
  });

  it('under an outer layer the top is drawn in to the body so the cloth layers cannot cross', async () => {
    const { rig } = await dressed({ ...DEFAULT_OUTFIT, topStyle: 'hoodie', outerStyle: 'coat' });
    const meshes = new Map<string, THREE.SkinnedMesh>();
    rig.root.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isSkinnedMesh) meshes.set(m.name, m);
    });
    const hoodie = meshes.get('G_hoodie')!;
    expect(hoodie.morphTargetInfluences?.[0]).toBe(1);
    const delta = hoodie.geometry.morphAttributes.position[0];
    let inward = 0;
    for (let i = 0; i < delta.count; i++) if (Math.hypot(delta.getX(i), delta.getY(i), delta.getZ(i)) > 0.005) inward++;
    expect(inward / delta.count).toBeGreaterThan(0.3);
    applyOutfit(rig, { ...DEFAULT_OUTFIT, topStyle: 'hoodie', outerStyle: 'none' });
    expect(hoodie.morphTargetInfluences?.[0]).toBe(0);
  });

  it('pumps raise the heel on posts while the balls of the feet stay on the floor; flats do not', async () => {
    const heelsOf = (rig: { root: THREE.Object3D }) => rig.root.getObjectByName('pump-heels')!.children;
    const toesY = (rig: { root: THREE.Object3D }) => {
      rig.root.updateMatrixWorld(true);
      return rig.root.getObjectByName('leftToes')!.getWorldPosition(new THREE.Vector3()).y;
    };
    const flats = await dressed({ ...DEFAULT_OUTFIT, shoeStyle: 'flats' });
    const pumps = await dressed({ ...DEFAULT_OUTFIT, shoeStyle: 'pumps' });
    expect(heelsOf(flats.rig)).toHaveLength(0);
    expect(heelsOf(pumps.rig)).toHaveLength(2);
    for (const h of heelsOf(pumps.rig)) {
      const height = ((h as THREE.Mesh).geometry as THREE.CylinderGeometry).parameters.height;
      expect(height).toBeGreaterThan(0.03);
      expect(height).toBeLessThan(0.1);
    }
    expect(Math.abs(toesY(pumps.rig) - toesY(flats.rig))).toBeLessThan(0.003);
  });

  it('necklace, scarf and bag are fitted to the loaded figure and rebuilt when it changes', async () => {
    for (const accessory of ['necklace', 'scarf', 'bag'] as const) {
      const { rig, nan } = await dressed({ ...DEFAULT_OUTFIT, accessory });
      expect(nan).toBe(false);
      const anchor = accessory === 'bag' ? rig.bagAnchor : rig.neckAnchor;
      expect(anchor.children.length).toBe(1);
      const before = anchor.children[0];
      await rig.setBody('b', 'standard');
      expect(anchor.children.length).toBe(1);
      expect(anchor.children[0]).not.toBe(before);
    }
  });

  it('every cloth surface is a physical material with a fabric sheen in the cloth\'s own tint', async () => {
    const check = (m: THREE.Material, label: string) => {
      expect(m, label).toBeInstanceOf(THREE.MeshPhysicalMaterial);
      const mat = m as THREE.MeshPhysicalMaterial;
      expect(mat.sheen, label).toBeGreaterThan(0);
      expect(mat.sheenRoughness, label).toBeGreaterThan(0);
      // Sheen colour = base colour lifted 35% toward white.
      const want = mat.color.clone().lerp(new THREE.Color('#ffffff'), 0.35);
      expect(Math.abs(mat.sheenColor.r - want.r), label).toBeLessThan(1e-6);
      expect(Math.abs(mat.sheenColor.g - want.g), label).toBeLessThan(1e-6);
      expect(Math.abs(mat.sheenColor.b - want.b), label).toBeLessThan(1e-6);
    };
    // Skinned garments.
    const { rig } = await dressed({ ...DEFAULT_OUTFIT, topStyle: 'hoodie', topColor: '#3a5fa8', outerStyle: 'coat', bottomStyle: 'skirt' });
    let garments = 0;
    rig.root.traverse((obj) => {
      if (!(obj instanceof THREE.SkinnedMesh) || !obj.name.startsWith('G_') || !obj.visible) return;
      const mat = obj.material as THREE.MeshPhysicalMaterial;
      expect(mat).toBeInstanceOf(THREE.MeshPhysicalMaterial);
      expect(mat.sheen + mat.clearcoat, obj.name).toBeGreaterThan(0);
      // The base layer keeps a fixed sheen tint; leather shoes use clearcoat.
      if (obj.name === 'G_base' || mat.clearcoat > 0) return;
      check(mat, obj.name);
      garments += 1;
    });
    expect(garments).toBeGreaterThanOrEqual(3);
    // Procedural cloth accessories.
    const fabricKinds = new Set<string>();
    const collect = (root: THREE.Object3D) =>
      root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        const mat = obj.material as THREE.Material;
        if (!mat.name.startsWith('fabric-')) return;
        check(mat, mat.name);
        fabricKinds.add(mat.name);
      });
    for (const hat of ['cap', 'beanie', 'catears', 'ribbon'] as const) {
      const r = await dressed({ ...DEFAULT_OUTFIT, hat });
      expect(r.rig.hatAnchor.children.length).toBe(1);
      collect(r.rig.hatAnchor);
    }
    const scarf = await dressed({ ...DEFAULT_OUTFIT, accessory: 'scarf' });
    collect(scarf.rig.neckAnchor);
    expect([...fabricKinds].sort()).toEqual(['fabric-cotton', 'fabric-fur', 'fabric-knit', 'fabric-satin', 'fabric-wool']);
  });

  it('sanitizeOutfit keeps the new catalog values and rejects off-list ones', () => {
    const o = sanitizeOutfit({
      topStyle: 'dressLong',
      outerStyle: 'jacket',
      outerColor: '#6b7250',
      bottomStyle: 'skirtLong',
      topColor: '#f2a65a',
    });
    expect(o.topStyle).toBe('dressLong');
    expect(o.outerStyle).toBe('jacket');
    expect(o.outerColor).toBe('#6b7250');
    expect(o.bottomStyle).toBe('skirtLong');
    expect(o.topColor).toBe('#f2a65a');
    expect(sanitizeOutfit({ outerStyle: 'parka' }).outerStyle).toBe('none');
    expect(sanitizeOutfit({ outerColor: '#123456' }).outerColor).toBe(DEFAULT_OUTFIT.outerColor);
  });

  it.each(['a', 'b'] as const)('draws only the requested body triangles in source order on figure %s', async (figure) => {
    const { scene } = await new GLTFLoader().loadAsync(`http://test.invalid/models/mannequin-${figure}.glb`);
    keepGarmentsOutside(scene);
    const cover = coveredByGarments(scene).body;
    const bodyOf = (root: THREE.Object3D) => {
      const meshes: THREE.Mesh[] = [];
      root.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material.name === 'mannequin') meshes.push(o);
      });
      expect(meshes).toHaveLength(1);
      return meshes[0].geometry;
    };
    const full = bodyOf(scene).index!.array;
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    await rig.ready;
    const body = bodyOf(rig.root);
    const base = (rig.root.getObjectByName('G_base') as THREE.Mesh).geometry;
    const index = body.index!;
    const check = (expected: number[]) => {
      expect(body.drawRange).toEqual({ start: 0, count: expected.length });
      expect(index.updateRanges).toEqual([{ start: 0, count: expected.length }]);
      expect(expected.every((v, i) => index.array[i] === v)).toBe(true);
      expect(base.drawRange.count).toBeGreaterThanOrEqual(base.index!.count);
    };
    for (const outfit of [
      { ...DEFAULT_OUTFIT, topStyle: 'tee', outerStyle: 'jacket', bottomStyle: 'pants', shoeStyle: 'boots' },
      { ...DEFAULT_OUTFIT, topStyle: 'dressLong', outerStyle: 'none' },
      DEFAULT_OUTFIT,
    ] as const) {
      applyOutfit(rig, outfit);
      const flags = [...cover].filter(([id]) => rig.root.getObjectByName('G_' + id)?.visible);
      const covered = (v: number) => flags.some(([, mask]) => mask[v]);
      const visible: number[] = [], hidden: number[] = [];
      for (let i = 0; i < full.length; i += 3) {
        const triangle = [full[i], full[i + 1], full[i + 2]];
        (triangle.every(covered) ? hidden : visible).push(...triangle);
      }
      check(visible);
      expect(rig.maskedTriangles()).toBe(hidden.length / 3);
      const version = index.version;
      applyOutfit(rig, { ...outfit, topColor: '#abcdff', pose: 'peace' }, DEFAULT_CHARACTER);
      expect(index.version).toBe(version);
      rig.probeLeaks(true);
      check(hidden);
      rig.probeLeaks(false);
      check(visible);
    }
    const exported = buildAvatar(DEFAULT_CHARACTER, figure, 'standard', false);
    applyOutfit(exported, DEFAULT_OUTFIT);
    await exported.ready;
    const unmasked = bodyOf(exported.root);
    expect(unmasked.drawRange.count).toBeGreaterThanOrEqual(full.length);
    expect(unmasked.index!.array).toEqual(full);
  });

  it.each(['a', 'b'] as const)('seeds sort bounds for all live meshes on %s, including hidden clothes', async (figure) => {
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    await rig.ready;
    let hidden = 0;
    rig.root.traverse((mesh) => {
      if (!(mesh instanceof THREE.SkinnedMesh)) return;
      if (!mesh.visible) hidden++;
      expect(mesh.frustumCulled).toBe(false);
      expect(mesh.boundingSphere).toBeInstanceOf(THREE.Sphere);
      expect(mesh.boundingSphere).not.toBe(mesh.geometry.boundingSphere);
      expect(mesh.boundingSphere.center).toEqual(mesh.geometry.boundingSphere!.center);
    });
    expect(hidden).toBeGreaterThan(0);

    const exported = buildAvatar(DEFAULT_CHARACTER, figure, 'standard', false);
    await exported.ready;
    exported.root.traverse((mesh) => {
      if (mesh instanceof THREE.SkinnedMesh) expect(mesh.boundingSphere).toBeNull();
    });
  });

  it.each(['a', 'b'] as const)('shares one skin across figure %s without extending the cached export skin', async (figure) => {
    const rig = buildAvatar(DEFAULT_CHARACTER, figure);
    await rig.ready;
    const skins = new Set<THREE.Skeleton>();
    rig.root.traverse((o) => {
      if (o instanceof THREE.SkinnedMesh) skins.add(o.skeleton);
    });
    expect(skins.size).toBe(1);
    const [skin] = skins;
    const names = skin.bones.map((bone) => bone.name);
    expect(names.filter((name) => name === 'hemFront_0')).toHaveLength(1);
    expect(skin.boneInverses).toHaveLength(names.length);
    expect(skin.boneMatrices).toHaveLength(names.length * 16);

    const exported = buildAvatar(DEFAULT_CHARACTER, figure, 'standard', false);
    await exported.ready;
    const plain = (exported.root.getObjectByName('G_skirtLong') as THREE.SkinnedMesh).skeleton;
    expect(plain).not.toBe(skin);
    expect(plain.bones[0]).not.toBe(skin.bones[0]);
    expect(plain.getBoneByName('hemFront_0')).toBeUndefined();
    expect(plain.bones.map((bone) => bone.name)).toEqual(names.slice(0, plain.bones.length));
    expect(plain.boneInverses).toHaveLength(plain.bones.length);
  });

  it('switching figures disposes the replaced figure materials and owned garment geometries without breaking switching back', async () => {
    const { rig } = await dressed(DEFAULT_OUTFIT);
    const skin = (rig.root.getObjectByName('G_skirtLong') as THREE.SkinnedMesh).skeleton;
    skin.computeBoneTexture();
    const disposeTexture = vi.spyOn(skin.boneTexture!, 'dispose');
    const disposedMats = new Set<THREE.Material>();
    const disposedGeos = new Set<THREE.BufferGeometry>();
    const mats: THREE.Material[] = [];
    const ownedGarmentGeos: THREE.BufferGeometry[] = [];
    const sharedShoeGeos: THREE.BufferGeometry[] = [];
    const shoeIds = new Set(['boots', 'sneakers', 'shoesLow']);
    rig.root.traverse((o) => {
      if (!(o instanceof THREE.SkinnedMesh)) return;
      const m = o.material as THREE.Material;
      if (!mats.includes(m)) {
        mats.push(m);
        const orig = m.dispose.bind(m);
        m.dispose = () => {
          disposedMats.add(m);
          orig();
        };
      }
      if (o.name.startsWith('G_') || o.parent?.name.startsWith('G_')) {
        const id = (o.name.startsWith('G_') ? o.name : o.parent!.name).slice(2);
        const target = shoeIds.has(id) ? sharedShoeGeos : ownedGarmentGeos;
        if (!target.includes(o.geometry)) {
          target.push(o.geometry);
          const origGeo = o.geometry.dispose.bind(o.geometry);
          o.geometry.dispose = () => {
            disposedGeos.add(o.geometry);
            origGeo();
          };
        }
      }
    });
    expect(mats.length).toBeGreaterThan(10);
    expect(ownedGarmentGeos.length).toBeGreaterThan(10);
    expect(sharedShoeGeos.length).toBe(3);
    await rig.setBody('b', 'standard');
    expect(disposeTexture).toHaveBeenCalledTimes(1);
    expect(skin.boneTexture).toBeNull();
    expect(disposedMats.size).toBe(mats.length);
    for (const g of ownedGarmentGeos) expect(disposedGeos.has(g)).toBe(true);
    for (const g of sharedShoeGeos) expect(disposedGeos.has(g)).toBe(false);
    await rig.setBody('a', 'standard');
    expect(rig.figure()).toBe('a');
  });
});
