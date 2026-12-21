# 3D試着室（仮称）

ブラウザで開いて、VR でアバターに服を着せ替える試着アプリです。インストール不要、アカウント不要、広告なし。データは端末の外に出ません。

**試す**: https://shizukutanaka.github.io/3d-fitting-room/
Quest のブラウザで開くと、そのまま VR に入れます。フラット画面でも全機能が使えます。

A VR-first 3D fitting room that runs entirely in the browser using WebXR. No installs, no accounts, no ads. Your data never leaves your device.

## できること

- VR（WebXR）の中で、等身大のアバターへ光線でそのまま着せ替え
- トップス／アウター／ボトムス／靴／帽子／メガネ／アクセサリーと、名前付きコーデの保存
- 試着マネキン（体型A／B、CC0の彫刻素体から作成）と、身体スケール校正（任意。既定は身長170 cm。自分の身長・脚の比率・VRの世界スケールを入れると、関節位置ごと等身大に合わせる。後からいつでも変更可）
- 服の丈を体の目印で表示（例「膝上 5 cm」）
- 腕の動きや呼吸に合わせ、体と服が少し遅れてなじむ[神経サロゲート軟体物理](docs/NEURAL-CORRECTIVE.md)（端末内で実行）
- 素材ファイルなしの手続き生成のUI音（選択・着替え・写真・静かな室内音）と1アクションのミュート
- 初回だけ表示される1分ガイドと、人物編集・着せ替えのセッション内アンドゥ／リドゥ（平画面ボタン・VRパネル、または Ctrl/Cmd+Z・Ctrl/Cmd+Shift+Z）
- 人物とコーデをシード・復元QR付き写真カード／数秒動画または共有リンク・QRコードで持ち帰り、そのまま完全復元
- 「人物」→「人物リスト」→「全員を書き出す」で全員の名前・体型・着用中の服をJSONに保存。「ファイルから復元」で追加される人物を確認できます。保存済みコーデの一覧、履歴、接続設定は含みません。
- 名前付きコーデは「コーデ」→「コーデを書き出す」で別のJSONに保存。「コーデを復元」で追加分を確認できます。人物や着用中の服は変わりません。空きが足りない場合は一件も追加しません。
- GLB／VRM 1.0 書き出し（three-vrm／Blender／Godot で開けることを実測済み）
- 自分の LLM／画像生成エンドポイントへの接続（任意。接続先とキーは端末内のみ）
- 8言語対応（日本語／English／Español／中文／Français／Deutsch／Português／한국어）

## 原則

- 登場する人物はすべて、パラメータから作られる**架空の成人キャラクター**です。生成は成人の範囲に限るよう設計されており、実在の人物を再現するためのものではありません
- お金は一切絡みません（課金・広告・寄付導線なし）
- 個人データは集めません。人物・コーデ・設定はすべて端末内にだけ保存されます

## 書き出しのライセンス

このアプリから書き出したキャラクター（VRM／GLB と同梱のパラメータ）は **CC0** で提供します。誰でも自由に使えます。アプリ本体のコードは MIT ライセンスです（下記）。

## 開発

```bash
npm install
npm run dev     # 開発サーバ
npm test        # テスト
npm run build   # 本番ビルド（dist/）
```

マネキン素材の作り方と出所は `tools/avatar-pipeline/README.md`。設計の正本は `docs/DESIGN.md`、世界水準の物差しは `docs/WORLD-CLASS.md`、法律・倫理の判定記録は `docs/LEGAL-ETHICS.md` にあります。

## License

MIT — see [LICENSE](LICENSE). Exported characters (VRM/GLB with their parameter JSON) are CC0.
