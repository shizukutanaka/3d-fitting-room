import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { describe, expect, it } from 'vitest';
import { materialTextures, warmUpScene, type WarmupRenderer } from '../src/warmup';

function tex(): THREE.Texture {
  const t = new THREE.Texture();
  (t as { image: unknown }).image = { width: 4, height: 4 };
  return t;
}

function setup() {
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera();
  const shared = tex();
  const worn = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshPhysicalMaterial({ map: shared }));
  const hiddenBump = tex();
  const hidden = new THREE.Mesh(
    new THREE.BufferGeometry(),
    new THREE.MeshPhysicalMaterial({ map: shared, bumpMap: hiddenBump }),
  );
  hidden.visible = false;
  scene.add(worn, hidden);
  const extraTex = tex();
  const extras = new THREE.Group();
  const extraMesh = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial({ map: extraTex }));
  extras.add(extraMesh);
  return { scene, camera, worn, hidden, hiddenBump, shared, extras, extraTex, extraMesh };
}

function fakeRenderer(scene: THREE.Scene, compile: () => Promise<unknown> = () => Promise.resolve()) {
  const calls: string[] = [];
  const inited: THREE.Texture[] = [];
  const visibleAt: Record<string, number> = {};
  const count = () => {
    let n = 0;
    scene.traverseVisible((o) => {
      if (o instanceof THREE.Mesh) n += 1;
    });
    return n;
  };
  const renderer: WarmupRenderer = {
    initTexture: (t) => {
      calls.push('init');
      inited.push(t);
    },
    compileAsync: () => {
      calls.push('compile');
      visibleAt.compile = count();
      return compile();
    },
    render: () => {
      calls.push('render');
      visibleAt.render ??= count();
      visibleAt.lastRender = count();
    },
  };
  return { renderer, calls, inited, visibleAt };
}

