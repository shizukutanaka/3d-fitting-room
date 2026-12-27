// Procedural textures, all generated on a 2D canvas at runtime —
// no image files, no downloads, so the license ledger stays clean
// (see docs/DESIGN.md). These carry the "real-ish" material quality:
// fabric weave, wood grain, plaster, pebbled leather. Color maps are
// kept near-neutral so the material color can tint them.

import * as THREE from 'three';
import { GARMENT_NORMAL_SIZE, rng } from './clothNormals';
export { GARMENT_NORMAL_SIZE, GARMENT_NORMAL_TEXEL_M, garmentNormalData } from './clothNormals';

/** White multiplies colour and roughness by one. Use the same texel
 *  for plain surfaces that can share an existing mapped shader. */
export const neutralMap = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
neutralMap.needsUpdate = true;

function canvasTexture(
  size: number,
  draw: (ctx: CanvasRenderingContext2D, size: number) => void,
  opts: { srgb?: boolean; repeat?: [number, number] } = {},
): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = size;
  c.height = size;
  const ctx = c.getContext('2d')!;
  draw(ctx, size);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  if (opts.srgb) tex.colorSpace = THREE.SRGBColorSpace;
  if (opts.repeat) tex.repeat.set(opts.repeat[0], opts.repeat[1]);
  tex.anisotropy = 4;
  return tex;
}

function speckle(
  ctx: CanvasRenderingContext2D,
  size: number,
  count: number,
  rand: () => number,
  style: (a: number) => string,
  rMin: number,
  rMax: number,
): void {
  for (let i = 0; i < count; i++) {
    const r = rMin + rand() * (rMax - rMin);
    ctx.fillStyle = style(0.03 + rand() * 0.08);
    ctx.beginPath();
    ctx.ellipse(rand() * size, rand() * size, r, r * (0.4 + rand() * 0.6), rand() * Math.PI, 0, Math.PI * 2);
    ctx.fill();
  }
}

export interface MapBump {
  map: THREE.Texture;
  bump: THREE.Texture;
}

// A Three.js clone shares the immutable canvas Source (and the GPU
// upload for matching sampler settings), but has its own UV transform
// and flipY. Keep the originals private so no caller changes defaults.
let woven: MapBump | undefined;
let leather: MapBump | undefined;
let ribbed: THREE.Texture | undefined;

function tiled(source: THREE.Texture, repeat: [number, number]): THREE.Texture {
  const view = source.clone();
  view.repeat.set(...repeat);
  return view;
}

/** Woven cloth: fine cross-hatch threads. Near-white map so the
 *  outfit color tints it; the bump carries the weave relief. */
export function fabricTextures(repeat: [number, number] = [3, 3]): MapBump {
  woven ??= drawFabric();
  return { map: tiled(woven.map, repeat), bump: tiled(woven.bump, repeat) };
}

function drawFabric(): MapBump {
  const drawMap = (ctx: CanvasRenderingContext2D, size: number) => {
    ctx.fillStyle = '#f4f1ec';
    ctx.fillRect(0, 0, size, size);
    const rand = rng(11);
    for (let y = 0; y < size; y += 2) {
      ctx.fillStyle = `rgba(120,110,100,${0.05 + rand() * 0.06})`;
      ctx.fillRect(0, y, size, 1);
    }
    for (let x = 0; x < size; x += 2) {
      ctx.fillStyle = `rgba(255,255,255,${0.05 + rand() * 0.05})`;
      ctx.fillRect(x, 0, 1, size);
    }
    speckle(ctx, size, 500, rand, (a) => `rgba(105,95,85,${a})`, 0.6, 1.8);
  };
  const drawBump = (ctx: CanvasRenderingContext2D, size: number) => {
    ctx.fillStyle = '#808080';
    ctx.fillRect(0, 0, size, size);
    for (let y = 0; y < size; y += 3) {
      ctx.fillStyle = y % 6 === 0 ? '#a8a8a8' : '#5c5c5c';
      ctx.fillRect(0, y, size, 1.4);
    }
    for (let x = 0; x < size; x += 3) {
      ctx.fillStyle = x % 6 === 0 ? 'rgba(168,168,168,0.55)' : 'rgba(92,92,92,0.55)';
      ctx.fillRect(x, 0, 1.4, size);
    }
  };
  return {
    map: canvasTexture(256, drawMap, { srgb: true }),
    bump: canvasTexture(256, drawBump),
  };
}

/** Hair strands: fine vertical streaks used as a faint color map and
 *  a stronger bump map. The near-white map lets the material color tint it.
 *  Data textures keep avatar construction usable in DOM-less tests. */
