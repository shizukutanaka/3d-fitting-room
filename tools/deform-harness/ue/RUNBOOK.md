# 第2段 実行パッケージ（Windows PC 用）

Muse が上から順に実行する。**[GUI]** と書いた工程だけは画面操作が要る。それ以外は PowerShell のコマンドで完結する。
**[GPU]** と書いた工程は GPU を占有する。始める前にローカル LLM などを止めること。

検証状況の区別:
- 「検証済み」: macOS の作業用 VM で実行して確かめたもの。W1〜W3 のうち、Node と Blender の部分。
- 「未検証」: UE の上で一度も動かしていないもの。U 工程（Python、C++ プラグイン、.uproject）はすべて未検証で、Epic の公式ドキュメント（Python API 5.5 ほか）から書いた。
- 失敗したら、その工程のエラーをそのまま報告し、推測で直さないこと。

設定値は `tools/deform-harness/ue/stage2-settings.json` に凍結してある。測定結果を見たあとで値を変えた場合、その測定は無効になる。

## W: 準備（GUI 不要）

| 工程 | コマンドまたは操作 | 成果物 |
|---|---|---|
| W1 前提確認 | `powershell -ExecutionPolicy Bypass -File tools\deform-harness\windows\preflight.ps1` | `preflight.json` |
| W2 依存の導入 | Node.js LTS、Git、Blender 5.3（例: `winget install OpenJS.NodeJS.LTS Git.Git BlenderFoundation.Blender`）。続けて repo で `npm ci` | — |
| W3 入力の生成（検証済み） | `powershell -ExecutionPolicy Bypass -File tools\deform-harness\windows\prepare-inputs.ps1 -Blender "<blender.exe>"` | `evidence/deform-stage2/` に以下 |

W3 の成果物:
- ポーズ: `poses.json`（代表ポーズ列、1,013 フレーム）、`training-poses.json`（S1〜S6 の 869 フレームとランダム 15,000 フレーム）。
- アニメーション付き GLB: `representative.glb`、`training.glb`。
- FBX: `representative.fbx`、`training.fbx`、`body.fbx`（体のメッシュだけ。目などは除外）。

W3 は作業用 VM で確認済み。GLB をハーネスの姿勢と照合した差は 0.01 mm 未満。FBX は Blender で読み直すと 1 フレームずれ、そのずれを補正すると差は 0.001 mm だった。このずれは Blender の FBX 読み込み側の仕様。UE 側でずれた場合は U10 の検査で止まる。

## U: UE 側

| 工程 | 種別 | 内容 |
|---|---|---|
| U1 UE の導入 | **[GUI]** | Epic Games Launcher にユーザーがログインし、UE 5.7 以降を入れる（実機では 5.8.4 を導入済み）（Chaos Flesh のクイックスタートは 5.5.0 以降が条件）。Options 画面に出る容量を記録する。Visual Studio（C++ のゲーム開発ワークロード）も入れる |
| U2 プロジェクトの作成と取り込み | コマンド | `tools/deform-harness/ue/` の `DeformHarness.uproject` と `DeformHarnessExport/` を、新しいフォルダの `X:\DH\` と `X:\DH\Plugins\` に置く。`EngineAssociation` を導入した版に合わせて一度開き、プラグインのビルドを承認する（ここだけダイアログが出る **[GUI]**）。続けて `UnrealEditor-Cmd.exe X:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\import_assets.py"` を実行する。環境変数 `DEFORM_REPO=<repo>` を設定しておく |
| U3 Chaos Flesh の組み立て | **[GUI]** | Epic の Chaos Flesh サンプルを読み込み、Dataflow グラフで Body を四面体化し、スケルトンへの拘束と GenerateSurfaceBindings を設定する。使ったサンプルのパスと、四面体化の方式・解像度・材質・ソルバーの値を `stage2-settings.json` の `chaosFlesh` に書き、commit してから次へ進む |
| U4 正解の生成 | **[GUI]**、CPU が主（GPU の使用量は未確認） | Training アニメで Chaos Flesh を回してキャッシュし、Geometry Cache `GC_Training` を作る（公式クイックスタートの「Caching Dataflow and ML Deformer」の手順）。同様に、Representative アニメを 5 周回したものを `GC_Truth` にする |
| U5 モデルの選択 | **[GUI]** | `MLD_Body` を開き、モデルに Neural Morph Model を選ぶ |
| U6 学習設定 | コマンド | `-run=pythonscript -script=...\configure_mld.py` |
| U7 学習 | **[GUI] [GPU]** | ML Deformer エディタで Training アニメと `GC_Training` を学習入力に設定する。まず num_iterations=1000 だけで Train Model を押して時間を測る（設定ファイルは変更しない）。その時間を 10 倍した値を本番の見込みとして報告し、GPU を空けられる時間帯に本番の 10,000 回を回す |
| U8 実行用ブループリント | **[GUI]** | Skeletal Mesh Component と ML Deformer Component を持つ `BP_BodyMLD` を作る |
| U9 頂点の書き出し | コマンド | `-run=pythonscript -script=...\export_dumps.py` を実行すると、`evidence/deform-stage2/dump-{truth,lbs,mld}/` に書き出される |
| U10 取り込みと検査 | コマンド | 下の 3 コマンド |
| U11 フレーム時間 | **[GPU]**（GPU を他に使わない状態で） | `UnrealEditor.exe X:\DH\DeformHarness.uproject -game -csvprofile -ExecCmds="..."` で、ML Deformer あり（BP_BodyMLD）となし（SkeletalMeshActor）を各 5 周記録する。CSV のどの列が変形の GPU 時間かは未確認なので、列名の一覧を報告してから決める |

