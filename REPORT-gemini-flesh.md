# 作業報告: Chaos Flesh キネマティック拘束の修正 (`build_flesh.py`)

- **対象ブランチ**: `lane/gemini-flesh-kinematic`
- **開始時点の基点ハッシュ**: `d52dac0d0a03e88493e510f0409207ad35b69bea`（`devin/1796544827-deform-harness` 先端）
- **対象エンジン（ピン留め正本）**: UE 5.8.4 (`5.8.4-58902052+++UE5+Release-5.8`, `evidence/deform-stage2/api-pins.json`, `api-sim.json`, `api-discovery.json`)
- **凍結設定**: `tools/deform-harness/ue/stage2-settings.json`（無変更）

---

## 1. 原因の特定と `probe_kinematics.py` 5候補の評価（ピンの証拠つき）

### 1.1 なぜ `FA_Body` のキネマティック拘束が 0 件になったか

旧 `tools/deform-harness/ue/scripts/build_flesh.py`（`probe_kinematics.py` の候補 `base` と同一グラフ）では、`FGetSkeletalMeshDataflowNode` の出力を直接 `FGenerateTetrahedralCollectionDataflowNodes.SkeletalMesh` に接続し（`Tetrahedralize.Collection` 入力は未接続）、その出力 `Collection` をそのまま `FKinematicSkeletonConstraintDataflowNode` に渡していた。

PC 実機で採取された `evidence/deform-stage2/flesh-describe.json` から、以下の2段階の欠落が確認できる。

1. **Dataflow ビルド時（U3）の骨格階層・`TransformSource` の欠落**:
   - `FGenerateTetrahedralCollectionDataflowNodes`（`ChaosFleshDeprecatedNodes` モジュール）は、`Collection` 入力が空のまま `SkeletalMesh` のみを受け取ると、生成した四面体メッシュ用の**無名ルート Transform 1件のみ**（`Transform.elements = 1`, `BoneName = [""]`, `Parent = -1`）を持つ `FFleshCollection` を新規作成し、`Body` の 22 ボーン階層も `TransformSource` グループ（`FTransformSource`）も追加しない。
   - その結果、全 1,520 四面体頂点の `BoneMap` は index `0`（無名 Transform）を指して `BoneMap.nonZero = 0` となる。
   - 後続の `FKinematicSkeletonConstraintDataflowNode` は `Collection` に対して `Kinematics` グループ（`Binding`, `BindingToGroup`）および `Vertices` のボーン重み属性（`BoneIndices`, `BoneWeights`, `KinematicWeight`）のスキーマ定義までは行う（`flesh-describe.json` lines 110–122, 336–352 に空スキーマが存在することがその証拠であり、`SkeletonIn` ピン接続自体は成立している）。しかし、`Collection` 内の `Transform` / `TransformSource` に `Body_Skeleton` のボーンが 1 本も存在しないため、親子ボーン線分と四面体の交差判定対象が 0 本となり、`Kinematics.elements = 0`、`Vertices.KinematicWeight.nonZero = 0` のまま終了していた。
2. **シミュレーション実行時（U4）のボーン姿勢供給経路の欠落**:
   - `evidence/deform-stage2/api-sim.json` の `UDeformableTetrahedralComponent::NewDeformableData`（lines 961–1000）および `IsSkeletalMeshAnimationCompatible`（lines 1152–1165）の呼び出し識別子一覧（`GetRestCollection` → `GetFleshCollection` → `TransformSource` → `IsValid` → `GetTransformSource` → `GetOwner` / `GetComponents` / `GetSkeletalMeshAsset` / `GetSkeleton` / `GetGuid` / `GetName` / `GetComponentSpaceTransforms` → `UE::Dataflow::Animation::GlobalTransforms`）が示す通り、ランタイムの `UFleshComponent` は **`FA_Body` 内の `TransformSource` グループを引いて、同一アクター上の `USkeletalMeshComponent` のアニメーション姿勢を `Collection` の `Transform` 配列へ流し込む**。
   - `flesh-describe.json` には `TransformSource` グループ自体が存在しないため、仮に頂点フラグだけ立ててもアニメーションボーン変換をソルバーに供給できない状態だった。

### 1.2 `probe_kinematics.py` の 5 候補の判定

