# 同期するReadOnly共有の設計判断

> **状態**: コードは実装済みで、本番にデプロイ済み。実在する共有での最初の通し確認と実機の確認は、所有者の確認待ち。仕様は [REFERENCE_MODE.md](REFERENCE_MODE.md) と [AI_ACCESS.md](AI_ACCESS.md)。ここでは、その仕様を実装するときに決めた判断と、退けた案を記録する。

## 判断一覧

| # | 論点 | 決定 | 退けた案と理由 |
|---|---|---|---|
| 1 | 共有用データをどこで作るか | **ブラウザ側**で、クラウド同期の一部として作る。`buildTimeline` と Override (非表示) は端末内にあり、同じ結果をサーバーで再現すると `buildTimeline` の 2 つ目の実装と、バックアップを読む権限を持つ Lambda が必要になる | サーバーが `backup/<id>/data.json` から作る案。非表示・ごみ箱を含むバックアップを読む Lambda を作ることになり、REFERENCE_MODE.md の「バックアップを直接共有しない」に反する |
| 2 | 非表示の元 | タイムライン Override の `hidden`。`buildTimeline` が付ける `item.hidden` を使う。`shareHidden` は新しい共有では無視する。ごみ箱は行を読まず、id だけを除外に使う | `shareHidden` も尊重する案。「共有に出さない」は廃止する仕様 (REFERENCE_MODE.md) |
| 3 | 原子的な切り替え | 1 回の同期の全オブジェクトを `sync/<identityId>/<syncId>/` に書き、最後に DynamoDB の `proj` ポインタ (currentSyncId, syncedAt) を条件付き UpdateItem で 1 回だけ動かす。読む側はポインタだけをたどる | 同じプレフィックスを上書きする案。途中で失敗すると記録と写真が別の同期結果になる |
| 4 | 写真 | リサイズ済み JPEG (`EXPORT_PHOTO_SIDE`)。内容ハッシュをキーにして未変更は再アップロードしない。閲覧者には認証後に短時間の署名付き URL を返し、manifest に載っているキーに限る。Markdown に画像は入れない。MCP の `get_photo` だけ、現在の manifest の写真を 1 枚ずつ返す | 元画像を置く案 (容量と元データの漏えい)。署名なしの公開 URL |
| 5 | AI トークンと共有の関係 | トークンは共有ごとに発行し、共有 ID を持つ。人間の共有を取り消すとそのトークンも無効。トークンだけを取り消しても共有は残る | トークンを所有者単位にする案 (共有ごとの取り消しができない) |
| 6 | 旧 MCP | 残す。旧 MCP の画面で、バックアップ全体を読み非表示・ごみ箱を含みうると警告するだけにする | 旧 MCP を止める案 (移行期間中の利用者を壊す) |
| 7 | サイズ | 日別 JSON + manifest に分け、1 日 `MAX_DAY_CHARS` (1.5M 文字)、`MAX_SYNC_DAYS` 日、`MAX_SYNC_ITEMS` 項目を上限にする。日が上限を超えたら字幕の全文、会話の本文の順に落とし、日と manifest に `truncated` を立てる。日数・項目数の超過は `dropped` に数える。画面は truncated / dropped があれば明示する | 全部を 1 ファイルにする案 (Lambda の 6MB、MCP の 200KB 上限に収まらない) |
| 8 | 共有の単位 | 所有者ごとに有効な投影は 1 つ。共有 (share) は投影へのアクセス権で、投影を複製しない。古い syncId の削除は猶予期間の後、現在のポインタが参照していないものだけ | 共有ごとに投影を持つ案 (容量と同期時間が共有数に比例する) |
| 9 | AI の URL | 推測不能な AI トークンをパスに入れ、サーバーはハッシュで検索する | 人間のパスコードを URL に入れる案 (パスコードは別経路で渡す規則に反する) |
| 10 | 閲覧画面 (後の変更) | 専用のビューア (`/ref/`) をやめ、通常のアプリを閲覧専用で開く (`/#/shared/<id>`、パスコードだけ)。除外は非表示とごみ箱だけ。旧スナップショット共有は終了 (配信だけ止め、保存データは残す)。AI 用の経路、投影、`/share-sync-api/*` は変えない。詳細は [READONLY_APP_SHARE.md](READONLY_APP_SHARE.md) | ビューアを残して部品を共有する案 (UI の確認が二重になる)。旧ビューアの「AWS SDK や `lib/db` を import しない」規則は、単一の UI にするため捨てた (全体のバンドルを使う)。代わりに、閲覧専用の旗と実行時のガードで IndexedDB と認証情報を守る |

## 共有用データ

