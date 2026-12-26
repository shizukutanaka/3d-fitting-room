import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

/** Bake a set of already-placed meshes into one merged mesh in
 *  `root`'s local space (draw-call budget, WORLD-CLASS M2). The
 *  parts must already sit in root's subtree with their final
 *  transforms; their world matrices are baked into the merged
 *  geometry exactly, so the picture does not change — only the
 *  number of meshes does. The caller removes the original parts
 *  and adds the returned mesh to root. Only for geometry that
 *  never moves again: anything re-laid-out at runtime (the
 *  mirror frame) stays unmerged. */
export function mergeParts(parts: THREE.Mesh[], root: THREE.Object3D, material: THREE.Material): THREE.Mesh {
  root.updateMatrixWorld(true);
  const inv = new THREE.Matrix4().copy(root.matrixWorld).invert();
  const geos = parts.map((p) => {
    const g = new THREE.BufferGeometry().copy(p.geometry);
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(inv, p.matrixWorld));
    return g;
  });
  const merged = mergeGeometries(geos, false);
  for (const g of geos) g.dispose();
  return new THREE.Mesh(merged!, material);
}