| 候補名 (`probe_kinematics.py`) | 骨格 Transform 取込 (`FSkeletalMeshToCollectionDataflowNode`) | キネマティック拘束ノード | 判定 | ピン留め証拠 (`api-pins.json` / `api-sim.json` / `flesh-describe.json`) |
|---|---|---|---|---|
| 1. `base` | なし (`False`) | `FKinematicSkeletonConstraintDataflowNode` | **不適（破綻確定）** | 旧 `build_flesh.py` と同一。`flesh-describe.json` にて `Transform.elements = 1` (`BoneName: [""]`)、`TransformSource` 不在、`BoneMap.nonZero = 0`、`Kinematics.elements = 0`、`KinematicWeight.nonZero = 0` を実測済み。 |
| 2. **`bones_skeleton`** | **あり (`True`, `bImportTransformOnly=True`)** | **`FKinematicSkeletonConstraintDataflowNode`** | **正解構造（採用）** | ・`FSkeletalMeshToCollectionDataflowNode`（`api-pins.json` lines 2425–2453: `Input SkeletalMesh`, `Output Collection`, `EditAnywhere bool bImportTransformOnly = false`）がメッシュ頂点を混ぜずに `Body` の 22 ボーン階層（`Transform[0..21]`）と `TransformSource`（`Body_Skeleton`, GUID, `Roots={0}`, `SKMName="Body"`）を構築。<br>・`FGenerateTetrahedralCollectionDataflowNodes`（`api-pins.json` lines 233–321: `Input Collection`, `Input SkeletalMesh`, `Output Collection`）が `Bones.Collection` に四面体メッシュ（`Transform[22]`）を追記するため、全四面体頂点の `BoneMap` が `22`（`nonZero = 1520`）になる。<br>・`FKinematicSkeletonConstraintDataflowNode`（`api-pins.json` lines 1630–1662: `Input Collection`, `Input SkeletonIn`, `Output Collection`, `EditAnywhere FString ExclusionList = ""`）は現役モジュール `ChaosFleshNodes` に属し、`stage2-settings.json` の凍結構成（`sampleSource` および `kinematicExclusionList: ""`）と完全一致する。 |
| 3. `tetbind` | なし (`False`) | `FKinematicTetrahedralBindingsDataflowNode` | **不適** | `importBones=False` のため `Transform` 階層・`TransformSource` が存在しない（`base` と同じ欠陥）。さらに `FKinematicTetrahedralBindingsDataflowNode`（`api-pins.json` lines 511–543）は `ChaosFleshDeprecatedNodes` の旧ノード（既定値 `ExclusionList = "twist foo"`）。 |
| 4. `bones_tetbind` | あり (`True`, `bImportTransformOnly=True`) | `FKinematicTetrahedralBindingsDataflowNode` | **次善（切り分け用予備）** | `importBones=True` により `Transform` / `TransformSource` は揃うが、`ChaosFleshDeprecatedNodes` の旧ノードを使用しており `stage2-settings.json` の `sampleSource`（`FKinematicSkeletonConstraintDataflowNode`）から外れる。ただし `SkeletalMeshIn`（`USkeletalMesh`）を直接受け取るため、万一 `bones_skeleton` で `SKMName` 照合問題が出た際の切り分け比較用には有効。 |
| 5. `skminit` | なし (`False`) | `FKinematicSkeletalMeshInitializationDataflowNode` | **不適** | ① `importBones=False` で `Transform` / `TransformSource` が欠落。② `api-pins.json` lines 2142–2178（出力 `SelectionSet: TArray<int32> IndicesOut` 持ち、UE 5.8 で `@todo(deprecate)`）の通り `PhysicsAsset` 剛体ボディ由来の初期化ノードであり、`import_assets.py` では `Body` 用の `PhysicsAsset` を整備・検証していない。 |

*(補足)* `api-pins.json` にある `FSetFleshBonePositionTargetBindingDataflowNode_v2`（lines 1773–1821）は解剖学的な骨メッシュ表面への拘束用であり、体表メッシュである `Body` を渡してキネマティック化すると外皮頂点そのものが LBS に固定されて弾性変形しなくなるため、今回の単一メッシュ構成には使用しない。

---

## 2. 変更点

### 2.1 `tools/deform-harness/ue/scripts/build_flesh.py`
`probe_kinematics.py` の **`bones_skeleton`** 構造を反映し、ピン留め済み API のみで以下の Dataflow グラフを構築するよう修正した。

