# deform-harness — 体の変形の検証ハーネス（神経サロゲート物理 第1段）

体の変形方式（現行 LBS、UE5 ML Deformer、将来の独自サロゲート）を同じ物差しで測る。
測るのは 2 点だけ: **フレーム時間分布**（中央値 / p95）と **未学習ポーズ誤差**（正解ソルバー比, 反復して発散も見る）。
閾値は `config.json` に測定前に凍結してあり、`tests/deform-harness.test.ts` が値を固定している。数値を見てから閾値を動かした測定は無効。

## 実行

```bash
# 現行 LBS のみ（正解キャッシュなし → 誤差系は「測定不能」と出る）
node tools/deform-harness/run.mjs measure --body public/models/mannequin-a.glb --out evidence/deform-harness/mannequin-a

# 正解（Chaos Flesh）と候補（ML Deformer）のキャッシュを与える
node tools/deform-harness/run.mjs measure --body public/models/mannequin-a.glb \
  --truth caches/chaos-flesh-a --candidate caches/mldeformer-a [--validation 5,7] --out evidence/deform-harness/mldeformer-a

# 外部ソルバーに渡すポーズ列（骨ごとのローカル回転 + hips 位置, 30 fps）
node tools/deform-harness/run.mjs export-poses --body public/models/mannequin-a.glb --out poses.json
```

別の体型は `--body` に 22 骨の skinned GLB を渡すだけ（体メッシュ名が既定と違えば `--mesh <name>`）。
出力は `result.json`（全数値）と `report.md`（表）。各数値に出典（実測 / 申告 / 測定不能）が付く。

オプション: `--loops N`（既定 5）、`--no-lbs`（LBS を測らない）、`--intersection-stride K`（自己交差検査を K フレームごと, 既定 1）。

## ポーズ列と分割

`poses.mjs` の手書きキーフレーム（モーションキャプチャではない）。7 セグメント、各区間は基準姿勢→動作→基準姿勢。
分割は**セグメント単位のみ**。セグメント 7（しゃがむ→立つ）は常に検証側（分布外プローブ）。
セグメント 1〜6 の割り当ては仕様で未指定のため自動では決めない。`--validation` で明示し、選択は全レポートに記録される。
候補キャッシュの `trainingSegments` に検証セグメントが含まれていれば、測定前にエラーで止まる。

## 指標（config.json `registeredMetrics`）

| 指標 | 定義 | 閾値 |
|---|---|---|
| frameTime | 変形 1 フレームの所要時間（骨行列の計算は別計上） | p95 ≤ 1.1 ms |
| unseenPoseError | 検証セグメントの全頂点の正解とのユークリッド距離、周ごと | 中央値 ≤ 2 / p95 ≤ 5 / 最大 ≤ 10 mm（全周で） |
| partVolumeRatio | 部位ごとの体積（その部位の頂点重心を頂点とする符号付き四面体和。重心が部位と一緒に動くので平行移動・回転で変わらない）の 候補/正解 | なし（記録） |
| temporalJitter | セグメント 1 の連続フレーム間で、頂点誤差ベクトルの変化量 | なし（記録） |
| selfIntersection | 同一部位内・関節を挟む隣接部位間の交差三角形ペア数（`rig.mjs` `PART_JOINTS`） | 全フレームで 候補 ≤ 正解 |
| nonFinite | NaN / Inf の頂点数 | 0 |

非隣接部位間の交差（例: 前腕が太腿にめり込む）は体同士の接触＝衝突なので、ゲートせず記録のみ（第1段では衝突は測定点外）。

## キャッシュ形式（外部ソルバーの受け渡し）

```
<dir>/manifest.json  必須項目は cache.mjs REQUIRED_*（下記）
<dir>/frames.f32     little-endian float32, [loop][frame][vertex][xyz], ワールド座標, メートル, 頂点順 = 体 GLB の順
<dir>/rest.f32       必須, バインド姿勢 [vertex][xyz]。GLB と 0.1 mm 以内で一致しなければ拒否（頂点順・単位ずれの検出）
```

共通: `kind`（`reference` / `candidate`）, `poseSequenceHash`（`export-poses` が出す値）, `vertexCount`, `loops`, `frameCount`。
正解（reference）: `solver.name`, `solver.version`, `ueVersion`, `tetResolution`, `material`, `poseSource`, `split.validationSegments`, `split.trainingSegments`, `generatedAt`, `reproSteps`。
候補（candidate）: `method.name`, `method.version`, `trainingSegments`。任意で `frameTimesMs`（配列）と `frameTimeSource` — これは**申告値**として扱い、実測とは区別して表示する。キャッシュの再生は生成側の速度について何も測らないため、無ければフレーム時間は「測定不能」。

`loops` > 1 のキャッシュは同じポーズ列を連続で回した出力（状態を持つ方式の発散を見る）。`loops` = 1 なら全周で同じフレームを使う。

## Windows PC（第2段）

前提確認は `docs/DEFORM-STAGE2-WINDOWS.md`、実行手順は `ue/RUNBOOK.md`。UE 側への入力: `export-poses --training-random`（学習用ランダム動作）、`export-anim`（アニメーション付き GLB）、`blender/glb_to_fbx.py`。UE から戻すとき: `import-ue`（軸・単位の探索、頂点の対応付け、フレームずれと LBS 同一の検査）。前提チェックは `powershell -ExecutionPolicy Bypass -File tools\deform-harness\windows\preflight.ps1`（読み取りのみ）。