describe('shader / texture warm-up', () => {
  it.each(['flat', 'error', 'xr', 'offscreen'])('limits only the hidden flat frame and restores viewports and draw ranges (%s)', async (mode) => {
    const { scene, camera, hidden } = setup();
    const mirror = new Reflector(new THREE.PlaneGeometry(), { textureWidth: 1024, textureHeight: 1024 });
    scene.add(mirror);
    const target = mirror.getRenderTarget();
    const viewport = new THREE.Vector4(4, 8, 1280, 720);
    const initial = viewport.clone();
    const reflected = target.viewport.clone();
    const geometry = new THREE.PlaneGeometry(1, 1, 4, 4);
    geometry.setDrawRange(6, 18);
    hidden.geometry = geometry;
    hidden.castShadow = true;
    const shared = new THREE.Mesh(geometry);
    const grouped = new THREE.Mesh(new THREE.BoxGeometry(), [new THREE.MeshBasicMaterial(), hidden.material]);
    const empty = new THREE.Mesh(new THREE.PlaneGeometry());
    empty.geometry.setDrawRange(0, 0);
    scene.add(shared, grouped, empty);
    const { renderer } = fakeRenderer(scene, async () => {
      expect(viewport).toEqual(initial);
      expect(target.viewport).toEqual(reflected);
      expect(geometry.drawRange).toEqual({ start: 6, count: 18 });
    });
    Object.setPrototypeOf(renderer, THREE.WebGLRenderer.prototype);
    Object.assign(renderer, {
      xr: { isPresenting: mode === 'xr' },
      getRenderTarget: () => mode === 'offscreen' ? target : null,
      getViewport: (v: THREE.Vector4) => v.copy(viewport),
      setViewport: (v: THREE.Vector4) => viewport.copy(v),
    });
    renderer.render = () => {
      const small = mode === 'flat' || mode === 'error';
      const tile = new THREE.Vector4(0, 0, 32, 32);
      expect(viewport).toEqual(small ? tile : initial);
      expect(target.viewport).toEqual(small ? tile : reflected);
      expect(target.width).toBe(1024);
      expect(geometry.drawRange).toEqual({ start: 6, count: small ? 3 : 18 });
      expect(geometry.index!.count).toBe(96);
      expect(grouped.geometry.drawRange.count).toBe(Infinity);
      expect(empty.geometry.drawRange.count).toBe(0);
      expect(mirror.geometry.drawRange.count).toBe(small ? 3 : Infinity);
      if (mode === 'error') throw new Error('draw failed');
    };
    const warm = warmUpScene(renderer, scene, camera, { reveal: [hidden] });
    if (mode === 'error') await expect(warm).rejects.toThrow('draw failed');
    else expect((await warm).compiled).toBe(true);
    expect(viewport).toEqual(initial);
    expect(target.viewport).toEqual(reflected);
    expect(geometry.drawRange).toEqual({ start: 6, count: 18 });
    expect(mirror.geometry.drawRange.count).toBe(Infinity);
  });

  it('reveals hidden garments and extras, uploads each texture once, compiles, renders, then restores', async () => {
    const s = setup();
    const f = fakeRenderer(s.scene);
    const stats = await warmUpScene(f.renderer, s.scene, s.camera, { reveal: [s.hidden, s.worn], extras: s.extras });
    expect(f.visibleAt.compile).toBe(3);
    expect(f.visibleAt.render).toBe(3);
    expect(new Set(f.inited)).toEqual(new Set([s.shared, s.hiddenBump, s.extraTex]));
    expect(f.inited).toHaveLength(3);
    // Textures first, then compile, then one frame.
    expect(f.calls).toEqual(['init', 'init', 'init', 'compile', 'render']);
    expect(stats).toMatchObject({ materials: 3, textures: 3, compiled: true });
    expect(s.hidden.visible).toBe(false);
    expect(s.worn.visible).toBe(true);
    expect(s.extras.parent).toBeNull();
  });

  it('still renders the warm frame and restores when compilation fails', async () => {
    const s = setup();
    const f = fakeRenderer(s.scene, () => Promise.reject(new Error('lost context')));
    const stats = await warmUpScene(f.renderer, s.scene, s.camera, { reveal: [s.hidden], extras: s.extras });
    expect(stats.compiled).toBe(false);
    expect(f.calls.at(-1)).toBe('render');
    expect(s.hidden.visible).toBe(false);
    expect(s.extras.parent).toBeNull();
  });

  it('does not wait forever for a compile that never settles', async () => {
    const s = setup();
    const f = fakeRenderer(s.scene, () => new Promise(() => undefined));
    const stats = await warmUpScene(f.renderer, s.scene, s.camera, { reveal: [s.hidden], timeoutMs: 20 });
    expect(stats.compiled).toBe(false);
    expect(s.hidden.visible).toBe(false);
  });

  it('restores visibility when the renderer throws', async () => {
    const s = setup();
    const f = fakeRenderer(s.scene);
    f.renderer.render = () => {
      throw new Error('boom');
    };
    await expect(warmUpScene(f.renderer, s.scene, s.camera, { reveal: [s.hidden], extras: s.extras })).rejects.toThrow('boom');
    expect(s.hidden.visible).toBe(false);
    expect(s.extras.parent).toBeNull();
  });

  it('skips textures without an image and render-target textures', () => {
    const empty = new THREE.Texture();
    (empty as { image: unknown }).image = null;
    const rt = new THREE.WebGLRenderTarget(2, 2);
    const ok = tex();
    const m = new THREE.MeshPhysicalMaterial({ map: empty, bumpMap: ok, envMap: rt.texture });
    const into = new Set<THREE.Texture>();
    materialTextures(m, into);
    expect([...into]).toEqual([ok]);
  });

  it('selects a depth program for every shadow draw in a single warm frame', async () => {
    const { scene, camera, worn, hidden, extras, extraMesh } = setup();
    const skinned = new THREE.SkinnedMesh(new THREE.BufferGeometry(), new THREE.MeshStandardMaterial());
    const wall = new THREE.Mesh();
    scene.add(skinned, wall);
    const casters = [worn, hidden, skinned, extraMesh];
    for (const mesh of casters) mesh.castShadow = true;
    const wallHook = wall.onBeforeShadow;
    const original = casters.map((mesh) => mesh.onBeforeShadow);
    const depth = new THREE.MeshDepthMaterial();
    const versions: number[] = [];
    const { renderer } = fakeRenderer(scene);
    renderer.shadowMap = { needsUpdate: false };
    let frames = 0;
    renderer.render = () => {
      frames++;
      expect(renderer.shadowMap?.needsUpdate).toBe(true);
      expect(wall.onBeforeShadow).toBe(wallHook);
      scene.traverseVisible((obj) => {
        if (!(obj instanceof THREE.Mesh) || !obj.castShadow) return;
        // A mesh can issue multiple shadow draws, one per material group.
        for (let i = 0; i < (obj === hidden ? 2 : 1); i++) {
          obj.onBeforeShadow(renderer as THREE.WebGLRenderer, scene, camera, camera, obj.geometry, depth, new THREE.Group());
          versions.push(depth.version);
        }
      });
    };
    await warmUpScene(renderer, scene, camera, { reveal: [hidden], extras });
    expect(frames).toBe(1);
    expect(versions).toEqual([1, 2, 3, 4, 5]);
    casters.forEach((mesh, i) => expect(mesh.onBeforeShadow).toBe(original[i]));
    expect(hidden.visible).toBe(false);
    expect(extras.parent).toBeNull();
  });

  it('calls the original shadow hook with its receiver and restores it even if it throws', async () => {
    const { scene, camera, worn, hidden } = setup();
    worn.castShadow = hidden.castShadow = true;
    const depth = new THREE.MeshDepthMaterial();
    const original = function (this: THREE.Mesh, ...args: Parameters<THREE.Mesh['onBeforeShadow']>) {
      expect(this).toBe(worn);
      expect(args[5]).toBe(depth);
      throw new Error('shadow failed');
    };
    worn.onBeforeShadow = original;
    const hiddenHook = hidden.onBeforeShadow;
    const { renderer } = fakeRenderer(scene);
    renderer.render = () => {
      worn.onBeforeShadow(renderer as THREE.WebGLRenderer, scene, camera, camera, worn.geometry, depth, new THREE.Group());
    };
    await expect(warmUpScene(renderer, scene, camera, { reveal: [hidden] })).rejects.toThrow('shadow failed');
    expect(worn.onBeforeShadow).toBe(original);
    expect(hidden.onBeforeShadow).toBe(hiddenHook);
    expect(hidden.visible).toBe(false);
  });
});
