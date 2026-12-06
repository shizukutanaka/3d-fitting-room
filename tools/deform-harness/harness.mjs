// Core measurement loop of the deformation harness (CLI: run.mjs).

import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { cpus, platform, release } from 'node:os';
import { PART_ANCHOR, createPoser, loadBody, skinLBS, PART_JOINTS } from './rig.mjs';
import { POSE_SOURCE, buildSegments, sequenceHash } from './poses.mjs';
import { openCache } from './cache.mjs';
import { classifyIntersections, countNonFinite, partCentroids, evaluateError, jitterMm, partVolumes, selfIntersections, stats, trianglePart, vertexErrorsMm, weldMap } from './metrics.mjs';

const CONFIG_URL = new URL('./config.json', import.meta.url);

class F32 {
  constructor() {
    this.buf = new Float32Array(1 << 16);
    this.n = 0;
  }
  pushAll(a) {
    if (this.n + a.length > this.buf.length) {
      const nb = new Float32Array(Math.max(this.buf.length * 2, this.n + a.length));
      nb.set(this.buf.subarray(0, this.n));
      this.buf = nb;
    }
    this.buf.set(a, this.n);
    this.n += a.length;
  }
  push(x) {
    this.pushAll([x]);
  }
  view() {
    return this.buf.subarray(0, this.n);
  }
}

export function loadConfig() {
  const text = readFileSync(CONFIG_URL, 'utf8');
  return { config: JSON.parse(text), sha256: createHash('sha256').update(text).digest('hex') };
}

/** Builds the frame table: per frame its segment, pose, bone matrices and part anchors. */
export async function prepare(bodyPath, { mesh, fps }) {
  const body = await loadBody(bodyPath, { mesh });
  const poser = createPoser(body);
  const segments = buildSegments(poser, fps);
  const hash = sequenceHash(segments);
  const frames = [];
  const parts = [...new Set(body.vertexPart)];
  for (const s of segments) {
    s.firstFrame = frames.length;
    s.frames.forEach((pose, i) => {
      const bm = poser.apply(pose).slice();
      const anchors = new Map();
      for (const p of parts) {
        const w = poser.boneWorldPosition(PART_ANCHOR[p] ?? p);
        if (w) anchors.set(p, [w.x, w.y, w.z]);
      }
      frames.push({ seg: s.id, local: i, pose, boneMatrices: bm, anchors });
    });
    s.frameCount = s.frames.length;
  }
  poser.apply({ armAbd: [poser.restAbd.left, poser.restAbd.right] });
  const restAnchors = new Map();
  for (const p of parts) {
    const w = poser.boneWorldPosition(PART_ANCHOR[p] ?? p);
    if (w) restAnchors.set(p, [w.x, w.y, w.z]);
  }
  return { body, poser, segments, hash, frames, parts, restAnchors };
}

/** Production deformation (LBS) as an in-process, timed method. */
export function lbsMethod(body) {
  const out = new Float32Array(body.vertexCount * 3);
  return {
    name: 'LBS (fitting room production skinning, CPU reference)',
    id: 'lbs',
    inProcess: true,
    trainingSegments: [],
    deform(frame) {
      return skinLBS(body, frame.boneMatrices, out);
    },
  };
}

function cacheMethod(cache) {
  return {
    name: `${cache.manifest.method.name} ${cache.manifest.method.version}`,
    id: cache.manifest.method.name,
    inProcess: false,
    trainingSegments: cache.manifest.trainingSegments,
    cache,
    frameTimesMs: cache.manifest.frameTimesMs ?? null,
    frameTimeSource: cache.manifest.frameTimeSource ?? null,
  };
}

/**
 * @param {{ body: string, mesh?: string, truth?: string, candidates?: string[], validation: number[],
 *           loops?: number, lbs?: boolean, intersectionStride?: number, log?: (s: string) => void }} opts
 */