```text
FGetSkeletalMeshDataflowNode (SkeletalMesh) ──┬──► FSkeletalMeshToCollectionDataflowNode (Bones: bImportTransformOnly=True)
                                              │       └──► Collection ──┐
                                              └──► SkeletalMesh ────────┼──► FGenerateTetrahedralCollectionDataflowNodes (Tetrahedralize)
                                                                        │       └──► Collection
                                                                        │               ▼
                                                                        │    FSetFleshDefaultPropertiesNode (Material)
                                                                        │       └──► Collection ──┐
FGetSkeletonDataflowNode (Skeleton) ─────────────► SkeletonIn ──────────┼─────────────────────────┼──► FKinematicSkeletonConstraintDataflowNode (Kinematics)
                                                                        │                         │       └──► Collection ──┐
                                              └──► SkeletalMeshIn ──────┴─────────────────────────┴─────────────────────────┼──► FGenerateSurfaceBindings (SurfaceBindings)
                                                                                                                                    └──► Collection
                                                                                                                                            ▼
                                                                                                                                 FFleshAssetTerminalDataflowNode (FleshTerminal)
```

- **骨格階層の取り込み追加**: `FSkeletalMeshToCollectionDataflowNode`（`Bones`, `bImportTransformOnly = 'True'`）を追加し、`SkeletalMesh.SkeletalMesh -> Bones.SkeletalMesh` および `Bones.Collection -> Tetrahedralize.Collection` を接続。
- **物性設定と拘束設定の順序整理**: `FSetFleshDefaultPropertiesNode`（`Material`、体積と `Density` から `Vertices.Mass` 等を計算）を `FKinematicSkeletonConstraintDataflowNode`（`Kinematics`）の**前**に配置した。`Kinematics` 側でキネマティック頂点の質量属性を変更する場合でも、後段の `Material` によって上書きされるリスクをなくすためである（Epic 公式 Chaos Flesh チュートリアルと同順）。
- **真偽値プロパティ文字列の明示化**: `prop()` で `bool` 型を UE の `FBoolProperty::ImportText` 標準形式（`'True'` / `'False'`）へ変換するよう明示化。
- **凍結設定・RUNBOOK の順守**: `tools/deform-harness/ue/stage2-settings.json` および `tools/deform-harness/ue/RUNBOOK.md` は無変更。

### 2.2 `tools/deform-harness/ue/scripts/check_flesh_describe.py`（新規・検証用スクリプト）
UE を起動せず通常の Python で実行できる読み取り専用の検証スクリプトを追加した。
1. **ピン留め静的検査（`--pins-only`）**: `build_flesh.py` を AST 解析し、全ノード型（8個）・全プロパティ名および `EditAnywhere` 指定（13個）・全接続ピン名（9本）・全 Python API 呼び出しが `api-pins.json` / `api-discovery.json` に実在することを検証（Linux 作業環境で実行し `PIN_OK` を確認済み）。
2. **`flesh-describe.json` ゲート検査（既定動作）**: PC で `describe_flesh.py` を実行した直後に走らせ、`Transform.elements > 1`、`TransformSource.elements >= 1`、`Vertices.BoneMap.nonZero > 0`、`Kinematics.elements > 0`、`0 < Vertices.KinematicWeight.nonZero < Vertices.elements` をすべて満たすことを検査する（現行の壊れた `flesh-describe.json` に対して意図通り上記5項目を検出して終了コード 1 を返すことを確認済み）。

### 2.3 C++ プラグイン（`DeformHarnessExport`）の変更要否
- **変更不要（実装なし）**。
- 理由: `DeformHarnessExportLibrary.cpp` の `SimulateFlesh` は同一 `AActor` 上に `USkeletalMeshComponent`（`Body`）、`UDeformableSolverComponent`、`UFleshComponent`（`FA_Body`）をアタッチして `Solver->WriteToSimulation(Dt, false)` を呼んでおり、`api-sim.json`（lines 878–889, 961–1000）で確認された通り、`UFleshComponent::NewDeformableData` が自動で親アクターの `USkeletalMeshComponent` と `FA_Body` の `TransformSource` を照合してボーン変換を渡すため、C++ 側の修正は必要ない。
- *(参考: 将来もし診断を拡張したい場合の任意案)* `DescribeFlesh`（`DeformHarnessExportLibrary.cpp` lines 417–434）は現在 `FString` 以外の複合型（`TArray<int32>` の `BoneIndices` や `TSet<int32>` の `SourceRoots`）を一括で `"type": "other"` としているため、万一詳細診断が必要になった場合のみ `TArray<int32>` の非空要素数カウントを追加する余地があるが、今回の確認（`KinematicWeight.nonZero` / `BoneMap.nonZero` / `Kinematics.elements` / `Transform.elements` / `TransformSource.elements`）には現行バイナリのままで十分である。

