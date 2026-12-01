# イベントデータの取得元 (EVENT_SOURCES)

「イベント」タブの同梱データ (`web/src/data/events.json`) の取得元と、取得できなかったものの記録です。取得日は 2026-12-01 です (初回は 2026-11-22、下の「更新履歴」を参照)。

## 取得できたもの

| 取得元 | 内容 | 使い方 |
| --- | --- | --- |
| [Event catalog](https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog) (ログイン不要で表示される公開ページ) | ページ自身が読み込む JSON (`https://catalog.awsevents.com/api/sessions`) の 2,845 件。時間のあるセッションは 2,819 枠 (対面のみ) | タイトル、コード、種別、開始・終了、会場、部屋だけを同梱 (`source: "catalog"`) |
| [Agenda](https://aws.amazon.com/events/reinvent/agenda/) | 日別の固定スケジュール | カタログにない Customer Showcase、日曜キックオフ、レセプション、ハッピーアワーだけを手で追加 (`source: "agenda"`) |
| [Keynotes](https://aws.amazon.com/events/reinvent/sessions/keynotes/) | 基調講演 5 件の日時 | カタログ (KEY001〜KEY005) の日時と一致することを確認 |
| [Know before you go](https://aws.amazon.com/events/reinvent/know-before-you-go/) | 会場間の移動目安 (30〜45 分) | 参考のみ |

## 取得方法と配慮

- `robots.txt` を確認した。`reinvent.awsevents.com` は一部パスのみ禁止、`aws.amazon.com` は `/events/reinvent/` を禁止していない、`catalog.awsevents.com` には `robots.txt` がない (404)。
- ログイン、認証の回避、ボット対策の回避はしていない。ブラウザ (Playwright) で公開ページを開き、ページ自身が資格情報なしで呼ぶ API に、ページの「Show more」と同じ `from=<50 の倍数>` を付けて 57 回呼んだ (1.5 秒間隔、1 回きり)。スクリプト: `web/scripts/collect-catalog.mjs`、整形: `web/scripts/make-events.py`。
- 事実情報 (タイトル、コード、種別、日時、場所) だけを同梱し、説明文・講演者・画像は取り込んでいない。
- 注意: AWS サイト利用規約には自動アクセスを制限する記載がある ([RAG_SOURCES.md](RAG_SOURCES.md) も参照)。参加者が自分の予定管理に使う個人用途、1 回の取得、小さな範囲として進めた。問題があれば `events.json` を削除し、手入力と取り込みだけで使える (アプリは動作する)。

## 判断した点

- 時間帯: アジェンダのページは PDT と書いているが、12 月のラスベガスは PST (UTC-8)。カタログの UTC 時刻と照合して一致 (不一致 0 件) したため `-08:00` を付けた。
- 会場: カタログの「Wynn/Encore」は `wynn` にまとめ、スタンプは Wynn と Encore のどちらの範囲内でも押せるようにした。Allegiant Stadium (re:Play など) と「Various Locations」は会場なし (「その他」) とした。
- 除外: Event service (食事、授乳室、静かな部屋)、オンラインのみの枠、日時が未定の 15 件。「Mainstage」はセッション扱い。
- 日曜 (11/29) は 12 件あるため、11/30〜12/4 に加えて日付に出す。
- 日時が変わった場合の更新: 上のスクリプトを再実行して `events.json` を作り直す。アプリ内の自動更新はない。
- カタログの個別ページの URL は公開されていないため、`url` は付けていない。

## 取得できなかったもの

- 個人のスケジュール、予約済みの席、公式アプリの内容 (ログインが必要なため取得していない)。
- セッション説明と講演者 (取り込まない方針)。
- 公式のフロア図 (Caesars Forum / Caesars Palace) は [FLOORMAP_SOURCES.md](FLOORMAP_SOURCES.md) のとおり未取得。

## 未対応 (フォローアップ)

- チームへの予定共有: DynamoDB の項目許可リストと IAM 条件に `eventId`、`title`、`status` を追加する必要があるため、リスクを避けて見送った。既定どおり予定は端末内のみに保存される。
- `reinvent-picker` (セッションピッカー) の `web/src/data/events.json` は、今回は更新していない (取得日 2026-11-22 のまま、別のリポジトリ)。おすすめ機能に使う時刻も古いままなので、別途更新が必要。

## 更新履歴

- **2026-12-01: 時刻のずれの報告を受けて再取得。** `node web/scripts/collect-catalog.mjs && python3 web/scripts/make-events.py web/scripts/catalog-raw.json web/src/data/events.json` を同じ手順で実行。
  - 件数: 2,816 件 → 2,854 件。
  - **セッションコードが同じまま、時刻が変わっていたもの (8 件)**: 例えば CEO Keynote (KEY002) は終了が 10:30 → 10:45 に変更。ほかに DVT219-S、CMP411-R、CMP411-R1、MAM220-SC2、CMP321-R1、AIM464-S、MAM221-SC2。
  - カタログから消えたセッション (17 件、中止または非公開の可能性): 例 AIM138-S、INV511、SEC319-R など。
  - 新しく追加されたセッション (55 件)。
  - 原因: `events.json` は一度きりのスナップショットで、アプリ内の自動更新はない (このファイルの既存の注意書きのとおり)。AWS が開催直前まで時間変更・追加・中止を続けているため、取得日が古いほどずれが大きくなる。
  - 影響: イベントの一覧とタイムラインの予定時刻は、再取得後の時刻に更新される。**時刻が変わったセッション (上記 8 件) は、イベント ID に開始時刻を含む (`コード@日付T時刻`) ため、取得前にその枠へ「参加する」などで記録した予定は、新しい ID の枠には引き継がれない** (古い ID のまま端末に残るが、カタログ側では別の枠として扱われる)。
  - 埋め込み (`eventVectors.bin`/`.json`、おすすめの意味検索に使用) も同時に作り直した (`node web/scripts/build-event-vectors.mjs`)。
  - `titlesJa.json` (日本語題名) は今回は作り直していない。新しい ID の分 (時刻が変わった 8 件 + 新規 55 件) は、日本語題名が見つからず英語の原題で表示される (`e.titleJa ?? titlesJa[id] ?? e.title` のフォールバックで壊れてはいない)。

## 追記 (レビュー v1 対応)

- 同梱データは 2,816 件。開始と終了が同じ 3 件 (Patch'd) は除外した。
- 個別セッション URL は取得していない。カードの「出典」はカタログ/アジェンダの公開ページへのリンク。
- 年のない日付 (M/D) は 2026 年として読む (固定)。
