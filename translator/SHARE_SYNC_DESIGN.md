# 同期するReadOnly共有の設計判断

> **状態**: 実装中。仕様は [REFERENCE_MODE.md](REFERENCE_MODE.md) と [AI_ACCESS.md](AI_ACCESS.md)。ここでは、その仕様を実装するときに決めた判断と、退けた案を記録する。

## 判断一覧

| # | 論点 | 決定 | 退けた案と理由 |
|---|---|---|---|
| 1 | 共有用データをどこで作るか | **ブラウザ側**で、クラウド同期の一部として作る。`buildTimeline` と Override (非表示) は端末内にあり、同じ結果をサーバーで再現すると `buildTimeline` の 2 つ目の実装と、バックアップを読む権限を持つ Lambda が必要になる | サーバーが `backup/<id>/data.json` から作る案。非表示・ごみ箱を含むバックアップを読む Lambda を作ることになり、REFERENCE_MODE.md の「バックアップを直接共有しない」に反する |
| 2 | 非表示の元 | タイムライン Override の `hidden`。`buildTimeline` が付ける `item.hidden` を使う。`shareHidden` は新しい共有では無視する。ごみ箱は行を読まず、id だけを除外に使う | `shareHidden` も尊重する案。「共有に出さない」は廃止する仕様 (REFERENCE_MODE.md) |
| 3 | 原子的な切り替え | 1 回の同期の全オブジェクトを `sync/<identityId>/<syncId>/` に書き、最後に DynamoDB の `proj` ポインタ (currentSyncId, syncedAt) を条件付き UpdateItem で 1 回だけ動かす。読む側はポインタだけをたどる | 同じプレフィックスを上書きする案。途中で失敗すると記録と写真が別の同期結果になる |
| 4 | 写真 | リサイズ済み JPEG (`EXPORT_PHOTO_SIDE`)。内容ハッシュをキーにして未変更は再アップロードしない。閲覧者には認証後に短時間の署名付き URL を返し、manifest に載っているキーに限る。AI 用 Markdown / MCP に画像は入れない | 元画像を置く案 (容量と元データの漏えい)。署名なしの公開 URL |
| 5 | AI トークンと共有の関係 | トークンは共有ごとに発行し、共有 ID を持つ。人間の共有を取り消すとそのトークンも無効。トークンだけを取り消しても共有は残る | トークンを所有者単位にする案 (共有ごとの取り消しができない) |
| 6 | 旧 MCP | 残す。旧 MCP の画面で、バックアップ全体を読み非表示・ごみ箱を含みうると警告するだけにする | 旧 MCP を止める案 (移行期間中の利用者を壊す) |
| 7 | サイズ | 日別 JSON + manifest に分け、1 日 `MAX_DAY_CHARS` (1.5M 文字)、`MAX_SYNC_DAYS` 日、`MAX_SYNC_ITEMS` 項目を上限にする。日が上限を超えたら字幕の全文、会話の本文の順に落とし、日と manifest に `truncated` を立てる。日数・項目数の超過は `dropped` に数える。画面は truncated / dropped があれば明示する | 全部を 1 ファイルにする案 (Lambda の 6MB、MCP の 200KB 上限に収まらない) |
| 8 | 共有の単位 | 所有者ごとに有効な投影は 1 つ。共有 (share) は投影へのアクセス権で、投影を複製しない。古い syncId の削除は猶予期間の後、現在のポインタが参照していないものだけ | 共有ごとに投影を持つ案 (容量と同期時間が共有数に比例する) |
| 9 | AI の URL | 推測不能な AI トークンをパスに入れ、サーバーはハッシュで検索する | 人間のパスコードを URL に入れる案 (パスコードは別経路で渡す規則に反する) |

## 共有用データ

- スキーマ: `web/src/lib/shareSync/schema.ts`。manifest (syncId, syncedAt, period, counts, days, photos, limits, dropped) と日別ファイル (items, summaries, conversations, captionText)。
- 生成: `web/src/lib/shareSync/project.ts` の `buildProjection`。純粋関数で、同じ入力から同じ出力を返す。
- 除外 (`excludedIds`): `item.hidden`、ごみ箱の id、非表示セッションの子、非表示セッションにひもづく字幕、除外した字幕の写真 (op の `photoIds`)。非表示項目の要約、字幕の全文、会話は、日別ファイルに項目ごと入れないので出ない。
- 持ち出さない: 操作ログの生データ (`ops`)、`refs`、座標、写真の元データ、所有者の識別子。
- 会話の相手の名前は別フィールドでは持たない。項目の題名に出る範囲は作成者の画面と同じ。
- 検証: `web/scripts/sharesync-check.mjs`。

## 未決・後続

- 同期の失敗時は前回のポインタを残し、最終同期日時を画面に出す (投影の公開処理で扱う)。