---

## 3. PC 側（Windows / UE 5.8.4）で再実行すべき手順

PowerShell でリポジトリを最新化（`lane/gemini-flesh-kinematic` を取得）し、環境変数 `DEFORM_REPO` を設定した上で、以下の順番で実行する。

### 手順 1: `build_flesh.py` の再実行（U3）
```powershell
$env:DEFORM_REPO = "<repo>"
& "C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "C:\DH\DeformHarness.uproject" -run=pythonscript -script="$env:DEFORM_REPO\tools\deform-harness\ue\scripts\build_flesh.py"
```
- `evidence/deform-stage2/flesh-build.json` が更新され、`graph` が 8 ノード（`Bones` を含む）になっていることを確認する。
- ※初回 U3 と同様、UE 5.8.4 エンジン内部の `ensure`（`DataflowTerminalNode.h:75` 等）によりプロセスの終了コードが `1` になる場合がある。ログ末尾に `[deform-harness] built /Game/DeformHarness/FA_Body.FA_Body ... (8 nodes)` が出ており、次の手順 2 が通れば資産生成は成功している。

### 手順 2: `describe_flesh.py` で `KinematicWeight` 等の非ゼロ件数を確認
```powershell
& "C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "C:\DH\DeformHarness.uproject" -run=pythonscript -script="$env:DEFORM_REPO\tools\deform-harness\ue\scripts\describe_flesh.py"
python "$env:DEFORM_REPO\tools\deform-harness\ue\scripts\check_flesh_describe.py"
```
- `evidence/deform-stage2/flesh-describe.json` が更新され、`check_flesh_describe.py` が `DESCRIBE_OK`（終了コード `0`）を出すことを確認する。具体的に以下を満たしていること:
  - `Transform.elements` が `23` 以上（骨格ボーン群 + 四面体ジオメトリ Transform）
  - `TransformSource.elements` が `1` 以上
  - `Vertices.attributes.BoneMap.nonZero` が非ゼロ（目安: `1520`）
  - `Kinematics.elements` が非ゼロ
  - `Vertices.attributes.KinematicWeight.nonZero` が **非ゼロかつ全頂点数（`1520`）未満**
- **もしここで 1 項目でも `0` のままだった場合は手順 3 に進まず停止すること**（4章の切り分けを参照）。

### 手順 3: `gen_truth.py` の再実行（U4）
まず `truth` 半分（5,065 フレーム、前回約 4.3 分）だけを実行し、`ue-diagnose.mjs` でフレーム 10 以降の重力崩落が解消されていることを確認してから `training` 半分（15,869 フレーム、前回約 17.5 分）を実行する（または `DEFORM_U4_ONLY` を外して通し実行する）。

```powershell
# 3a. まず truth のみ実行して崩落解消を確認する場合
$env:DEFORM_U4_ONLY = "truth"
& "C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "C:\DH\DeformHarness.uproject" -run=pythonscript -script="$env:DEFORM_REPO\tools\deform-harness\ue\scripts\gen_truth.py"
node "$env:DEFORM_REPO\tools\deform-harness\ue-diagnose.mjs" "$env:DEFORM_REPO\evidence\deform-stage2\dump-truth"

# 3b. 崩落が解消されていることを確認したら、通し（truth + training の truth-run.json 統合記録）または training を実行
Remove-Item Env:DEFORM_U4_ONLY -ErrorAction SilentlyContinue
& "C:\Program Files\Epic Games\UE_5.8\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "C:\DH\DeformHarness.uproject" -run=pythonscript -script="$env:DEFORM_REPO\tools\deform-harness\ue\scripts\gen_truth.py"
```
*(注: `gen_truth.py` は実行対象の run のみで `truth-run.json` を書き直すため、`DEFORM_U4_ONLY=truth` で確認した後、最終成果物を揃える際は `DEFORM_U4_ONLY` なしで通し実行するか、前回同様に `truth` と `training` のエントリを両方保持すること。その後 U6 の 2 回目 `configure_mld.py` 以降へ進む。)*

