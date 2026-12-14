import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { frameFlatCamera } from '../src/scene';
import { HEIGHT_MAX, HEIGHT_MIN } from '../src/character';
import { WORLD_SCALE_MAX, WORLD_SCALE_MIN } from '../src/bodyscale';

const stages = [[320, 416], [390, 390], [408, 315], [930, 706], [520, 980]];

describe('flat fitting stage', () => {
  it('preserves the orbit and the square photo crop across resizes', () => {
    const camera = new PerspectiveCamera(40, 1);
    camera.position.set(1.4, 1.2, 2.9);
    camera.lookAt(0, 0.9, 0);
    camera.updateMatrixWorld();
    const position = camera.position.clone();
    const rotation = camera.quaternion.clone();
    const point = new Vector3(0.3, 1.35, 0);
    const expected = point.clone().project(camera);
    for (const [w, h] of stages) {
      frameFlatCamera(camera, w, h);
      const actual = point.clone().project(camera);
      expect(camera.position).toEqual(position);
      expect(camera.quaternion.equals(rotation)).toBe(true);
      expect(actual.x * w / Math.min(w, h)).toBeCloseTo(expected.x);
      expect(actual.y * h / Math.min(w, h)).toBeCloseTo(expected.y);
    }
  });

  it.each(stages)('keeps hat and shoes inside the %i × %i stage and card', (w, h) => {
    const camera = new PerspectiveCamera();
    frameFlatCamera(camera, w, h);
    for (const height of [HEIGHT_MIN, HEIGHT_MAX]) {
      for (const scale of [WORLD_SCALE_MIN, WORLD_SCALE_MAX]) {
        camera.position.set(0, height * 0.76, 3.9).divideScalar(scale);
        camera.lookAt(0, height * 0.54 / scale, 0);
        camera.updateMatrixWorld();
        for (const y of [0, height + 0.12]) {
          const p = new Vector3(0, y, 0.2).project(camera);
          expect(Math.abs(p.y) * h / Math.min(w, h)).toBeLessThan(1);
        }
      }
    }
  });
});
