import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { describe, expect, it, vi } from 'vitest';
import { limitMirrorFill, MIRROR_FLAT_PX, MIRROR_XR_PX } from '../src/scene';

function setup() {
  const scene = new THREE.Scene();
  const mirror = new Reflector(new THREE.PlaneGeometry(1.5, 2.36), {
    textureWidth: MIRROR_FLAT_PX,
    textureHeight: MIRROR_FLAT_PX,
  });
  mirror.position.set(0, 1.43, -2.575);
  mirror.updateMatrixWorld();
  limitMirrorFill(mirror);
  const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 60);
  camera.position.set(0, 1.32, 3.9);
  camera.lookAt(0, 0.94, 0);
  const target = mirror.getRenderTarget();
  const renderer = {
    getCurrentViewport: (v: THREE.Vector4) => v.set(0, 0, 320, 320),
    getRenderTarget: () => null,
    setRenderTarget: () => {},
    state: { buffers: { depth: { setMask: () => {} } } },
    xr: { enabled: false },
    shadowMap: { autoUpdate: false },
    render: vi.fn(),
  } as unknown as THREE.WebGLRenderer;
  function draw() {
    camera.updateMatrixWorld();
    mirror.onBeforeRender(renderer, scene, camera, mirror.geometry, mirror.material as THREE.Material, new THREE.Group());
  }
  return { camera, mirror, target, draw, render: renderer.render };
}

describe('mirror fill bounds', () => {
  it('skips the reflection when only the bounding sphere is on screen and resumes on return', () => {
    const { camera, mirror, draw, render } = setup();
    camera.position.set(3.9, 1.32, 0);
    camera.lookAt(0, 0.94, 0);
    draw();
    const clip = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    expect(new THREE.Frustum().setFromProjectionMatrix(clip).intersectsObject(mirror)).toBe(true);
    expect(render).not.toHaveBeenCalled();
    camera.position.set(0, 1.32, 3.9);
    camera.lookAt(0, 0.94, 0);
    draw();
    expect(render).toHaveBeenCalledOnce();
  });

  it('uses the display projection of each eye, not the reflected projection, at the glass edge', () => {
    const { camera, mirror, draw, render } = setup();
    camera.rotation.set(0, 0, 0);
    const distance = camera.position.z - mirror.position.z;
    camera.position.x = 0.75 + distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    camera.projectionMatrix.elements[8] = 0.08;
    draw();
    expect(render).not.toHaveBeenCalled();
    camera.projectionMatrix.elements[8] = -0.08;
    draw();
    expect(render).toHaveBeenCalledOnce();
  });

  it('resumes when a taller mirror just enters the bottom of the view', () => {
    const { camera, mirror, draw, render } = setup();
    camera.rotation.set(0, 0, 0);
    const distance = camera.position.z - mirror.position.z;
    camera.position.y = 2.65 + distance * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    draw();
    expect(render).not.toHaveBeenCalled();
    mirror.geometry = new THREE.PlaneGeometry(1.5, 2.57);
    mirror.position.y = 0.25 + 2.57 / 2;
    mirror.updateMatrixWorld();
    draw();
    expect(render).toHaveBeenCalledOnce();
  });

  it('clips the warm reflection within its viewport, then returns to full-size coordinates', () => {
    const { target, draw } = setup();
    target.viewport.set(0, 0, 32, 32);
    draw();
    const { x, y, z, w } = target.scissor;
    expect(z * w).toBeGreaterThan(0);
    expect(x + z).toBeLessThanOrEqual(32);
    expect(y + w).toBeLessThanOrEqual(32);
    target.viewport.set(0, 0, target.width, target.height);
    draw();
    expect(target.scissor.z).toBeGreaterThan(32);
    expect(target.scissor.w).toBeGreaterThan(32);
  });

  it('keeps the full viewport but shades less than a fifth of the target at home', () => {
    const { target, draw, render } = setup();
    draw();
    expect(render).toHaveBeenCalledOnce();
    expect(target.depthBuffer).toBe(true);
    expect(target.resolveDepthBuffer).toBe(false);
    expect(target.scissorTest).toBe(true);
    expect(target.viewport.toArray()).toEqual([0, 0, MIRROR_FLAT_PX, MIRROR_FLAT_PX]);
    expect(target.scissor.z * target.scissor.w).toBeLessThan(target.width * target.height / 5);
  });

  it('covers the actual Reflector shader samples for both off-axis eyes and after resizing the glass', () => {
    const { camera, mirror, target, draw } = setup();
    draw();
    mirror.geometry = new THREE.PlaneGeometry(1.5, 2.57);
    target.setSize(MIRROR_XR_PX, MIRROR_XR_PX);
    camera.fov = 78;
    camera.updateProjectionMatrix();
    const starts = [];
    for (const sign of [-1, 1]) {
      camera.position.set(0.5 + sign * 0.032, 1.6, 1.9);
      camera.lookAt(0, 1.2, 0);
      camera.rotateZ(0.15);
      camera.projectionMatrix.elements[8] = sign * 0.09;
      draw();
      const { x, y, z: width, w: height } = target.scissor;
      expect(target.scissorTest).toBe(true);
      starts.push(x);
      const matrix = (mirror.material as THREE.ShaderMaterial).uniforms.textureMatrix.value;
      const vertices = mirror.geometry.getAttribute('position');
      for (let i = 0; i < vertices.count; i++) {
        const uv = new THREE.Vector3().fromBufferAttribute(vertices, i).applyMatrix4(matrix);
        const u = uv.x * target.width;
        const v = uv.y * target.height;
        expect(Math.min(u - x, x + width - u, v - y, y + height - v)).toBeGreaterThanOrEqual(3);
      }
    }
    expect(starts[0]).not.toBe(starts[1]);
  });

  it('falls back to the whole texture when the glass crosses behind the eye', () => {
    const { camera, mirror, target, draw } = setup();
    draw();
    camera.position.copy(mirror.position).add(new THREE.Vector3(0, 0, 0.1));
    camera.rotation.set(0, Math.PI / 3, 0);
    draw();
    expect(target.scissorTest).toBe(false);
    camera.rotation.set(0, 0, 0);
    draw();
    expect(target.scissor.toArray()).toEqual([0, 0, target.width, target.height]);
  });
});
