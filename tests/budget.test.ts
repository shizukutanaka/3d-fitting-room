import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import * as THREE from 'three';
import { bakedCoverage, coveredByGarments, keepGarmentsOutside, openEdgeUvs } from '../src/avatar';
import { fnv1a32 } from '../src/genetics';
import { parseGlb } from '../src/glb';
import { bakeCoverage } from '../tools/bake-coverage';

describe('initial figure preload', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const script = html.match(/<script id="figure-preload">([\s\S]*?)<\/script>/)![1];

  it.each([
    [null, 'a', ''],
    ['a', 'a', '?v=1234'],
    ['b', 'b', '?v=1234'],
    ['../other', 'a', ''],
    ['blocked', 'a', '?v=1234'],
  ] as const)('preloads only the selected model and maps for saved value %s', (saved, figure, query) => {
    const links: HTMLLinkElement[] = [];
    const getItem = vi.fn(() => {
      if (saved === 'blocked') throw new Error('storage denied');
      return saved;
    });
    runInNewContext(script.replace('%MODEL_QUERY%', query), {
      localStorage: { getItem },
      document: {
        createElement: () => ({}),
        head: { appendChild: (link: HTMLLinkElement) => links.push(link) },
      },
    });
    expect(getItem).toHaveBeenCalledWith('fittingRoom.figure.v1');
    expect(html).not.toMatch(/<link\b[^>]*models\/mannequin-/i);
    const base = './models/mannequin-' + figure;
    expect(links).toEqual([
      { rel: 'preload', as: 'fetch', crossOrigin: 'anonymous', href: base + '.glb' + query },
      { rel: 'preload', as: 'image', crossOrigin: 'anonymous', href: base + '-normal.webp' + query },
      { rel: 'preload', as: 'image', crossOrigin: 'anonymous', href: base + '-ao.webp' + query },
    ]);
  });
});