export function hairTextures(): MapBump {
  const size = 256;
  const make = (base: number, amp: number, srgb = false) => {
    const data = new Uint8Array(size * size * 4);
    const rand = rng(37);
    const columns = new Uint8Array(size);
    for (let x = 0; x < size; x++) {
      const v = Math.max(0, Math.min(255, Math.round(base + (rand() - 0.5) * amp * 255)));
      const w = 1 + Math.floor(rand() * 2);
      columns.fill(v, x, Math.min(size, x + w));
      x += w - 1;
    }
    for (let i = 0; i < 42; i++) columns[Math.floor(rand() * size)] = Math.max(0, base - 45 - rand() * 35);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const p = (y * size + x) * 4;
        const v = columns[x];
        data[p] = v;
        data[p + 1] = v;
        data[p + 2] = v;
        data[p + 3] = 255;
      }
    }
    const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 1);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    tex.anisotropy = 4;
    if (srgb) tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
  };
  return { map: make(247, 0.15, true), bump: make(128, 0.8) };
}

/** Grayscale iris detail: the material color tints the light iris
 *  fibers, while the pupil and limbal ring stay dark. Data texture so
 *  avatar construction also works without a DOM. */
export function irisTexture(): THREE.DataTexture {
  const size = 128;
  const data = new Uint8Array(size * size * 4);
  const rand = rng(53);
  const fibers = Array.from({ length: 36 }, () => 0.72 + rand() * 0.42);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = (x + 0.5) / size * 2 - 1;
      const ny = (y + 0.5) / size * 2 - 1;
      const r = Math.hypot(nx, ny);
      const a = Math.atan2(ny, nx);
      let v = 235;
      if (r > 0.82) v = 24;
      else if (r < 0.23) v = 8;
      else {
        const spoke = Math.abs(Math.sin(a * 18 + Math.sin(r * 15) * 0.7));
        const fiber = fibers[Math.floor(((a + Math.PI) / (Math.PI * 2)) * fibers.length) % fibers.length];
        v = Math.max(0, Math.min(255, Math.round((150 + 85 * spoke) * fiber * (0.78 + r * 0.24))));
      }
      const p = (y * size + x) * 4;
      data[p] = v;
      data[p + 1] = v;
      data[p + 2] = v;
      data[p + 3] = 255;
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** Oak floor planks with grain streaks. This one carries real color
 *  (used with a white material color). */
export function woodFloorTexture(): THREE.Texture {
  return canvasTexture(
    512,
    (ctx, size) => {
      const rand = rng(41);
      const plankH = size / 4;
      for (let p = 0; p < 4; p++) {
        const tone = 0.9 + rand() * 0.2;
        const r = Math.round(178 * tone);
        const g = Math.round(138 * tone);
        const b = Math.round(98 * tone);
        ctx.fillStyle = `rgb(${r},${g},${b})`;
        ctx.fillRect(0, p * plankH, size, plankH);
        // grain: long wavy streaks
        for (let i = 0; i < 46; i++) {
          const y0 = p * plankH + rand() * plankH;
          ctx.strokeStyle = `rgba(110,74,44,${0.05 + rand() * 0.13})`;
          ctx.lineWidth = 0.6 + rand() * 1.6;
          ctx.beginPath();
          ctx.moveTo(0, y0);
          for (let x = 0; x <= size; x += 32) {
            ctx.lineTo(x, y0 + Math.sin(x * 0.02 + i) * 2.2 + (rand() - 0.5) * 2);
          }
          ctx.stroke();
        }
        // plank seams + a butt joint per plank
        ctx.fillStyle = 'rgba(70,45,26,0.55)';
        ctx.fillRect(0, p * plankH, size, 2);
        const joint = rand() * size;
        ctx.fillRect(joint, p * plankH, 2, plankH);
      }
    },
    { srgb: true, repeat: [2.5, 2.5] },
  );
}

/** Warm plaster wall: near-flat with fine noise. */
export function plasterTexture(): THREE.Texture {
  return canvasTexture(
    256,
    (ctx, size) => {
      ctx.fillStyle = '#efe7db';
      ctx.fillRect(0, 0, size, size);
      const rand = rng(53);
      speckle(ctx, size, 1500, rand, (a) => `rgba(190,175,155,${a * 0.6})`, 0.5, 2.2);
      speckle(ctx, size, 900, rand, (a) => `rgba(255,252,246,${a})`, 0.5, 2);
    },
    { srgb: true, repeat: [3, 1.5] },
  );
}

/** Pebbled leather for the bag: cellular bumps. */
export function leatherTextures(): MapBump {
  leather ??= drawLeather();
  return { map: leather.map.clone(), bump: leather.bump.clone() };
}

function drawLeather(): MapBump {
  const drawBump = (ctx: CanvasRenderingContext2D, size: number) => {
    ctx.fillStyle = '#6f6f6f';
    ctx.fillRect(0, 0, size, size);
    const rand = rng(67);
    for (let i = 0; i < 2400; i++) {
      const r = 2 + rand() * 4;
      const x = rand() * size;
      const y = rand() * size;
      const grad = ctx.createRadialGradient(x, y, 0, x, y, r);
      grad.addColorStop(0, 'rgba(255,255,255,0.5)');
      grad.addColorStop(0.75, 'rgba(128,128,128,0.12)');
      grad.addColorStop(1, 'rgba(0,0,0,0.4)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  };
  const drawMap = (ctx: CanvasRenderingContext2D, size: number) => {
    ctx.fillStyle = '#f5efe8';
    ctx.fillRect(0, 0, size, size);
    const rand = rng(71);
    speckle(ctx, size, 700, rand, (a) => `rgba(120,90,60,${a * 0.55})`, 0.6, 2.4);
  };
  return {
    map: canvasTexture(256, drawMap, { srgb: true, repeat: [2, 2] }),
    bump: canvasTexture(256, drawBump, { repeat: [2, 2] }),
  };
}

/** Ribbed knit bump (beanie band, cuffs). */
export function ribbedBump(repeat: [number, number] = [10, 1]): THREE.Texture {
  ribbed ??= canvasTexture(
    128,
    (ctx, size) => {
      ctx.fillStyle = '#808080';
      ctx.fillRect(0, 0, size, size);
      for (let x = 0; x < size; x += 8) {
        ctx.fillStyle = '#b2b2b2';
        ctx.fillRect(x, 0, 3.4, size);
        ctx.fillStyle = '#4a4a4a';
        ctx.fillRect(x + 4.4, 0, 2.2, size);
      }
    },
  );
  return tiled(ribbed, repeat);
}

/** garmentNormalData as a repeating, mipmapped texture. */
export function garmentNormalTexture(data: Uint8Array<ArrayBuffer>): THREE.DataTexture {
  const tex = new THREE.DataTexture(data, GARMENT_NORMAL_SIZE, GARMENT_NORMAL_SIZE, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Resolution of the procedural contact/blob shadow texture. */
export const BLOB_SHADOW_SIZE = 128;

/** Radial RGBA contact-shadow map (backlog #18): warm charcoal at the
 *  center with a smooth Gaussian-like falloff that reaches zero well
 *  before the quad boundary so no hard square edge ever shows. */
export function blobShadowData(size = BLOB_SHADOW_SIZE): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(size * size * 4);
  const half = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = (x - half) / half;
      const dy = (y - half) / half;
      const r = Math.hypot(dx, dy);
      let alpha = 0;
      if (r < 1) {
        const t = Math.max(0, Math.min(1, (1 - r) / 0.35));
        const edge = t * t * (3 - 2 * t);
        alpha = Math.exp(-3.2 * r * r) * edge;
      }
      const o = (y * size + x) * 4;
      out[o] = 32;
      out[o + 1] = 26;
      out[o + 2] = 20;
      out[o + 3] = Math.round(alpha * 255);
    }
  }
  return out;
}

/** Clamped, mipmapped contact-shadow texture built from blobShadowData. */
export function blobShadowTexture(): THREE.DataTexture {
  const tex = new THREE.DataTexture(blobShadowData(), BLOB_SHADOW_SIZE, BLOB_SHADOW_SIZE, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/** Resolution of the tiling roughness-variation map. */
export const ROUGHNESS_VARIATION_SIZE = 128;

/** Tiling roughness multiplier (read from the green channel, as
 *  three.js and glTF do): smooth multi-octave value noise between
 *  `min` and 1, so a surface's roughness breaks up into soft polished
 *  and duller patches instead of one flat value. Wraps seamlessly. */
export function roughnessVariationData(seed: number, min = 0.72, size = ROUGHNESS_VARIATION_SIZE): Uint8Array<ArrayBuffer> {
  const rand = rng(seed);
  const smooth = (t: number) => t * t * (3 - 2 * t);
  const values = new Float64Array(size * size);
  function addOctave(cells: number, weight: number) {
    const grid = Array.from({ length: cells * cells }, rand);
    // Interpolate each lattice row once, then reuse it across pixel rows.
    // Keep both passes in double precision until the final byte rounding.
    const rows = new Float64Array(size * cells);
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells;
      const left = Math.floor(fx);
      const right = (left + 1) % cells;
      const tx = smooth(fx - left);
      for (let j = 0; j < cells; j++) {
        rows[j * size + x] = grid[j * cells + left] * (1 - tx) + grid[j * cells + right] * tx;
      }
    }
    for (let y = 0; y < size; y++) {
      const fy = (y / size) * cells;
      const top = Math.floor(fy);
      const bottom = (top + 1) % cells;
      const ty = smooth(fy - top);
      for (let x = 0; x < size; x++) {
        values[y * size + x] += (rows[top * size + x] * (1 - ty) + rows[bottom * size + x] * ty) * weight;
      }
    }
  }
  addOctave(4, 0.45);
  addOctave(8, 0.28);
  addOctave(16, 0.17);
  addOctave(32, 0.1);
  const out = new Uint8Array(size * size * 4);
  for (let i = 0; i < values.length; i++) {
    const r = Math.round((min + (1 - min) * values[i]) * 255);
    out[4 * i] = out[4 * i + 1] = out[4 * i + 2] = r;
    out[4 * i + 3] = 255;
  }
  return out;
}

/** roughnessVariationData as a repeating, mipmapped texture. */
export function roughnessVariationTexture(seed: number, min?: number): THREE.DataTexture {
  const size = ROUGHNESS_VARIATION_SIZE;
  const tex = new THREE.DataTexture(roughnessVariationData(seed, min, size), size, size, THREE.RGBAFormat);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.magFilter = THREE.LinearFilter;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}
