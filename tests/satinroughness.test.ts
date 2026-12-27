import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { SATIN_CAVITY_ROUGHNESS, SATIN_RIDGE_ROUGHNESS, applySatinRoughness, applySkinWrap, satinRoughnessChunk } from '../src/avatar';
import { ROUGHNESS_VARIATION_SIZE, roughnessVariationData } from '../src/textures';

describe('mannequin satin roughness variation', () => {
  it('keeps the stock roughness chunk and adds an AO-driven term', () => {
    const chunk = satinRoughnessChunk();
    expect(chunk.startsWith(THREE.ShaderChunk.roughnessmap_fragment)).toBe(true);
    expect(chunk).toContain('#ifdef USE_AOMAP');
    expect(chunk).toContain('texture2D( aoMap, vAoMapUv )');
  });

  it('dulls crevices and polishes exposed surfaces', () => {
    expect(SATIN_CAVITY_ROUGHNESS).toBeGreaterThan(1);
    expect(SATIN_RIDGE_ROUGHNESS).toBeLessThan(1);
  });

  it('chains after the skin wrap patch', () => {
    const m = new THREE.MeshPhysicalMaterial();
    applySkinWrap(m);
    const key = m.customProgramCacheKey();
    applySatinRoughness(m);
    const shader = { fragmentShader: '#include <lights_physical_pars_fragment>\n#include <roughnessmap_fragment>' };
    m.onBeforeCompile(shader as never, null as never);
    expect(shader.fragmentShader).toContain('skinWrap');
    expect(shader.fragmentShader).toContain('vAoMapUv');
    expect(shader.fragmentShader).not.toContain('#include <roughnessmap_fragment>');
    expect(m.customProgramCacheKey()).toBe(key);
  });
});

describe('roughness variation map', () => {
  const size = ROUGHNESS_VARIATION_SIZE;

  // Original per-pixel interpolation for cloth, satin and an odd-sized tile.
  it.each([
    [23, 0.8, size, '1e2f0d4b3353ab606b65086855d651dccd7b920fb0599476d55e701af77ba449'],
    [41, 0.7, size, '3995189838dce0d17ddb54e09a93809f52a3eb5ffd49978d5cb3727e04591ce1'],
    [0, 0, 127, '23d4655ea6303f98aa202caa310b21c4645765e10e01760be83209dac5583e5f'],
  ] as const)('matches the original RGBA bytes for seed %i', (seed, min, width, expected) => {
    expect(createHash('sha256').update(roughnessVariationData(seed, min, width)).digest('hex')).toBe(expected);
  });

  it('is deterministic per seed', () => {
    expect(roughnessVariationData(3)).toEqual(roughnessVariationData(3));
    expect(roughnessVariationData(3)).not.toEqual(roughnessVariationData(4));
  });

  it('stays between the floor and 1 and actually varies', () => {
    const d = roughnessVariationData(7, 0.7);
    let lo = 255;
    let hi = 0;
    for (let i = 1; i < d.length; i += 4) {
      lo = Math.min(lo, d[i]);
      hi = Math.max(hi, d[i]);
    }
    expect(lo).toBeGreaterThanOrEqual(Math.floor(0.7 * 255));
    expect(hi).toBeLessThanOrEqual(255);
    expect(hi - lo).toBeGreaterThan(20);
  });

  it('tiles without a seam', () => {
    const d = roughnessVariationData(9);
    const px = (x: number, y: number) => d[(y * size + x) * 4 + 1];
    for (let y = 0; y < size; y += 16) expect(Math.abs(px(0, y) - px(size - 1, y))).toBeLessThan(8);
    for (let x = 0; x < size; x += 16) expect(Math.abs(px(x, 0) - px(x, size - 1))).toBeLessThan(8);
  });
});
