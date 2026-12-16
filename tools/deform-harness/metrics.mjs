// Pure metric functions for the deformation harness. Positions are
// flat Float32Array (n*3), world space, metres; errors are reported in mm.

/** Linear-interpolated quantile of an unsorted numeric array. */
export function quantile(values, q) {
  if (values.length === 0) return NaN;
  const s = Float64Array.from(values).sort();
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}

export function stats(values) {
  if (values.length === 0) return { n: 0, median: NaN, p95: NaN, max: NaN, min: NaN };
  const s = Float64Array.from(values).sort();
  const at = (q) => {
    const pos = (s.length - 1) * q;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    return s[lo] + (s[hi] - s[lo]) * (pos - lo);
  };
  return { n: s.length, median: at(0.5), p95: at(0.95), max: s[s.length - 1], min: s[0] };
}

/** Per-vertex Euclidean distance in mm. */
export function vertexErrorsMm(pred, ref, out = new Float32Array(pred.length / 3)) {
  for (let i = 0; i < out.length; i++) {
    const dx = pred[i * 3] - ref[i * 3];
    const dy = pred[i * 3 + 1] - ref[i * 3 + 1];
    const dz = pred[i * 3 + 2] - ref[i * 3 + 2];
    out[i] = Math.hypot(dx, dy, dz) * 1000;
  }
  return out;
}

export function countNonFinite(pos) {
  let c = 0;
  for (let i = 0; i < pos.length; i += 3) if (!Number.isFinite(pos[i]) || !Number.isFinite(pos[i + 1]) || !Number.isFinite(pos[i + 2])) c++;
  return c;
}

/**
 * Temporal jitter: |(p_t - r_t) - (p_{t-1} - r_{t-1})| per vertex, mm.
 * Pushes into `sink` (array) for every vertex.
 */
export function jitterMm(pred, ref, prevPred, prevRef, sink) {
  for (let i = 0; i < pred.length; i += 3) {
    const dx = pred[i] - ref[i] - (prevPred[i] - prevRef[i]);
    const dy = pred[i + 1] - ref[i + 1] - (prevPred[i + 1] - prevRef[i + 1]);
    const dz = pred[i + 2] - ref[i + 2] - (prevPred[i + 2] - prevRef[i + 2]);
    sink.push(Math.hypot(dx, dy, dz) * 1000);
  }
}

/** Part label per triangle: the label most of its vertices carry (first vertex on a tie). */
export function trianglePart(index, vertexPart) {
  const out = new Array(index.length / 3);
  for (let t = 0; t < out.length; t++) {
    const a = vertexPart[index[t * 3]];
    const b = vertexPart[index[t * 3 + 1]];
    const c = vertexPart[index[t * 3 + 2]];
    out[t] = b === c && b !== a ? b : a;
  }
  return out;
}

/**
 * Signed volume of each part's surface patch, as the sum of tetrahedra
 * spanned by each triangle and the part's anchor point. The anchor moves
 * rigidly with the part, so rigid motion keeps the value exactly.
 * @param {Map<string, [number, number, number]>} anchors
 * @returns {Map<string, number>} m^3
 */
/** Centroid of each part's vertices in `pos`: a volume anchor that moves with the part. */
export function partCentroids(pos, vertexPart) {
  const acc = new Map();
  for (let i = 0; i < vertexPart.length; i++) {
    let a = acc.get(vertexPart[i]);
    if (!a) acc.set(vertexPart[i], (a = [0, 0, 0, 0]));
    a[0] += pos[i * 3]; a[1] += pos[i * 3 + 1]; a[2] += pos[i * 3 + 2]; a[3]++;
  }
  return new Map([...acc].map(([p, a]) => [p, [a[0] / a[3], a[1] / a[3], a[2] / a[3]]]));
}

export function partVolumes(pos, index, triPart, anchors) {
  const vol = new Map();
  for (let t = 0; t < triPart.length; t++) {
    const part = triPart[t];
    const o = anchors.get(part);
    if (!o) continue;
    const a = index[t * 3] * 3;
    const b = index[t * 3 + 1] * 3;
    const c = index[t * 3 + 2] * 3;
    const ax = pos[a] - o[0], ay = pos[a + 1] - o[1], az = pos[a + 2] - o[2];
    const bx = pos[b] - o[0], by = pos[b + 1] - o[1], bz = pos[b + 2] - o[2];
    const cx = pos[c] - o[0], cy = pos[c + 1] - o[1], cz = pos[c + 2] - o[2];
    const v = (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    vol.set(part, (vol.get(part) ?? 0) + v);
  }
  return vol;
}

/** Canonical vertex id per vertex, merging UV-seam duplicates at the same rest position. */
export function weldMap(rest, eps = 1e-6) {
  const key = new Map();
  const out = new Uint32Array(rest.length / 3);
  for (let i = 0; i < out.length; i++) {
    const k = `${Math.round(rest[i * 3] / eps)},${Math.round(rest[i * 3 + 1] / eps)},${Math.round(rest[i * 3 + 2] / eps)}`;
    let id = key.get(k);
    if (id === undefined) {
      id = i;
      key.set(k, id);
    }
    out[i] = id;
  }
  return out;
}

function segTri(p, q, a, b, c) {
  // Segment p->q against triangle abc (Moller-Trumbore), endpoints exclusive.
  const e1x = b[0] - a[0], e1y = b[1] - a[1], e1z = b[2] - a[2];
  const e2x = c[0] - a[0], e2y = c[1] - a[1], e2z = c[2] - a[2];
  const dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
  const hx = dy * e2z - dz * e2y, hy = dz * e2x - dx * e2z, hz = dx * e2y - dy * e2x;
  const det = e1x * hx + e1y * hy + e1z * hz;
  if (Math.abs(det) < 1e-18) return false;
  const inv = 1 / det;
  const sx = p[0] - a[0], sy = p[1] - a[1], sz = p[2] - a[2];
  const u = (sx * hx + sy * hy + sz * hz) * inv;
  if (u <= 0 || u >= 1) return false;
  const qx = sy * e1z - sz * e1y, qy = sz * e1x - sx * e1z, qz = sx * e1y - sy * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v <= 0 || u + v >= 1) return false;
  const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return t > 0 && t < 1;
}

