import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { applyOutfit, buildWarmupItems } from '../src/items';
import { warmUpScene } from '../src/warmup';
import { ACCESSORIES, DEFAULT_OUTFIT, GLASSES, HATS } from '../src/outfit';
import type { AccessoryFit, AvatarRig } from '../src/avatar';
import { fabricTextures, leatherTextures, ribbedBump } from '../src/textures';

function installStubCanvas(): () => void {
  const origDoc = (globalThis as Record<string, unknown>).document;
  const noop = () => {};
  const ctx = new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      createLinearGradient: () => ({ addColorStop: noop }),
      createRadialGradient: () => ({ addColorStop: noop }),
    },
    { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : noop) },
  );
  (globalThis as Record<string, unknown>).document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => ctx }),
  };
  return () => {
    if (origDoc === undefined) delete (globalThis as Record<string, unknown>).document;
    else (globalThis as Record<string, unknown>).document = origDoc;
  };
}

function makeStubRig(): AvatarRig {
  const fit: AccessoryFit = {
    neck: { y: 1.42, z: 0.01, rx: 0.055, rz: 0.055 },
    neckY: 1.42,
    hipsY: 0.92,
    shoulderTopY: 1.44,
    frontZ: () => 0.12,
    toNeck: (v) => v.clone(),
    toBag: (v) => v.clone(),
  };
  return {
    root: new THREE.Group(),
    hatAnchor: new THREE.Group(),
    glassesAnchor: new THREE.Group(),
    neckAnchor: new THREE.Group(),
    bagAnchor: new THREE.Group(),
    setFigure: async () => {},
    figure: () => 'a',
    setGarments: () => true,
    applyPose: () => {},
    applyCharacter: () => {},
    setLegRatio: () => {},
    update: () => {},
    fit: () => fit,
    bounds: () => new THREE.Box3(),
    allGarmentMeshes: () => [],
  } as unknown as AvatarRig;
}

function collectGpuObjects(root: THREE.Object3D): { materials: Set<THREE.Material>; textures: Set<THREE.Texture> } {
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const m of mats) {
      materials.add(m);
      for (const v of Object.values(m as unknown as Record<string, unknown>)) {
        if (v && (v as THREE.Texture).isTexture === true) textures.add(v as THREE.Texture);
      }
    }
  });
  return { materials, textures };
}