---

## 4. 残る不確実性と切り分け手段

`api-pins.json` はエンジンヘッダー（`.h`）の宣言採取であり、Dataflow ノード `.cpp` 内の評価実装本体は含まれていないため、PC 実機での初回実行時に以下の不確実性が残る。

1. **`FGenerateTetrahedralCollectionDataflowNodes`（Deprecated 5.4）の入力 `Collection` マージ挙動**:
   - `FGenerateTetrahedralCollectionDataflowNodes` は `Input Collection` ピンを持つ（`api-pins.json` lines 313–314）が、`ChaosFleshDeprecatedNodes` の旧ノードであるため、`SkeletalMesh` と `Collection` を同時に繋いだ際に `Bones.Collection` へ追記せず新規コレクションで上書きする実装になっている可能性がゼロではない。
   - **兆候と対処**: 手順 2 の `flesh-describe.json` で `Transform.elements == 1` かつ `TransformSource` 不在のままだった場合がこれに該当する。その場合は、同じく `api-pins.json`（lines 1139–1219）にピン留め済みの現役ノード `FCreateTetrahedronDataflowNode`（`Collection` に `Bones(bImportTransformOnly=True)`、`SourceCollection` に `FSkeletalMeshToCollectionDataflowNode(bImportTransformOnly=False)` を配線；`Method`, `NumCells`, `OffsetPercent` は同名で凍結値をそのまま使用可）または `FAppendTetrahedralCollectionDataflowNode`（`api-pins.json` lines 629–681）に置き換える。
2. **`FKinematicSkeletonConstraintDataflowNode` と `TransformSource` の `SKMName` 照合・ルートボーン座標**:
   - `FSkeletalMeshToCollectionDataflowNode` は `TransformSource` に `SKMName = "Body"` を記録するが、`FKinematicSkeletonConstraintDataflowNode` は `USkeleton`（`SkeletonIn`）のみを受け取る。もしエンジン内部の `FTransformSource::GetTransformSource` が空文字列ワイルドカードを許容せず厳密一致のみを行う実装だった場合、あるいは Blender FBX 書き出しで `"Armature"` ノードが UE に除去されルートボーン（index `0`）が原点ではなく `hips`（高さ約 `86.4 cm`、回転あり）になっている影響を受けた場合、`Transform.elements == 23` なのに `KinematicWeight.nonZero == 0` となる可能性がある。
   - **兆候と切り分け**: 手順 2 で `Transform.elements > 1` なのに `KinematicWeight.nonZero == 0` だった場合は、既存の `probe_kinematics.py`（特に `USkeletalMesh` を直接受け取る候補 `bones_tetbind` を含む）を実行すれば即座に切り分けられる。
   - **ノード `.cpp` 実装の採取手段（`discover_sim.py` 流儀）**: 万一上記が発生しノード内部の呼び出し関数名を確認する必要が生じた場合は、`discover_sim.py` の `ROOTS` / `CALL_FILES` に以下を追加した読み取り専用スクリプトで、エンジンコードをコピーせず呼び出し識別子のみを採取できる。
     - 対象ディレクトリ: `Plugins/Experimental/ChaosFlesh/Source/ChaosFleshNodes`, `Plugins/Experimental/ChaosFlesh/Source/ChaosFleshDeprecatedNodes`, `Source/Runtime/Experimental/Chaos/Private/GeometryCollection/Facades`
     - 対象ファイル正規表現: `(ChaosFleshCreateTetrahedralCollectionNode|ChaosFleshCreateTetrahedronNode|ChaosFleshKinematicSkeletonConstraintNode|ChaosFleshKinematicTetrahedralConstraintNode|CollectionTransformSourceFacade)\.cpp$`
3. **剛体オフセット・回転の有無**:
   - `hips` がルートボーン（index `0`）であるため、手順 3a の `ue-diagnose.mjs` 出力において、フレーム 0〜10 で重心の落下（前回 `164 → 19`）が止まっていることとあわせ、`vsRestSameIndex` がバインド姿勢付近で不自然な剛体オフセット（約 `86 cm` の二重加算など）を起こしていないことを確認されたい。