/**
 * Number of intersecting triangle pairs that share no (welded) vertex.
 * Uniform-grid broad phase, edge-vs-triangle narrow phase (coplanar
 * contact is not counted). Triangles with a non-finite vertex are not tested
 * and are counted in `skipped`. Returns { pairs, perPart: Map<part, pairs>, skipped }.
 */
export function selfIntersections(pos, index, weld, triPart, cell = 0.02) {
  const nt = index.length / 3;
  const P = (i) => [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
  const grid = new Map();
  const boxes = new Int32Array(nt * 6);
  const skip = new Uint8Array(nt);
  let skipped = 0;
  for (let t = 0; t < nt; t++) {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let k = 0; k < 3; k++) {
      const i = index[t * 3 + k] * 3;
      x0 = Math.min(x0, pos[i]); x1 = Math.max(x1, pos[i]);
      y0 = Math.min(y0, pos[i + 1]); y1 = Math.max(y1, pos[i + 1]);
      z0 = Math.min(z0, pos[i + 2]); z1 = Math.max(z1, pos[i + 2]);
    }
    if (![x0, y0, z0, x1, y1, z1].every(Number.isFinite)) {
      skip[t] = 1;
      skipped++;
      continue;
    }
    const b = [Math.floor(x0 / cell), Math.floor(y0 / cell), Math.floor(z0 / cell), Math.floor(x1 / cell), Math.floor(y1 / cell), Math.floor(z1 / cell)];
    boxes.set(b, t * 6);
    for (let x = b[0]; x <= b[3]; x++) for (let y = b[1]; y <= b[4]; y++) for (let z = b[2]; z <= b[5]; z++) {
      const k = `${x},${y},${z}`;
      let l = grid.get(k);
      if (!l) grid.set(k, (l = []));
      l.push(t);
    }
  }
  const stamp = new Int32Array(nt).fill(-1);
  let pairs = 0;
  const perPart = new Map();
  for (let t = 0; t < nt; t++) {
    if (skip[t]) continue;
    const ia = [index[t * 3], index[t * 3 + 1], index[t * 3 + 2]];
    const wa = ia.map((i) => weld[i]);
    const A = ia.map(P);
    const b = boxes.subarray(t * 6, t * 6 + 6);
    for (let x = b[0]; x <= b[3]; x++) for (let y = b[1]; y <= b[4]; y++) for (let z = b[2]; z <= b[5]; z++) {
      const l = grid.get(`${x},${y},${z}`);
      for (const u of l) {
        if (u <= t || stamp[u] === t) continue;
        stamp[u] = t;
        const ib = [index[u * 3], index[u * 3 + 1], index[u * 3 + 2]];
        if (ib.some((i) => wa.includes(weld[i]))) continue;
        const bu = boxes.subarray(u * 6, u * 6 + 6);
        if (bu[0] > b[3] || bu[3] < b[0] || bu[1] > b[4] || bu[4] < b[1] || bu[2] > b[5] || bu[5] < b[2]) continue;
        const B = ib.map(P);
        const hit =
          segTri(A[0], A[1], ...B) || segTri(A[1], A[2], ...B) || segTri(A[2], A[0], ...B) ||
          segTri(B[0], B[1], ...A) || segTri(B[1], B[2], ...A) || segTri(B[2], B[0], ...A);
        if (hit) {
          pairs++;
          const key = [triPart[t], triPart[u]].sort().join('|');
          perPart.set(key, (perPart.get(key) ?? 0) + 1);
        }
      }
    }
  }
  return { pairs, perPart, skipped };
}

/**
 * Threshold check for the unseen-pose error: every loop must satisfy
 * every bound and contain no non-finite vertex.
 */
export function evaluateError(perLoop, th) {
  const failures = [];
  perLoop.forEach((s, i) => {
    if (s.nonFinite > 0) failures.push(`loop ${i + 1}: ${s.nonFinite} non-finite vertices`);
    if (!(s.median <= th.medianMax)) failures.push(`loop ${i + 1}: median ${s.median.toFixed(3)} mm > ${th.medianMax}`);
    if (!(s.p95 <= th.p95Max)) failures.push(`loop ${i + 1}: p95 ${s.p95.toFixed(3)} mm > ${th.p95Max}`);
    if (!(s.max <= th.maxMax)) failures.push(`loop ${i + 1}: max ${s.max.toFixed(3)} mm > ${th.maxMax}`);
  });
  return { pass: failures.length === 0, failures };
}

/**
 * Splits selfIntersections().perPart into joint pairs (same part or parts in
 * `joints`: deformation failure) and contact pairs (other parts: collision).
 */
export function classifyIntersections(perPart, joints) {
  const adj = new Set(joints.map((j) => [...j].sort().join('|')));
  let joint = 0;
  let contact = 0;
  for (const [key, n] of perPart) {
    const [a, b] = key.split('|');
    if (a === b || adj.has(key)) joint += n;
    else contact += n;
  }
  return { joint, contact };
}
