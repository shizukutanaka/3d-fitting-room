/** Deterministic pseudo-random source so textures look the same on
 *  every load (and screenshots are comparable across runs). */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1103515245 + 12345) % 2147483648;
    return s / 2147483648;
  };
}

export interface ClothInput {
  edges: number[];
  seed: number;
}

// ---- garment wrinkle and hem normals ----
// A garment's static detail that the weave bump cannot carry: worn-in
// wrinkles and the raised, turned hem along its open edges. Computed
// as a height field in plain arrays (no canvas, so it also runs under
// node) and stored as a tangent-space normal map, one texel per
// GARMENT_NORMAL_TEXEL_M of cloth.

/** Edge length of a garment normal map (px). Every wardrobe item has
 *  its own and all are uploaded at warm-up, so this stays small. */
export const GARMENT_NORMAL_SIZE = 256;
/** Cloth covered by one texel: the garments' UVs run about 1.5 m per
 *  unit. */
export const GARMENT_NORMAL_TEXEL_M = 1.5 / GARMENT_NORMAL_SIZE;
const WRINKLE_COUNT = 70;
const WRINKLE_HEIGHT_M = 0.005;
const HEM_HEIGHT_M = 0.003;
const HEM_HALF_WIDTH_PX = 2.2;

/** RGBA tangent-space normals (OpenGL convention, row 0 at v = 0)
 *  for one garment. `hemEdges` are its open edges in UV space, four
 *  numbers (u0, v0, u1, v1) per edge; UVs outside 0..1 wrap. The map
 *  tiles, and the same seed always gives the same map. */
export function garmentNormalData(hemEdges: ArrayLike<number>, seed: number, size = GARMENT_NORMAL_SIZE): Uint8Array<ArrayBuffer> {
  const mask = size - 1;
  const powerOfTwo = (size & mask) === 0;
  const wrap = (i: number) => powerOfTwo ? (i & mask) : ((i % size) + size) % size;
  const h = new Float32Array(size * size);
  const hem = new Float32Array(size * size);
  addWrinkles(h, size, wrap, seed);
  addHems(hem, size, wrap, hemEdges);
  for (let k = 0; k < h.length; k++) h[k] += hem[k];
  return clothNormals(h, size);
}

function addWrinkles(h: Float32Array, size: number, wrap: (i: number) => number, seed: number): void {
  const rand = rng(seed);
  // Wrinkles: long, narrow ridges and valleys in loose clusters, so
  // some areas stay smooth.
  let cx = 0;
  let cy = 0;
  for (let n = 0; n < WRINKLE_COUNT; n++) {
    if (n % 5 === 0) {
      cx = rand() * size;
      cy = rand() * size;
    }
    const x0i = Math.round(cx + (rand() - 0.5) * size * 0.22);
    const y0i = Math.round(cy + (rand() - 0.5) * size * 0.22);
    const angle = rand() * Math.PI;
    const dx = Math.cos(angle);
    const dy = Math.sin(angle);
    const half = 8 + rand() * 16;
    const width = 1.6 + rand() * 1.8;
    const amp = WRINKLE_HEIGHT_M * (0.4 + rand() * 0.6) * (rand() < 0.5 ? -1 : 1);
    const invHalf = 1 / half;
    const invTwoW2 = 1 / (2 * width * width);
    const acrossMax = width * 4;
    const reachX = Math.ceil(half * Math.abs(dx) + acrossMax * Math.abs(dy));
    const reachY = Math.ceil(half * Math.abs(dy) + acrossMax * Math.abs(dx));
    // Opposite offsets give identical heights. On small tiles a wrinkle
    // can wrap onto itself, so keep the original accumulation order there.
    const mirror = 2 * Math.max(reachX, reachY) < size;
    for (let j = mirror ? 0 : -reachY; j <= reachY; j++) {
      const jdy = j * dy;
      const jdx = j * dx;
      const row = wrap(y0i + j) * size;
      const opposite = wrap(y0i - j) * size;
      for (let i = mirror && j === 0 ? 0 : -reachX; i <= reachX; i++) {
        const along = i * dx + jdy;
        const a = Math.abs(along) * invHalf;
        if (a >= 1) continue;
        const across = jdx - i * dy;
        if (Math.abs(across) > acrossMax) continue;
        const t = 1 - a * a;
        const height = amp * t * t * Math.exp(-(across * across) * invTwoW2);
        h[row + wrap(x0i + i)] += height;
        if (mirror && (i !== 0 || j !== 0)) h[opposite + wrap(x0i - i)] += height;
      }
    }
  }
}

function addHems(hem: Float32Array, size: number, wrap: (i: number) => number, hemEdges: ArrayLike<number>): void {
  // Hems: a rounded ridge along every open edge.
  const r = HEM_HALF_WIDTH_PX;
  const invR2 = 1 / (r * r);
  for (let e = 0; e + 3 < hemEdges.length; e += 4) {
    const ax = hemEdges[e] * size;
    const ay = hemEdges[e + 1] * size;
    const bx = hemEdges[e + 2] * size;
    const by = hemEdges[e + 3] * size;
    const ex = bx - ax;
    const ey = by - ay;
    const invLen2 = 1 / (ex * ex + ey * ey || 1);
    const yMin = Math.floor(Math.min(ay, by) - r);
    const yMax = Math.ceil(Math.max(ay, by) + r);
    const xMin = Math.floor(Math.min(ax, bx) - r);
    const xMax = Math.ceil(Math.max(ax, bx) + r);
    for (let y = yMin; y <= yMax; y++) {
      const py = y - ay;
      const row = wrap(y) * size;
      for (let x = xMin; x <= xMax; x++) {
        const px = x - ax;
        const rawT = (px * ex + py * ey) * invLen2;
        const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
        const ox = px - t * ex;
        const oy = py - t * ey;
        const d2 = (ox * ox + oy * oy) * invR2;
        if (d2 >= 1) continue;
        const k = row + wrap(x);
        const v = HEM_HEIGHT_M * (1 - d2);
        if (v > hem[k]) hem[k] = v;
      }
    }
  }
}

function clothNormals(h: Float32Array, size: number): Uint8Array<ArrayBuffer> {
  const invTwoTexel = 1 / (2 * GARMENT_NORMAL_TEXEL_M * (GARMENT_NORMAL_SIZE / size));
  const out = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    const row = y * size;
    const rowUp = (y === 0 ? size - 1 : y - 1) * size;
    const rowDn = (y === size - 1 ? 0 : y + 1) * size;
    for (let x = 0; x < size; x++) {
      const xL = x === 0 ? size - 1 : x - 1;
      const xR = x === size - 1 ? 0 : x + 1;
      const nx = -(h[row + xR] - h[row + xL]) * invTwoTexel;
      const ny = -(h[rowDn + x] - h[rowUp + x]) * invTwoTexel;
      const o = (row + x) * 4;
      if (nx === 0 && ny === 0) {
        out[o] = out[o + 1] = 128;
        out[o + 2] = out[o + 3] = 255;
        continue;
      }
      const inv = 1 / Math.sqrt(nx * nx + ny * ny + 1);
      out[o] = Math.round((nx * inv * 0.5 + 0.5) * 255);
      out[o + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
      out[o + 2] = Math.round((inv * 0.5 + 0.5) * 255);
      out[o + 3] = 255;
    }
  }
  return out;
}