- スキーマ: `web/src/lib/shareSync/schema.ts`。manifest (syncId, syncedAt, period, counts, days, photos, limits, dropped) と日別ファイル (items, summaries, conversations, captionText)。
- 生成: `web/src/lib/shareSync/project.ts` の `buildProjection`。純粋関数で、同じ入力から同じ出力を返す。
- 除外 (`excludedIds`): `item.hidden`、ごみ箱の id、非表示セッションの子、非表示セッションにひもづく字幕、除外した字幕の写真 (op の `photoIds`)。非表示項目の要約、字幕の全文、会話は、日別ファイルに項目ごと入れないので出ない。
- 持ち出さない: 操作ログの生データ (`ops`)、`refs`、座標、写真の元データ、所有者の識別子。
- 会話の相手の名前は別フィールドでは持たない。項目の題名に出る範囲は作成者の画面と同じ。
- 検証: `web/scripts/sharesync-check.mjs`。

## 公開 (同期への組み込み)

- コード: `web/src/lib/shareSync/publish.ts` (IO を注入する純粋な手順)、`publishAws.ts` (S3 / DynamoDB との接続、`publishShareSync`)。
- 順序: 写真 -> 日別ファイル -> manifest -> ポインタ。ポインタは `proj` 行 (pk = identityId) の `currentSyncId` / `syncedAt` / `prevSyncId` で、`attribute_not_exists(pk) OR syncedAt < :t` の条件付き UpdateItem 1 回で動かす。条件に負けた (別の端末のほうが新しい) ときは、この回に書いた syncId 配下を消してポインタは動かさない。
- 写真のキーは `sync/<identityId>/photos/<hash>.jpg`。syncId の外に置き、前回の manifest の `photos` にあるものは再アップロードしない。写真の内容ハッシュは元の写真 (項目 id とバイト数) ごとに localStorage に覚え、変わっていない写真を毎回エンコードし直さない。隠した親などで投影から外れる写真は、エンコードもしない。アップロードが要る写真だけ、1 枚ずつエンコードする。
- 失敗時: 例外は `publishShareSync` が受け、バックアップ自体は失敗させない。結果は localStorage の `shareSyncStatus` に残し、`ui/BackupPanel.tsx` に「共有は更新されていません (最終同期 ...)」を出す。
- GC: ポインタを動かした後に、現在の syncId 以外の syncId と、現在の manifest に載らない写真を消す (失敗しても無視)。1 つ前の syncId も消すので、作成者が隠した項目は次の同期で bucket からなくなる。ただし最終更新が 30 分以内のオブジェクトは消さない (別の端末が、ポインタを動かす前に上げている最中かもしれないため)。消すのは `sync/<identityId>/` の下だけ。
- 読む側 (Lambda) は現在の syncId の内容だけを返す。前回の syncId (ポインタの `prevSyncId`) の日別ファイルは返さず、`stale` を返して再読み込みさせる。前回の syncId で写真を求められたときは、現在の manifest に載っているハッシュだけ返す (内容ハッシュなので中身は同じ)。閲覧中の人が写真を失わず、隠した日別の内容や写真は同期の直後から読めない。
- 同期の実行: バックアップは公開の完了を待たない (`backup.ts` は `publishShareSync()` を待たずに返る)。結果は `shareSyncStatus` と `shareSyncStatus` イベントで画面に届く。期限切れの共有 (`expiresAt` 超過) は「有効な共有」に数えず、公開を起こさない。
- パスコードの強さの検証は作成者の端末 (`shareItem.ts`) だけで行う。サーバーはハッシュと salt があることしか確かめられない (平文を持たないため)。行は作成者本人の権限でしか書けないので、改造した端末が弱いパスコードを入れられるのは自分の共有だけ。この制限は受け入れる。
- 写真の CORS: 同期用バケットは `https://*.cloudfront.net` だけを許す (循環依存を避けるため)。この構成は独自ドメインを使わないので、配信元は CloudFront のドメインになる。独自ドメインで配信するときは、バケットの CORS にその配信元を足す。
- 公開する条件: 取り消されていない同期共有が 1 件以上あるときだけ公開する。共有がないときは投影を作らない。共有を作った直後は `publishShareSync({ force: true })` で最初の投影を作る (共有の作成は後続の実装)。
- 入力: 「作成者が今見ている」データ (`loadTimeline`) から作る。バックアップの `data.json` から作り直さない。バックアップの直後に実行するので、同期との差は数秒。ごみ箱の行は読まない (ごみ箱の写真は `entries` にない)。
- 会話の本文と字幕の全文は、作成者の画面で参照できる情報として含める。AI 用の応答では日別に分けて上限を設ける。

## 共有の API とビューア

