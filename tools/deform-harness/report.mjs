// Markdown rendering of a harness result (numbers come only from the JSON).

const f = (x, d = 3) => (Number.isFinite(x) ? x.toFixed(d) : '—');
const SRC = { measured: '実測', declared: '申告', unmeasurable: '測定不能' };

export function renderMarkdown(r) {
  const L = [];
  const th = r.config.thresholds;
  L.push(`# 変形ハーネス測定結果`, '');
  L.push(`- 生成: ${r.generatedAt}`);
  L.push(`- 体型: \`${r.body.path}\` (${r.body.mesh}, ${r.body.vertices} 頂点 / ${r.body.triangles} 三角形 / ${r.body.bones} 骨)`);
  L.push(`- 環境: ${r.environment.cpu} ×${r.environment.cores}, ${r.environment.platform}, Node ${r.environment.node}`);
  L.push(`- 閾値設定 config.json sha256: \`${r.config.sha256}\``);
  L.push(`- ポーズ列: ${r.poseSequence.frames} フレーム @ ${r.poseSequence.fps} fps, hash \`${r.poseSequence.hash}\`, 出典: ${r.poseSequence.source}`);
  L.push(`- 分割（セグメント単位）: 検証 ${r.split.validation.join(', ')} / 学習 ${r.split.training.join(', ')}（セグメント1〜6: ${r.split.segments1to6Chosen}）`);
  L.push(`- 反復: ${r.loops} 周`);
  L.push(`- 正解データ: ${r.reference ? `\`${r.reference.dir}\` (${r.reference.manifest.solver.name} ${r.reference.manifest.solver.version}, UE ${r.reference.manifest.ueVersion})` : 'なし'}`, '');
  L.push('| セグメント | 内容 | フレーム | 役割 |', '|---|---|---|---|');
  for (const s of r.poseSequence.segments) L.push(`| ${s.id} | ${s.name} | ${s.frames} | ${s.role === 'validation' ? '検証' : '学習'} |`);
  L.push('');
  for (const m of r.results) {
    L.push(`## 方式: ${m.name}`, '');
    const ft = m.frameTime;
    L.push(`### フレーム時間（変形の持ち分, 閾値 p95 ≤ ${th.frameTimeMs.p95Max} ms）— ${SRC[ft.source]}`, '');
    if (ft.source === 'unmeasurable') L.push(`測定不能: ${ft.reason}`);
    else {
      L.push('| n | 中央値 ms | p95 ms | 最大 ms | 判定 |', '|---|---|---|---|---|');
      L.push(`| ${ft.n} | ${f(ft.median, 4)} | ${f(ft.p95, 4)} | ${f(ft.max, 4)} | ${ft.pass ? '合格' : '不合格'} |`);
      if (ft.poseEvalMedianMs !== undefined) L.push('', `（骨行列の計算は別計上: 中央値 ${f(ft.poseEvalMedianMs, 4)} ms）`);
      if (ft.declaredBy) L.push('', `申告元: ${ft.declaredBy}`);
    }
    L.push('');
    const e = m.unseenPoseError;
    L.push(`### 未学習ポーズ誤差（閾値 中央値 ≤ ${th.unseenPoseErrorMm.medianMax} / p95 ≤ ${th.unseenPoseErrorMm.p95Max} / 最大 ≤ ${th.unseenPoseErrorMm.maxMax} mm）— ${SRC[e.source]}`, '');
    if (e.source === 'unmeasurable') L.push(`測定不能: ${e.reason}`);
    else {
      L.push('| 周 | 中央値 mm | p95 mm | 最大 mm | 非有限 |', '|---|---|---|---|---|');
      e.perLoop.forEach((s, i) => L.push(`| ${i + 1} | ${f(s.median)} | ${f(s.p95)} | ${f(s.max)} | ${s.nonFinite} |`));
      L.push('', `判定: ${e.pass ? '合格' : `不合格 — ${e.failures.join('; ')}`}`);
      L.push(`発散: 最終周/初周 最大比 ${f(e.divergence.maxLastOverFirst)}, 中央値比 ${f(e.divergence.medianLastOverFirst)}`);
    }
    L.push('');
    if (m.errorMap) {
      L.push('### 部位×ポーズ誤差（中央値 / p95 / 最大 mm, 第1周）', '');
      const segs = r.poseSequence.segments.map((s) => s.id);
      L.push(`| 部位 | ${segs.map((s) => `S${s}`).join(' | ')} |`, `|---|${segs.map(() => '---').join('|')}|`);
      for (const p of r.body.parts) L.push(`| ${p} | ${segs.map((s) => { const c = m.errorMap[`${p}|${s}`]; return c ? `${f(c.median, 2)} / ${f(c.p95, 2)} / ${f(c.max, 2)}` : '—'; }).join(' | ')} |`);
      L.push('');
    }
    const table = (title, data) => {
      const segs = r.poseSequence.segments.map((s) => s.id);
      L.push(title, '', `| 部位 | ${segs.map((s) => `S${s}`).join(' | ')} |`, `|---|${segs.map(() => '---').join('|')}|`);
      for (const p of r.body.parts) L.push(`| ${p} | ${segs.map((s) => { const c = data[`${p}|${s}`]; return c ? `${f(c.min)} – ${f(c.max)}` : '—'; }).join(' | ')} |`);
      L.push('');
    };
    if (m.partVolumeRatio.source === 'unmeasurable') L.push(`### 部位ごとの体積変化率（正解比）— 測定不能`, '', `測定不能: ${m.partVolumeRatio.reason}`, '');
    else table('### 部位ごとの体積変化率（候補/正解, 最小 – 最大）— 実測', m.partVolumeRatio);
    if (m.volumeVsRest) table('### 参考: 部位ごとの体積比（基準姿勢比, 最小 – 最大。正解比ではない）— 実測', m.volumeVsRest);
    const j = m.temporalJitter;
    L.push(`### 時間方向の震え（セグメント1）— ${SRC[j.source]}`, '');
    L.push(j.source === 'unmeasurable' ? `測定不能: ${j.reason}` : `中央値 ${f(j.median, 4)} / p95 ${f(j.p95, 4)} / 最大 ${f(j.max, 4)} mm（閾値未設定）`, '');
    const x = m.selfIntersection;
    L.push(`### 破綻検査`, '');
    L.push(`- 非有限頂点: ${m.nonFinite}（閾値 0, ${m.nonFinite === 0 ? '合格' : '不合格'}）— 実測`);
    if (x.source === 'unmeasurable') {
      L.push(`- 自己交差（正解比）: 測定不能: ${x.reason}`);
      L.push(`- 参考: 関節部の自己交差ペア数（同一部位内・隣接部位間, 実測, バインド姿勢 ${x.restJointPairs}）: ${Object.entries(x.perSegmentMax).map(([s, v]) => `S${s} 最大 ${v.maxPairs}（${v.frame} フレーム目）`).join(', ')}`);
    } else {
      L.push(`- 関節部の自己交差（同一部位内・隣接部位間, 正解比）: 正解を超えたフレーム ${x.framesAboveReference}/${x.checked}, 最大超過 ${x.maxExcessPairs} ペア（${x.pass ? '合格' : '不合格'}）— 実測`);
    }
    L.push(`- 非隣接部位の接触（衝突扱い・測定点外・記録のみ, バインド姿勢 ${x.restContactPairs}）: ${Object.entries(x.contactPerSegmentMax).map(([s, v]) => `S${s} 最大 ${v.maxPairs}`).join(', ')}`);
    L.push('');
  }
  L.push('## 既知の限界（測定点ではない）', '', ...r.config.knownLimits.map((k) => `- ${k}`), '');
  return L.join('\n');
}
