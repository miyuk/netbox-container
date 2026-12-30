# netbox-home-map

NetBox の登録内容から、拠点・セグメント別のネットワークマップを描く NetBox プラグインです。NetBox 4.7 用です。

- **読み取り専用。** 自分のテーブルを持たず、NetBox のデータを書き換えません。
- **権限は NetBox のまま。** ページ自体はデータを持たず、ブラウザーがログイン中のユーザーとして NetBox の REST API を読みます。見せたくないものは、NetBox の閲覧権限で制限できます。API トークンは使いません。
- **表示するのは登録内容だけ。** 機器が実際に動いているかは確認しません。

## 画面

「Plugins」メニューの「ネットワークマップ」、または `/plugins/home-map/` で開きます。

| 表示 | もとになる登録 |
| --- | --- |
| 拠点ごとの区画 | サイト。プレフィックスの拠点は、スコープ（サイトかロケーション）、VLAN のサイト、VLAN グループ名、VLAN 名や説明、上位のプレフィックス、中にある機器の順に判断します |
| 一番上のルーター | 役割がルーターの機器のうち、その拠点で最も多くのセグメントに IP アドレスを持つもの |
| 雲の印と回線名 | ルーターにケーブルでつながっている回線 |
| セグメントの枠 | プレフィックス（Container は、直接入っている IP アドレスがあるときだけ） |
| ルーターからの実線 / 点線 | そのセグメントにルーターの IP アドレスが登録されている / いない |
| 機器の色と絵 | 役割の名前（ルーター、スイッチ、ハイパーバイザー、K3s、ストレージなど）と、機器か仮想マシンか |
| ホスト名つきの枠 | 仮想マシンの Device |
| 点線の機器 | 状態が Active 以外 |
| 右下の数字 | 登録されているサービスの数 |
| 地球の印 | 機器に割り当てられていない IP アドレス。VIP は別の印になります |
| 青い線 | ケーブル。機器を選ぶか「配線」を入れると出ます。拠点のルーター同士は常に出ます |

選んだ拠点と機器はページの URL に入るので、ブックマークできます。マップは IPv4 で描きます。IPv6 アドレスは機器の詳細に出ます（IPv6 しか登録がないものは「IPv4 アドレス未登録」の枠に入ります）。

## 導入

このリポジトリの `Dockerfile` が、ここにあるソースからビルドしてイメージに入れます。使うには、実行時の `PLUGINS`（Helm チャートでは値の `plugins`）に `netbox_home_map` を足します。`netbox_branching` を使っている場合は、それより前に置きます。

テーブルを増やさないので、データベースの移行はありません。外すときは `PLUGINS` から消すだけです。

ほかのイメージに入れるときは、`PLUGINS` に入った状態で `collectstatic` を実行してください。この順番でないと、画面の CSS と JavaScript が入りません。

## 開発

コマンドは、このフォルダー（`plugins/netbox-home-map`）で実行します。

```
node --test "test/*.test.mjs"
```

NetBox に組み込んだ状態は、Podman で確かめられます。このプラグインだけを入れた NetBox 4.7.1 を、作り物のデータで立てます。待ち受けるのは 127.0.0.1 だけです。

```
python -m build --wheel
node tools/netbox-test.mjs up      # 起動（5 分ほど）。パスワードは test/netbox/test.env にできます
node test/netbox/check.mjs         # ログイン、権限、画面のファイル、API の応答を確認
node tools/netbox-test.mjs down    # 片付け
```

版を上げるときは、`netbox_home_map/version.py` と、JavaScript の `import` に付いた `?v=` をそろえます（ずれているとテストが失敗します）。新しいマイナー版の NetBox に上げる前は、`test/netbox/Containerfile` の版を替えて確認します。

| ファイル | 役割 |
| --- | --- |
| `netbox_home_map/*.py` | プラグインの登録、メニュー、ページ |
| `netbox_home_map/static/netbox_home_map/data.js` | API の読み取りと整理 |
| `netbox_home_map/static/netbox_home_map/model.js` | 何をどの枠に描くか、検索 |
| `netbox_home_map/static/netbox_home_map/layout.js` | 位置の計算 |
| `netbox_home_map/static/netbox_home_map/map.js` | 描画、移動と拡大縮小、キーボード操作 |
| `netbox_home_map/static/netbox_home_map/home-map.js` | ページ全体（ツールバー、詳細） |