export async function measure(opts) {
  const log = opts.log ?? (() => {});
  const { config, sha256 } = loadConfig();
  const fps = config.run.fps;
  const loops = opts.loops ?? config.run.loops;
  const validation = [...new Set([...config.split.validationSegmentsFixed, ...opts.validation])].sort((a, b) => a - b);
  const prep = await prepare(opts.body, { mesh: opts.mesh, fps });
  const { body, segments, hash, frames, parts, restAnchors } = prep;
  const training = segments.map((s) => s.id).filter((id) => !validation.includes(id));
  const triPart = trianglePart(body.index, body.vertexPart);
  const weld = weldMap(body.rest);
  const stride = opts.intersectionStride ?? 1;
  const cacheCtx = { body, sequenceHash: hash, frameCount: frames.length, validationSegments: validation, restTolerance: config.cacheRestTolerance, loops, segmentIds: segments.map((s) => s.id) };
  const truth = opts.truth ? openCache(opts.truth, cacheCtx) : null;
  if (truth && truth.manifest.kind !== 'reference') throw new Error(`${opts.truth}: kind must be "reference"`);
  const methods = [];
  if (opts.lbs !== false) methods.push(lbsMethod(body));
  for (const c of opts.candidates ?? []) {
    const cache = openCache(c, cacheCtx);
    if (cache.manifest.kind !== 'candidate') throw new Error(`${c}: kind must be "candidate"`);
    methods.push(cacheMethod(cache));
  }

  log(`body ${body.meshName}: ${body.vertexCount} vertices, ${body.index.length / 3} triangles; ${frames.length} frames; sequence ${hash.slice(0, 12)}`);
  const countIx = (pos) => {
    const r = selfIntersections(pos, body.index, weld, triPart);
    return { ...classifyIntersections(r.perPart, PART_JOINTS), skipped: r.skipped };
  };
  const restIx = countIx(body.rest);
  const restVol = partVolumes(body.rest, body.index, triPart, partCentroids(body.rest, body.vertexPart));

  const refIx = new Map();
  const refIxAt = (loop, f) => {
    const k = `${truth.loops > 1 ? loop : 0}:${f}`;
    if (!refIx.has(k)) refIx.set(k, countIx(truth.frame(loop, f)));
    return refIx.get(k);
  };

  const results = [];
  for (const m of methods) {
    log(`method ${m.name}`);
    const r = { id: m.id, name: m.name, trainingSegments: m.trainingSegments, inProcess: m.inProcess };
    const times = [];
    const poseTimes = [];
    const perLoop = [];
    const map = new Map();
    const volRatio = new Map();
    const volRest = new Map();
    const jitter = [];
    let nonFinite = 0;
    const ix = { framesAboveReference: 0, maxExcessPairs: 0, nonFiniteFrames: 0, checked: 0, perSegmentMax: {}, contactPerSegmentMax: {} };
    const noteContact = (seg, local, c) => {
      const s = ix.contactPerSegmentMax[seg];
      if (!s || c > s.maxPairs) ix.contactPerSegmentMax[seg] = { maxPairs: c, frame: local };
    };
    const warm = m.inProcess ? config.run.warmupLoops : 0;
    for (let loop = -warm; loop < loops; loop++) {
      const errBuf = new F32();
      let loopNonFinite = 0;
      let prev = null;
      let prevRef = null;
      for (let f = 0; f < frames.length; f++) {
        const fr = frames[f];
        let pos;
        if (m.inProcess) {
          const t0 = process.hrtime.bigint();
          pos = m.deform(fr);
          const t1 = process.hrtime.bigint();
          if (loop >= 0) times.push(Number(t1 - t0) / 1e6);
        } else {
          pos = m.cache.frame(loop, f);
        }
        if (loop < 0) continue;
        const nf = countNonFinite(pos);
        loopNonFinite += nf;
        const key = (part) => `${part}|${fr.seg}`;
        if (truth) {
          const ref = truth.frame(loop, f);
          const err = vertexErrorsMm(pos, ref);
          if (validation.includes(fr.seg)) errBuf.pushAll(err);
          if (loop === 0) {
            for (let i = 0; i < err.length; i++) {
              const k = key(body.vertexPart[i]);
              let b = map.get(k);
              if (!b) map.set(k, (b = new F32()));
              b.push(err[i]);
            }
            const vc = partVolumes(pos, body.index, triPart, partCentroids(pos, body.vertexPart));
            const vr = partVolumes(ref, body.index, triPart, partCentroids(ref, body.vertexPart));
            for (const p of parts) {
              const k = key(p);
              if (!volRatio.has(k)) volRatio.set(k, []);
              volRatio.get(k).push(vc.get(p) / vr.get(p));
            }
            if (fr.seg === 1 && fr.local > 0) jitterMm(pos, ref, prev, prevRef, jitter);
          }
          // stateless in-process methods repeat loop 0 exactly; caches with several loops may drift
          if (f % stride === 0 && (loop === 0 || (!m.inProcess && m.cache.loops > 1) || truth.loops > 1)) {
            {
              const c = countIx(pos);
              noteContact(fr.seg, fr.local, c.contact);
              const excess = c.joint - refIxAt(loop, f).joint;
              ix.checked++;
              if (c.skipped) ix.nonFiniteFrames++;
              if (excess > 0 || c.skipped) ix.framesAboveReference++;
              if (!c.skipped) ix.maxExcessPairs = Math.max(ix.maxExcessPairs, excess);
            }
          }
          prev = Float32Array.from(pos);
          prevRef = ref;
        } else if (loop === 0) {
          const vc = partVolumes(pos, body.index, triPart, partCentroids(pos, body.vertexPart));
          for (const p of parts) {
            const k = key(p);
            if (!volRest.has(k)) volRest.set(k, []);
            volRest.get(k).push(vc.get(p) / restVol.get(p));
          }
          if (f % stride === 0) {
            const all = countIx(pos);
            noteContact(fr.seg, fr.local, all.contact);
            const c = all.joint;
            const s = ix.perSegmentMax[fr.seg] ?? { maxPairs: 0, frame: -1 };
            if (c > s.maxPairs) ix.perSegmentMax[fr.seg] = { maxPairs: c, frame: fr.local };
            else ix.perSegmentMax[fr.seg] = s;
            ix.checked++;
          }
        }
      }
      if (loop < 0) continue;
      nonFinite += loopNonFinite;
      if (truth) perLoop.push({ ...stats(errBuf.view()), nonFinite: loopNonFinite });
    }
    if (m.inProcess) {
      for (const fr of frames.slice(0, 200)) {
        const t0 = process.hrtime.bigint();
        prep.poser.apply(fr.pose);
        poseTimes.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
    }
    r.frameTime = m.inProcess
      ? { source: 'measured', ...stats(times), poseEvalMedianMs: stats(poseTimes).median, pass: stats(times).p95 <= config.thresholds.frameTimeMs.p95Max }
      : m.frameTimesMs
        ? { source: 'declared', declaredBy: m.frameTimeSource, ...stats(m.frameTimesMs), pass: stats(m.frameTimesMs).p95 <= config.thresholds.frameTimeMs.p95Max }
        : { source: 'unmeasurable', reason: 'cache carries no frameTimesMs; replaying a cache measures nothing about the producer' };
    r.nonFinite = nonFinite;
    if (truth) {
      r.unseenPoseError = { source: 'measured', perLoop, ...evaluateError(perLoop, config.thresholds.unseenPoseErrorMm) };
      const first = perLoop[0];
      const last = perLoop[perLoop.length - 1];
      r.unseenPoseError.divergence = { maxLastOverFirst: last.max / first.max, medianLastOverFirst: last.median / first.median };
      r.errorMap = Object.fromEntries([...map].map(([k, b]) => [k, stats(b.view())]));
      r.partVolumeRatio = Object.fromEntries([...volRatio].map(([k, v]) => [k, stats(v)]));
      r.temporalJitter = { source: 'measured', segment: 1, ...stats(jitter) };
      r.selfIntersection = { source: 'measured', restJointPairs: restIx.joint, restContactPairs: restIx.contact, ...ix, pass: ix.framesAboveReference === 0 };
    } else {
      const why = 'no reference (ground-truth) cache was given';
      r.unseenPoseError = { source: 'unmeasurable', reason: why };
      r.errorMap = null;
      r.partVolumeRatio = { source: 'unmeasurable', reason: why };
      r.temporalJitter = { source: 'unmeasurable', reason: why };
      r.selfIntersection = { source: 'unmeasurable', reason: why, restJointPairs: restIx.joint, restContactPairs: restIx.contact, perSegmentMax: ix.perSegmentMax, contactPerSegmentMax: ix.contactPerSegmentMax, checked: ix.checked };
      r.volumeVsRest = Object.fromEntries([...volRest].map(([k, v]) => [k, stats(v)]));
    }
    results.push(r);
  }

  return {
    generatedAt: new Date().toISOString(),
    config: { sha256, thresholds: config.thresholds, knownLimits: config.knownLimits },
    environment: { cpu: cpus()[0]?.model, cores: cpus().length, platform: `${platform()} ${release()}`, node: process.version },
    body: { path: opts.body, mesh: body.meshName, vertices: body.vertexCount, triangles: body.index.length / 3, bones: body.boneNames.length, parts },
    poseSequence: {
      source: POSE_SOURCE,
      hash,
      fps,
      frames: frames.length,
      segments: segments.map((s) => ({ id: s.id, name: s.name, frames: s.frameCount, firstFrame: s.firstFrame, role: validation.includes(s.id) ? 'validation' : 'training' })),
    },
    split: { unit: 'segment', validation, training, segments1to6Chosen: opts.validation.length ? 'by --validation' : 'none chosen: only the fixed segment 7 validates' },
    loops,
    restSelfIntersectionPairs: restIx.pairs,
    reference: truth ? { dir: opts.truth, manifest: truth.manifest } : null,
    results,
  };
}