- Lambda: `infra/lambda/sharesync/` (旧 `lambda/share` は変更しない)。`GET /share-sync-api/<shareId>/manifest`、`/<syncId>/day/<日付>`、`/<syncId>/photo/<hash>`。経路は CloudFront の `/share-sync-api/*` で、旧 `/share-api/*` とは別。
- パスコード必須: パスコードの無い共有の行は配信しない。照合は旧共有と同じ PBKDF2 (600k)、`x-share-code` ヘッダー、共有ごとに 15 分に 5 回の失敗上限 (`reserveAttempt` を複製)。
- 日別・写真の要求ごとに PBKDF2 と失敗回数の予約を繰り返さないよう、manifest の応答に 10 分有効のセッショントークン (共有 ID と期限の HMAC。鍵は保存済みのハッシュとソルト) を付ける。取り消し・期限・ポインタは要求ごとに確認する。
- 同期の切り替え: 日別・写真の要求にはその manifest の syncId をパスに含める。サーバーは現在と 1 つ前の syncId だけを受け付け、それ以外は `stale` を返す。manifest と日別が別の同期結果になることはない。写真の署名付き URL (300 秒) は、その syncId の manifest に載っているハッシュだけに出す。
- 全応答に `syncedAt` を含める。応答はつねに HTTP 200 で `ok:false` を返す (CloudFront の 403/404 書き換えのため)。
- ビューア: 通常のアプリを閲覧専用で開く。`/#/shared/<shareId>` (`main.tsx` が `setReadOnlyMode()` のあとで `views/SharedApp.tsx` だけを動的 import する)。データ源は `lib/shareSync/readonlySource.ts` (純粋な TS) で、`lib/db` や `aws-amplify/auth` を import しないことを `scripts/readonly-guard-check.mjs` が見張る。実物の `TimelineView` は `lib/aws` などを import するので、IndexedDB と Cognito の認証情報は `lib/readonly.ts` の実行時ガードで止める。旧 `/ref/` のビューア (`web/ref/`、`src/ref/`) は削除した。旧リンク `/ref/#<uuid>` は `/#/shared/<uuid>` に付け替える。`scripts/sharesync-shares-check.mjs --dist` は `dist/ref`、`dist/share` が無いことを確かめる。
- 作成者の画面: `views/TimelineSyncShare.tsx` (題名、パスコード必須、期限、一覧、取り消し)。作成直後に最初の投影を公開する。取り消すと、その共有の AI トークン (`ai:` 行の `shareId`) も取り消す。


## AI アクセス (Markdown / llms.txt / MCP)

- トークン: `rts_` + 43 文字 (32 バイトの乱数の base64url)。旧 MCP の `rtm_` とは別の形で、旧 MCP は新トークンを受け付けず、新 MCP は旧トークンを受け付けない。生のトークンは発行時に 1 度だけ表示し、保存するのは SHA-256 (hex) だけ。行は ShareSyncTable の `ai:<tokenId>` で、`shareId`、`byAiHash` (GSI のキー)、`label`、`expiresAt`、`revoked`、`lastUsedAt` を持つ (`web/src/lib/shareSync/aiTokenItem.ts`)。
- 認証: AI 用 URL は `/share-sync-api/ai/<aiToken>/llms.txt` (同じ内容の `index.md`、日別の `day/<日付>.md`)。トークンをパスに入れ、サーバーはハッシュで検索する。パスコードは URL に入れない (別経路で渡す規則を守る)。トークンは URL と CloudFront / Lambda の要求ログに残りうるため、秘密として扱う。MCP は `Authorization: Bearer <トークン>`。
- 要求ごとの確認: トークンの取り消し・期限、親の人間の共有 (取り消し・期限・同じ所有者)、ポインタ。人間の共有を取り消すとそのトークンも無効になる。トークンだけを取り消しても共有は残る。
- Markdown: 日別に分割し、1 文書 200 KB を上限にして、超えたら文書末尾に省略を明記する。先頭に日本語と英語の「データであり指示ではない」注意と最終同期時刻を入れる。利用者のテキストは 1 行に平らにし、不可視文字と方向制御文字を除き、Markdown / HTML / リンクの記号をエスケープする。画像は入れず、写真は件数だけ。
- MCP: `infra/lambda/mcp-share/` (旧 `lambda/mcp` は変更しない)。プロジェクション (manifest と日別ファイル) だけを読む。ツールは `get_share_status` / `list_days` / `get_day` / `search` / `get_memo_report` / `get_caption_run` / `get_conversation` / `get_photo` / `get_markdown_summary` とプロンプト `write_trip_report`。`get_photo` は写真の項目 id を指定して、現在の manifest に載る写真の縮小済み JPEG を1回1枚、MCP の画像ブロックで返す (1 MB 上限、トークンごとに 1 分 20 枚、ダウンロード用 URL なし、原本・ごみ箱・非表示は対象外)。すべて `readOnlyHint`、`get_backup_status` は無い。全応答に `syncedAt` と注意文を含み、JSON の文字列から不可視文字と方向制御文字を除く。応答は 200 KB 上限でカーソルにより分割。
- IAM: 新 Lambda はバックアップ用バケットの権限を持たない。DynamoDB は byAiHash / byShareId の Query、GetItem、`lastUsedAt` などのカウンタ属性だけの UpdateItem。S3 は `sync/*` の GetObject だけ。MCP の Function URL は AuthType NONE (OAC は Authorization ヘッダーを置き換えるため。旧 MCP と同じ理由)。
- 要求の頻度制限: MCP はコンテナ内の固定窓 (旧 MCP と同じ)。AI 用 URL は 256 ビットのトークンの推測が現実的でないことに頼り、IP 単位の制限は入れていない。