describe('accessory GPU resource caching', () => {
  let restore: () => void;

  beforeEach(() => {
    restore = installStubCanvas();
  });

  afterEach(() => {
    restore();
  });

  it('paints each fabric once without sharing UV transforms or orientation', () => {
    const shirt = fabricTextures([14, 14]);
    const shoes = leatherTextures();
    const knit = ribbedBump([22, 16]);
    const first = [shirt.map, shirt.bump, shoes.map, shoes.bump, knit];
    expect(new Set(first.map((tex) => tex.source)).size).toBe(first.length);
    for (const tex of first) {
      tex.flipY = false;
      tex.offset.set(0.25, 0.5);
    }
    const rack = fabricTextures([1.5, 1.5]);
    const bag = leatherTextures();
    const second = [rack.map, rack.bump, bag.map, bag.bump, ribbedBump()];
    second.forEach((tex, i) => {
      expect(tex).not.toBe(first[i]);
      expect(tex.source).toBe(first[i].source);
      expect(tex.flipY).toBe(true);
      expect(tex.offset.toArray()).toEqual([0, 0]);
      expect(tex.colorSpace).toBe(first[i].colorSpace);
    });
    expect(shirt.map.repeat.toArray()).toEqual([14, 14]);
    expect(rack.bump.repeat.toArray()).toEqual([1.5, 1.5]);
    expect(knit.repeat.toArray()).toEqual([22, 16]);
    expect(second[4].repeat.toArray()).toEqual([10, 1]);
  });

  it('draws each glasses frame once, with both temples and separately sorted lenses', () => {
    const rig = makeStubRig();
    for (const glasses of ['round', 'square', 'sunglasses'] as const) {
      applyOutfit(rig, { ...DEFAULT_OUTFIT, glasses });
      const frames: THREE.Mesh[] = [];
      const lenses: THREE.Mesh[] = [];
      rig.glassesAnchor.traverse((part) => {
        if (part instanceof THREE.Mesh) (part.material.transparent ? lenses : frames).push(part);
      });
      expect(lenses).toHaveLength(2);
      for (const lens of lenses) expect(lens.castShadow).toBe(glasses === 'sunglasses');
      expect(frames).toHaveLength(1);
      expect(frames[0].castShadow).toBe(true);
      const frame = frames[0].geometry;
      expect(frame.index!.count / 3).toBe({ round: 932, square: 132, sunglasses: 36 }[glasses]);
      frame.computeBoundingBox();
      expect(frame.boundingBox!.min.z).toBeCloseTo(-0.098, 5);
      expect(frame.boundingBox!.min.x).toBeLessThan(-0.055);
      expect(frame.boundingBox!.max.x).toBeGreaterThan(0.055);
    }
  });

  it('batches rigid hat parts by material and preserves the off-centre ribbon transform', () => {
    const rig = makeStubRig();
    for (const hat of ['cap', 'beanie', 'catears', 'ribbon'] as const) {
      applyOutfit(rig, { ...DEFAULT_OUTFIT, hat });
      const parts: THREE.Mesh[] = [];
      rig.hatAnchor.traverse((part) => {
        if (part instanceof THREE.Mesh) parts.push(part);
      });
      const materials = new Set(parts.map((part) => part.material));
      expect(materials.size).toBe({ cap: 1, beanie: 3, catears: 3, ribbon: 1 }[hat]);
      expect(parts).toHaveLength(materials.size);
      for (const part of parts) {
        expect(part.castShadow).toBe(true);
        const { position, normal, uv } = part.geometry.attributes;
        expect(normal.count).toBe(position.count);
        expect(uv.count).toBe(position.count);
      }
      if (hat === 'ribbon') {
        const center = new THREE.Box3().setFromObject(rig.hatAnchor).getCenter(new THREE.Vector3());
        expect(center.x).toBeCloseTo(0.048, 5);
        expect(center.z).toBeCloseTo(0.028, 5);
      }
    }
  });

  it('keeps warmed headwear buffers through switches without retaining fitted geometry or sharing across rigs', async () => {
    const rig = makeStubRig();
    const outfit = { ...DEFAULT_OUTFIT, hat: 'cap', glasses: 'round', accessory: 'scarf' } as const;
    applyOutfit(rig, outfit);
    const cap = rig.hatAnchor.children[0];
    const pair = rig.glassesAnchor.children[0];
    const scarf = rig.neckAnchor.children[0];
    const warm = buildWarmupItems(rig);
    const disposed = new Set<THREE.BufferGeometry>();
    const temporary = new Set<THREE.BufferGeometry>();
    warm.extras.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      if (!warm.retainedGeometries.has(obj.geometry)) temporary.add(obj.geometry);
      obj.geometry.addEventListener('dispose', () => disposed.add(obj.geometry));
    });
    expect(temporary.size).toBeGreaterThan(0);
    await warmUpScene({
      initTexture() {},
      async compileAsync() {},
      render() {
        expect(cap.parent).toBe(rig.hatAnchor);
        expect(pair.parent).toBe(rig.glassesAnchor);
      },
    }, new THREE.Scene(), new THREE.Camera(), { reveal: [], ...warm });
    const equipped = new Set<THREE.BufferGeometry>();
    for (const hat of HATS) for (const glasses of GLASSES) {
      applyOutfit(rig, { ...DEFAULT_OUTFIT, hat, glasses });
      for (const anchor of [rig.hatAnchor, rig.glassesAnchor]) anchor.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        expect(obj.frustumCulled).toBe(true);
        expect(warm.retainedGeometries.has(obj.geometry)).toBe(true);
        equipped.add(obj.geometry);
      });
    }
    expect(equipped.size).toBe(warm.retainedGeometries.size);
    applyOutfit(rig, outfit);
    expect(rig.hatAnchor.children[0]).toBe(cap);
    expect(rig.glassesAnchor.children[0]).toBe(pair);
    expect(rig.neckAnchor.children[0]).not.toBe(scarf);
    expect(disposed.size).toBe(temporary.size);
    for (const geometry of temporary) expect(disposed.has(geometry)).toBe(true);

    const other = makeStubRig();
    applyOutfit(other, outfit);
    for (const anchor of [other.hatAnchor, other.glassesAnchor]) anchor.traverse((obj) => {
      if (obj instanceof THREE.Mesh) expect(equipped.has(obj.geometry)).toBe(false);
    });
  });

  it('reuses identical Material and Texture instances between warmup and repeated outfit switches', () => {
    const rig = makeStubRig();
    const { extras } = buildWarmupItems(rig);
    const warmGpu = collectGpuObjects(extras);
    expect(warmGpu.materials.size).toBeGreaterThan(0);
    expect(warmGpu.textures.size).toBeGreaterThan(0);

    // Equip every hat, glasses, and accessory twice and verify every
    // material and texture is reused from the warmed set (zero leaks).
    for (let round = 0; round < 2; round++) {
      for (const hat of HATS) {
        applyOutfit(rig, { ...DEFAULT_OUTFIT, hat });
        const { materials, textures } = collectGpuObjects(rig.hatAnchor);
        for (const m of materials) expect(warmGpu.materials.has(m)).toBe(true);
        for (const t of textures) expect(warmGpu.textures.has(t)).toBe(true);
      }
      for (const glasses of GLASSES) {
        applyOutfit(rig, { ...DEFAULT_OUTFIT, glasses });
        const { materials, textures } = collectGpuObjects(rig.glassesAnchor);
        for (const m of materials) expect(warmGpu.materials.has(m)).toBe(true);
        for (const t of textures) expect(warmGpu.textures.has(t)).toBe(true);
      }
      for (const accessory of ACCESSORIES) {
        applyOutfit(rig, { ...DEFAULT_OUTFIT, accessory });
        const neckGpu = collectGpuObjects(rig.neckAnchor);
        const bagGpu = collectGpuObjects(rig.bagAnchor);
        for (const m of [...neckGpu.materials, ...bagGpu.materials]) expect(warmGpu.materials.has(m)).toBe(true);
        for (const t of [...neckGpu.textures, ...bagGpu.textures]) expect(warmGpu.textures.has(t)).toBe(true);
      }
    }
  });
});