U10 のコマンド（manifest に入れる値は `stage2-settings.json` と U1 で記録した版から作る）:

```powershell
node tools/deform-harness/run.mjs import-ue --body public/models/mannequin-a.glb --dump evidence/deform-stage2/dump-truth --manifest evidence/deform-stage2/truth-fields.json --out evidence/deform-stage2/cache-truth
node tools/deform-harness/run.mjs import-ue --body public/models/mannequin-a.glb --dump evidence/deform-stage2/dump-mld --manifest evidence/deform-stage2/mld-fields.json --out evidence/deform-stage2/cache-mld
node tools/deform-harness/run.mjs measure --body public/models/mannequin-a.glb --truth evidence/deform-stage2/cache-truth --candidate evidence/deform-stage2/cache-mld --validation 7 --out evidence/deform-stage2/report
```

`import-ue` が自動で検査すること。どれかに当たればそこで止まる:
- UE の座標軸と単位を探し、バインド姿勢が体型 GLB と 0.1 mm 以内で一致するか。一致しない場合は、頂点順か体型が違う。
- フレームが ±2 の範囲でずれていないか。ずれていたら止まる。
- 候補の出力がただの LBS と同じになっていないか。同じなら、ML Deformer の出力が取れていない。
- `measure` はさらに、マニフェストの必須項目、検証セグメントの学習への混入、周回数を検査する。

## GPU の占有と所要時間

| 工程 | GPU | 時間 |
|---|---|---|
| U4 Chaos Flesh | 未確認（公式の記述はスレッド構成の設定で、CPU で解く）。エディタの描画には GPU を使う | 未確認。15,869 フレームと 5,065 フレームをシミュレーションする |
| U7 学習 | 占有する（CUDA） | 1,000 回の試行を実測してから見積もる |
| U11 フレーム時間 | 測定中は他の GPU 作業を止める | 1 条件あたり約 3 分（5 周 × 1,013 フレーム @30fps）。2 条件なので約 6 分 |

## 未検証で、最初に失敗しうる点

- プラグインの C++ API（`UGeometryCacheTrack::GetMeshDataAtTime`／`UpdateMatrixData`、`GetCPUSkinnedVertices`）が、導入した版で名前や引数どおりにあるか。
- `GetCPUSkinnedVertices` に ML Deformer の出力が含まれるか。含まれない場合は `import-ue` が「LBS と同じ」で止める。そのときは GPU から読み戻す別の手段が要る（未設計）。
- Chaos Flesh が生成する Geometry Cache の頂点数と頂点順が、Body のスケルタルメッシュと同じか。違えば書き出しが止まる。
- Python のプロパティ名（`configure_mld.py`）。受け付けられない名前があれば、その名前を出して止まる。
