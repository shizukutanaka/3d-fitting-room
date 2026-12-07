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

方針（2026-12-07、ユーザー決定）: U3 以降の GUI 工程は、`UnrealEditor-Cmd.exe C:\DH\DeformHarness.uproject -run=pythonscript -script="<repo>\tools\deform-harness\ue\scripts\<名前>.py"`（環境変数 `DEFORM_REPO=<repo>`）で実行するスクリプトに置き換える。以下、この形を「`<名前>.py` を実行」と書く。

| 工程 | 状態 | 内容 |
|---|---|---|
| U1 UE の導入 | 完了（実機: 5.8.4） | **[GUI]** Epic Games Launcher へのログインと導入 |
| U2 プロジェクトと取り込み | 完了 | プラグインのビルドと `import_assets.py` |
| **U0 API の確認（読み取りのみ）** | **次に実行** | `discover_api.py` を実行すると `evidence/deform-stage2/api-discovery.json` ができるので、そのまま返す。内容は、導入されたエンジンにある Chaos Flesh・Dataflow・Flesh Generator・ML Deformer の Python クラスのメンバー、C++ ヘッダーの宣言、学習用 Python ファイルの関数名 |
| U3 Chaos Flesh の組み立て | U0 の結果で作る | 手段はある。`unreal.DataflowEditorBlueprintLibrary` にノードの追加・接続・プロパティ設定があり、`unreal.DataflowBlueprintLibrary.regenerate_asset_from_dataflow` で評価できる〔Python API 5.7 の公式ドキュメント〕。ただし、ノードの型名（四面体化、スケルトンへの拘束、GenerateSurfaceBindings、終端ノード）が公式ドキュメントに載っていない。推測で書くと失敗するので、U0 の結果から名前を取る |
| U4 正解の生成 | U0 の結果で作る | 手段はある。`unreal.FleshGeneratorProperties`（ChaosFleshGenerator プラグイン）に、アニメーション、Flesh アセット、シミュレーションするフレーム、出力の Geometry Cache（`simulated_cache`）の項目がある〔同上〕。生成の起動方法が公式ドキュメントに無いので、U0 の結果で確かめる |
| U5 モデルの選択 | U0 の結果で作る | `MLDeformerAsset` の Python 版には、モデルを設定するプロパティが無い〔同上〕。U0 で C++ の `SetModel` があるか確かめ、あればプラグインに関数を足して `configure_mld.py` から呼ぶ |
| U6 学習設定 | U5 の後 | `configure_mld.py` を実行 |
| U7 学習 | U0 の結果で作る **[GPU]** | `unreal.NeuralMorphTrainingModel.train()` が Python から呼べる〔同上〕。ただし、エディタのモデル（学習データの抜き出し）と結びつける方法が分からない。U0 で学習用 Python ファイルと C++ の Train 系の宣言を見て決める。まず num_iterations=1000 の計測実行をコマンドで回す形にする |
| U8 実行用ブループリント | **スクリプト済み（未検証）** | `create_bp.py` を実行。SkeletalMeshActor（Body）に MLDeformerComponent（MLD_Body）を足した `BP_BodyMLD` を作る。U5 の前に実行しても、MLD_Body を参照するだけなので問題ない |
| U9 頂点の書き出し | スクリプト済み | `export_dumps.py` を実行 |
| U10 取り込みと検査 | スクリプト済み | 下の 3 コマンド |
| U11 フレーム時間 | **[GPU]**（他に GPU を使わない状態で） | `UnrealEditor.exe C:\DH\DeformHarness.uproject -game -csvprofile` で、ML Deformer あり（BP_BodyMLD）となし（SkeletalMeshActor）を各 5 周記録する。CSV のどの列が変形の GPU 時間かは未確認なので、列名を報告してから決める |

どうしてもスクリプトにできない工程が残った場合の代わりの手段（U0 の結果で判断する）:
- **Chaos Flesh**: Dataflow グラフを Epic のサンプルからクリップボードのテキストとして一度だけ書き出し、`add_dataflow_from_clipboard_content` で読み込む（グラフをデータとして扱う）。
- **正解の生成**: Flesh Generator を起動できない場合は、`ChaosCacheManager`（Python から `start`／`stop`）でシミュレーションを記録する。Geometry Cache への変換ができなければ、`DeformableTetrahedralComponent.get_skeletal_mesh_embedded_positions` でフレームごとに頂点を読み出し、ハーネスへ直接渡す。
- **学習**: 学習のコマンド起動が不可能なら、別ソルバー（ML Deformer 以外）の検討になる。これは仕様の「出荷済み機能の評価」から外れるので、その時点で報告して判断を仰ぐ。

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
| U4 Chaos Flesh | 未確認（公式の記述はスレッド構成の設定で、CPU で解く） | 未確認。15,869 フレームと 5,065 フレームをシミュレーションする |
| U7 学習 | 占有する（CUDA） | 1,000 回の試行を実測してから見積もる |
| U11 フレーム時間 | 測定中は他の GPU 作業を止める | 1 条件あたり約 3 分（5 周 × 1,013 フレーム @30fps）。2 条件なので約 6 分 |

## 未検証で、最初に失敗しうる点

- プラグインの C++ API（`UGeometryCacheTrack::GetMeshDataAtTime`／`UpdateMatrixData`、`GetCPUSkinnedVertices`）が、導入した版で名前や引数どおりにあるか。
- `GetCPUSkinnedVertices` に ML Deformer の出力が含まれるか。含まれない場合は `import-ue` が「LBS と同じ」で止める。そのときは GPU から読み戻す別の手段が要る（未設計）。
- Chaos Flesh が生成する Geometry Cache の頂点数と頂点順が、Body のスケルタルメッシュと同じか。違えば書き出しが止まる。
- Python のプロパティ名（`configure_mld.py`）。受け付けられない名前があれば、その名前を出して止まる。
