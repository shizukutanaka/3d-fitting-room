import { createHash } from 'node:crypto';
import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { creaseNormalChunk, openEdgeUvs } from '../src/avatar';
import { GARMENT_NORMAL_SIZE, garmentNormalData } from '../src/textures';
import { garmentNormalBatch } from '../src/clothNormals';
import { fnv1a32 } from '../src/genetics';

const S = GARMENT_NORMAL_SIZE;
const at = (d: Uint8Array, x: number, y: number) => {
  const o = (y * S + x) * 4;
  return [d[o] / 255 * 2 - 1, d[o + 1] / 255 * 2 - 1, d[o + 2] / 255 * 2 - 1];
};

describe('garment wrinkle and hem normal maps (backlog #10)', () => {
  // Reference bytes from the full, unmirrored wrinkle pass, including
  // small tiles where opposite offsets can wrap onto the same texel.
  it.each([
    [32, '24b11c029d0e15598a2b86468ea15aa512f4f04e5457fdadb946c81d4a4ef963'],
    [55, '446ab76281e136dc3716a38049933bcbcfc472a269164a52dd61868a9d814636'],
    [256, 'c80931426f6d70867edbef91a17f33f892f541e99771fb3df2553b15f24687ce'],
  ] as const)('matches the original wrinkle bytes at size %i', (size, expected) => {
    expect(createHash('sha256').update(garmentNormalData([], 5, size)).digest('hex')).toBe(expected);
  });

  it('keeps each worker map independent and byte-identical to the original with wrapped and zero-length hems', () => {
    const edges = [0, 0.5, 1, 0.5, 0.96, 0.94, 1.1, 1.08, 0.1, 0.2, 0.1, 0.2];
    const inputs = [{ edges, seed: 323245 }, { edges, seed: 705939967 }, { edges: [], seed: 5 }];
    const maps = garmentNormalBatch(inputs);
    expect(new Set(maps.map((map) => map.buffer)).size).toBe(inputs.length);
    expect(maps.map((map) => createHash('sha256').update(map).digest('hex'))).toEqual([
      'df3f05b52fe6becc42f611370dbaf152c56a76a0a86dc265bc889a17aad49668',
      '0992e8f67fed1082a45e32591d632342dce5b9113049ee255fa64c17a8ae5c77',
      'c80931426f6d70867edbef91a17f33f892f541e99771fb3df2553b15f24687ce',
    ]);
    inputs.forEach(({ edges, seed }, i) => {
      expect(Buffer.compare(maps[i], garmentNormalData(edges, seed))).toBe(0);
    });
  });

  it('is deterministic per seed and differs between seeds', () => {
    expect(garmentNormalData([], 5)).toEqual(garmentNormalData([], 5));
    expect(garmentNormalData([], 5)).not.toEqual(garmentNormalData([], 6));
  });

  it('holds unit normals that face outward, with flat areas and creased areas', () => {
    const d = garmentNormalData([], 5);
    let flat = 0;
    let creased = 0;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const [nx, ny, nz] = at(d, x, y);
        expect(Math.hypot(nx, ny, nz)).toBeGreaterThan(0.97);
        expect(Math.hypot(nx, ny, nz)).toBeLessThan(1.03);
        expect(nz).toBeGreaterThan(0.5);
        if (Math.hypot(nx, ny) < 0.02) flat++;
        if (Math.hypot(nx, ny) > 0.1) creased++;
      }
    }
    expect(flat / (S * S)).toBeGreaterThan(0.2);
    expect(creased / (S * S)).toBeGreaterThan(0.02);
  });

  it('raises a ridge along a hem edge: normals lean away from it on both sides', () => {
    // A hem along v = 0.5; no wrinkles are subtracted out, so compare
    // against the same seed without the hem.
    const withHem = garmentNormalData([0, 0.5, 1, 0.5], 5);
    const without = garmentNormalData([], 5);
    const y = S / 2;
    let below = 0;
    let above = 0;
    for (let x = 0; x < S; x++) {
      below += at(withHem, x, y - 1)[1] - at(without, x, y - 1)[1];
      above += at(withHem, x, y + 1)[1] - at(without, x, y + 1)[1];
    }
    expect(below / S).toBeLessThan(-0.05);
    expect(above / S).toBeGreaterThan(0.05);
    // Far from the hem nothing changes.
    for (let x = 0; x < S; x += 7) expect(at(withHem, x, 10)).toEqual(at(without, x, 10));
  });

  it.each([S, 127])('wraps hem edges whose UVs lie outside 0..1 at size %i', (size) => {
    expect(garmentNormalData([1.25, -0.25, 1.5, -0.25], 5, size))
      .toEqual(garmentNormalData([0.25, 0.75, 0.5, 0.75], 5, size));
  });

  it('finds open edges only, ignoring UV seams', () => {
    // Two triangles forming a quad; the shared diagonal is split into
    // separate vertices with different UVs (a UV seam).
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 1, 1, 0, 0, 1, 0], 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0.1, 0, 0.9, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 3, 4, 5]);
    // Welded endpoints still use their own triangle's texture coordinates.
    const expected = [
      0, 0, 1, 0, 1, 0, 1, 1,
      Math.fround(0.9), 1, 0, 1, 0, 1, Math.fround(0.1), 0,
    ];
    expect(openEdgeUvs(g)).toEqual(expected);
    for (const bits of ['bad!', '', 'AAAA']) {
      g.userData.openEdgesV1 = { bits, count: 6, checksum: fnv1a32(bits) };
      expect(openEdgeUvs(g)).toEqual(expected);
    }
    const bits = 'AA==';
    g.userData.openEdgesV1 = { bits, count: 6, checksum: fnv1a32(bits) ^ 1 };
    expect(openEdgeUvs(g)).toEqual(expected);
    g.userData.openEdgesV1 = { bits, count: 3, checksum: fnv1a32(bits) };
    expect(openEdgeUvs(g)).toEqual(expected);
  });

  it('applies the weave bump on top of the mapped normal', () => {
    const stock = THREE.ShaderChunk.normal_fragment_maps;
    const patched = creaseNormalChunk();
    expect(stock).toContain('#elif defined( USE_BUMPMAP )');
    expect(patched).not.toContain('#elif defined( USE_BUMPMAP )');
    expect(patched).toContain('#endif\n#if defined( USE_BUMPMAP )');
    expect((patched.match(/#if/g) ?? []).length).toBe((patched.match(/#endif/g) ?? []).length);
  });
});