describe('M3 transfer budget & mannequin GLB integrity', () => {
  for (const id of ['a', 'b'] as const) {
    it(`bakes coverage, fitted bounds and garment edges into mannequin-${id} without changing the geometry`, async () => {
      const original = readFileSync(new URL(`../public/models/mannequin-${id}.glb`, import.meta.url));
      const baked = await bakeCoverage(original);
      expect(gzipSync(baked, { level: 9 }).length).toBeLessThan(600 * 1024);
      expect(Buffer.compare(parseGlb(original)!.bin, parseGlb(baked)!.bin)).toBe(0);

      const loader = new GLTFLoader();
      const source = await loader.parseAsync(new Uint8Array(original).buffer, '');
      expect(bakedCoverage(source.scene)).toBeNull();
      const fitted = keepGarmentsOutside(source.scene);
      const expected = coveredByGarments(source.scene);
      const { scene } = await loader.parseAsync(new Uint8Array(baked).buffer, '');
      for (const name of fitted.keys()) {
        const original = source.scene.getObjectByName('G_' + name) as THREE.Mesh;
        const garment = scene.getObjectByName('G_' + name) as THREE.Mesh;
        const edges = openEdgeUvs(original.geometry);
        const read = vi.spyOn(garment.geometry.getAttribute('position'), 'getX');
        expect(openEdgeUvs(garment.geometry), name).toEqual(edges);
        expect(read).not.toHaveBeenCalled();
        read.mockRestore();
      }
      const tee = (scene.getObjectByName('G_tee') as THREE.Mesh).geometry;
      const sphere = vi.spyOn(tee, 'computeBoundingSphere');
      const shoes = ['shoesLow', 'sneakers', 'boots'].map(name => {
        const geo = (scene.getObjectByName('G_' + name) as THREE.Mesh).geometry;
        const moved = geo.userData.fitHintsV1.hints.shoePushes.length;
        const position = geo.getAttribute('position');
        expect(moved).toBeGreaterThan(0);
        expect(moved).toBeLessThan(position.count);
        return { moved, read: vi.spyOn(position, 'getX') };
      });
      expect(tee.userData.fitHintsV1.hints.shoePushes).toBeUndefined();
      const fields = keepGarmentsOutside(scene);
      expect(sphere).not.toHaveBeenCalled();
      sphere.mockRestore();
      for (const { moved, read } of shoes) {
        expect(read).toHaveBeenCalledTimes(moved);
        read.mockRestore();
      }
      for (const [name, original] of fitted) {
        const field = fields.get(name)!;
        for (const key of ['restPos', 'localNormal', 'partWeights', 'maxInward'] as const) {
          expect(field[key], name + '/' + key).toEqual(original[key]);
        }
      }
      scene.traverse((mesh) => {
        if (!(mesh instanceof THREE.Mesh) || !mesh.name.startsWith('G_')) return;
        const original = (source.scene.getObjectByName(mesh.name) as THREE.Mesh).geometry;
        expect(mesh.geometry.boundingSphere, mesh.name).toEqual(original.boundingSphere);
        expect(mesh.geometry.attributes.position.array, mesh.name).toEqual(original.attributes.position.array);
        expect(mesh.geometry.morphAttributes.position?.[0].array, mesh.name)
          .toEqual(original.morphAttributes.position?.[0].array);
      });
      const actual = bakedCoverage(scene);
      for (const kind of ['body', 'base'] as const) {
        expect(actual?.[kind].size).toBe(expected[kind].size);
        for (const [garment, flags] of expected[kind]) {
          expect(Buffer.compare(actual![kind].get(garment)!, flags), kind + '/' + garment).toBe(0);
        }
      }

      const data = scene.userData.garmentCoverageV1;
      data.checksum ^= 1;
      expect(bakedCoverage(scene)).toBeNull();
      data.masks.body.count++;
      data.checksum = fnv1a32(JSON.stringify(data.masks));
      expect(bakedCoverage(scene)).toBeNull();
      data.masks.body.count--;
      delete data.masks.base.flags.tee;
      data.checksum = fnv1a32(JSON.stringify(data.masks));
      expect(bakedCoverage(scene)).toBeNull();
    });

    it(`mannequin-${id}.glb stays under 600 KiB gzipped and loads cleanly in Three.js GLTFLoader`, async () => {
      const buf = readFileSync(new URL(`../public/models/mannequin-${id}.glb`, import.meta.url));
      const gzBytes = gzipSync(buf, { level: 9 }).length;
      expect(gzBytes).toBeLessThan(600 * 1024);

      const ab = new Uint8Array(buf).buffer;
      const gltf = await new GLTFLoader().parseAsync(ab, '');
      let skinnedCount = 0;
      gltf.scene.traverse((obj) => {
        if (!(obj instanceof THREE.SkinnedMesh)) return;
        skinnedCount++;
        const pos = obj.geometry.getAttribute('position');
        const nor = obj.geometry.getAttribute('normal');
        const sw = obj.geometry.getAttribute('skinWeight');
        expect(pos.count).toBeGreaterThan(0);
        expect(nor.count).toBe(pos.count);
        expect(sw.count).toBe(pos.count);
        // Spot-check normalized skin weights sum to ~1
        for (let i = 0; i < Math.min(20, pos.count); i++) {
          const sum = sw.getX(i) + sw.getY(i) + sw.getZ(i) + sw.getW(i);
          expect(sum).toBeCloseTo(1, 2);
        }
      });
      expect(skinnedCount).toBeGreaterThanOrEqual(10);
    });
  }

  it.each([
    { shoePushes: undefined },
    { shoePushes: [[0, 1]] },
    { shoePushes: [[1, 0]] },
    { shoePushes: [[0, 0], [0, 0]] },
    { shoePushes: [[0, 0, 0, 0, 0]] },
  ])('fits footwear normally for old or invalid push hints: $shoePushes', ({ shoePushes }) => {
    const scene = new THREE.Group();
    const body = new THREE.BufferGeometry();
    body.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
    body.setAttribute('normal', new THREE.Float32BufferAttribute([0, 0, 1], 3));
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0], 3));
    geo.setIndex([0, 0, 0]);
    const shoe = new THREE.Mesh(geo);
    shoe.name = 'G_boots';
    scene.add(new THREE.Mesh(body), shoe);
    const hints = { count: 1, indices: 3, spikes: [], sphere: [0, 0, 0, 42], shoePushes };
    geo.userData.fitHintsV1 = { hints, checksum: fnv1a32(JSON.stringify(hints)) };
    keepGarmentsOutside(scene);
    expect(geo.attributes.position.getZ(0)).toBeCloseTo(0.003, 6);
    if (shoePushes) expect(geo.boundingSphere!.radius).toBe(0);
  });

  it('rescans spikes and bounds when the fitted geometry hints are damaged', () => {
    const scene = new THREE.Group();
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0.01, 0, 0, 2, 0, 0], 3));
    geo.setIndex([0, 1, 2]);
    const shirt = new THREE.Mesh(geo);
    shirt.name = 'G_tee';
    scene.add(shirt);
    const hints = { count: 3, indices: 3, spikes: [], sphere: [0, 0, 0, 42] };
    geo.userData.fitHintsV1 = { hints, checksum: fnv1a32(JSON.stringify(hints)) ^ 1 };
    keepGarmentsOutside(scene);
    expect(geo.attributes.position.getX(2)).toBeCloseTo(0.005);
    expect(geo.boundingSphere!.radius).toBeCloseTo(0.005);
  });
});