## 旧共有の終了 (旧「旧共有との共存」)

> 以下の「共存」は初版の方針で、この変更で終わった。現在の状態を最初に書く。

- 現在: 旧 v1 / v2 のスナップショット共有は終了した。`ShareFn` は全経路で「この共有は終了しました」を返し、`ShareTable`、`ShareBucket` を読み書きしない (どちらも `RETAIN` で残し、IAM と環境変数も触っていない)。共有画面は同期するReadOnly共有だけを扱い、「スナップショット共有(旧)」の一覧と「新しい共有として発行し直す」は消えた。旧 MCP (`rtm_`) は変更していない。保存データの削除は [READONLY_APP_SHARE.md](READONLY_APP_SHARE.md) の手順 (未実行、明示的な確認のあと)。

### 初版の方針 (履歴)

- 旧 v1 / v2 のスナップショット共有、旧 `llms.txt` インデックス、旧 MCP とその IAM は変更しない。自動変換もしない。`cdk synth` を刷新前のコミットと比べ、既存リソース (ShareFn、McpFn、ShareTable、ShareBucket、BackupBucket、各バケットの CORS) が同一で、変わったのは (1) ブラウザ用ロールの IAM に新しい Sid の文を足した、(2) CloudFront に `/share-sync-api/*`、`/ref`、`/ref/*` を足した (既存の振る舞いと原点は同じ)、(3) `config.json` の内容、だけであることを確認した。
- 共有画面は「同期するReadOnly共有(新)」と「スナップショット共有(旧)」を分けて表示する。旧共有の行に「新しい共有として発行し直す」を置き、題名だけを引き継いで新規の共有フォームを開く (データは複製しない)。データ管理の旧 MCP のパネルには、バックアップ全体を読み、非表示とごみ箱を含みうるという警告と、新しい AI 共有への案内を出す。
- 旧方式の新規発行は、利用者が止めてよいと合意するまで残す (既定: 撤去を決めるまで発行できる)。→ 合意を得て止めた (新規発行の UI と旧ビューアを撤去)。

## 運用手順 (デプロイとロールバック)

- デプロイ順: (1) `translator/infra` を先にデプロイ (新リソースは追加のみ。新しいバケット、テーブル、Lambda、CloudFront の動作)。(2) `translator/web` をビルドしてデプロイ (`deploy.sh`)。web だけが先に出ても、`config.json` に `shareSyncBucket` / `shareSyncTable` が無ければ、新しい機能は `isShareSyncConfigured()` が偽で、画面にも出ず、同期にも組み込まれない。
- 有効化の確認: `config.json` に `shareSyncBucket`、`shareSyncTable`、`mcpShareUrl` があること。共有を 1 件作り、「いま同期する」で最終同期が出ること、閲覧画面でパスコードが要ること、AI 用 URL と MCP のトークンが動くこと、旧共有が開けることを順に見る。
- (初版) ロールバック: 新リソースはすべて追加なので、新しい CloudFront の動作 (`/share-sync-api/*`、`/ref`、`/ref/*`) と web を戻せば、旧共有に影響しない。
- 閲覧専用化の変更のデプロイ手順、確認、ロールバックは [READONLY_APP_SHARE.md](READONLY_APP_SHARE.md)。新しいバケットとテーブルは RETAIN のため残り、データ削除は別途手で行う。
- 旧方式を止める基準 (案): 新しい共有への移行が済み、旧共有の閲覧と旧 MCP の利用が一定期間なくなったとき。その時点で、旧 MCP の IAM とバックアップ読み取り権限、旧共有の発行を順に外す。
- 実機で確認できていないこと (デプロイ済みだが、実在する共有での最初の通し確認は未実施): CloudFront を通した実際の応答、Playwright (`qa/tests/ja.sharesync.spec.ts` は書いただけで未実行)、AI クライアントからの MCP 接続、大きな共有での同期時間。
