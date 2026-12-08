> **注記: MCP の経路は止めている。** AWS Quick の MCP 連携には Quick の Enterprise 契約が必要だが、オーナーは契約していない。代わりに、Web で読める Markdown の共有リンクを作った。[AI_ACCESS.md](AI_ACCESS.md) を参照。以下は調査時の記録として残す。

# MCP 連携 (Amazon Quick から re:Translate の記録を読む) 設計

状態: **フェーズ (a) 調査と設計のみ。サーバーはまだ作っていない。** 実装は (b) 検証用スタック、(c) 本番デプロイ、(d) 文書と QA の順。
目的: 出張の記録から報告書を作る。Amazon Quick (AWS Quick) のチャットから、メモ、写真と説明文、タイムライン、字幕、会話履歴、場所を **読み取り専用** で引く。書き込み系のツールは作らない。

## 1. データの棚卸し: Quick から見えるもの / 見えないもの

ほとんどのデータは端末の IndexedDB にだけある。サーバーに届くのは次の 3 種類だけで、MCP サーバーはその範囲しか読めない。

| 経路 | 場所 | 内容 | 鮮度 |
| --- | --- | --- | --- |
| クラウドバックアップ | S3 `backup/<identityId>/data.json` と `blobs/...` | 下の表 | 手動、または自動バックアップが ON のとき「アプリ起動時に前回から 12 時間以上経っていたら」 |
| ハンズオンの受け渡し | S3 `backup/<identityId>/handson/inbox/` | スマホから送った写真と OCR テキスト | 14 日で自動削除 (タグ `handoff=1`) |
| 共有リンク (Issue #4) | ShareTable / ShareBucket | 公開用のスナップショット (`shareHidden` を除いた時刻表と写真) | 発行した時点 |

### data.json (lib/backup.ts, BACKUP_VERSION 1) に入っているもの

| 区分 | 中身 | 報告書での使い道 |
| --- | --- | --- |
| `main.reports` | メモ (報告書) の id、タイトル、作成/更新時刻、AI 報告書本文 `output` | メモの一覧と既存の AI 下書き |
| `main.entries` | メモの本文 (text)、写真 (photo)、キャプション (caption)、`at`、`rev`。写真は `blobs/entries/<id>/photo`、切り出し前は `.../photoOriginal` | メモと写真と説明文 |
| `main.events` / `main.plans` | 自分で追加した予定、参加/見送り/スタンプの状態 | 参加したセッションの確認 |
| `main.convSessions` | 会話の履歴 (開始/終了、相手、言語、行ごとの原文と訳) | 会話履歴 |
| `main.camShots` | カメラで撮った写真 (`image`, `thumb`)、OCR の文字ボックス、AI 説明、会場 | 写真と OCR テキスト、ハンズオンに使った写真 |
| `main.askThreads` | 質問タブの履歴 (質問、回答、出典) | 調べたこと |
| `main.prefs` / `main.recoAi` | おすすめの好み、AI おすすめのキャッシュ | 報告書には不要 (出さない) |
| `timeline.fixes` | 位置の記録 (約 110 m に丸め、場所 id 付き) | 移動と滞在、場所 |
| `timeline.overrides` | 時刻の修正、非表示 (`hidden`)、共有から除外 (`shareHidden`)、グループの表紙 (`cover`)、手動項目 | 時系列の補正 |
| `oplog.ops` / `oplog.texts` | 操作ログと字幕の本文 (字幕の本文は設定でテキスト保存が ON のときだけ) | 字幕セッションの行 (英語と日本語) |
| `local` | `currentReportId`, `timelineRec`, `oplogOn`, `oplogCaptionText`, `tlShowOps`, `convSettings` | 何が記録対象かの判断 |
| `blobs`, `blobStamps` | 写真オブジェクトのキーとサイズ、`<bytes>:<rev>` | 写真の取得 |

### 入っていない (Quick から見えない) もの = ギャップ

1. **ハンズオンの記録 (Issue #16 Phase 1)**: 別 DB `retranslate-handson` (`labs`, `shots` = 画像、OCR テキスト、手順番号) は **バックアップ対象外**。サーバーに出るのは Phase 2 の「スマホから PC へ送った写真」だけで、`handson/inbox/<id>.jpg` と `<id>.json` (id, at, ocrText)、14 日で消える。ハンズオンの lab の名前、メモ、手順はどこにも無い。
2. **話してメモの下書き** (localStorage `memoDraft:*`)。確定前の文章。
3. 上のリストに無い localStorage (位置共有の設定など) と、チームの位置情報 (DynamoDB に 24 時間だけ)。
4. **公式セッションカタログ** は端末のアプリに同梱されたデータ (`web/src/data/events.json`, `titlesJa.json`)。バックアップにはない。サーバー側でセッション名を出すには同じファイルを Lambda に同梱する必要がある。
5. 鮮度: 自動バックアップは既定 OFF で、アプリを開いたときだけ動く。**最後のバックアップより後の記録は Quick から見えない。** すべてのツールの結果に `backup.createdAt` と「それ以降は含まれない」旨の注意を付ける。

本番バケットの確認 (キー一覧だけ、中身は読んでいない): `backup/` 直下に 12 個の identity プレフィックスがある。そのうち大きい `data.json` (約 1.9 MB、最終更新 2026-12-06) が 1 つ。ほかは QA 用の小さい (約 0.7 KB) もの。どれが実際のオーナーのものかは、連携設定 (4.3) のときにオーナー本人が確認する。

### ギャップへの対応 (提案、今回は実装しない)

- ハンズオン DB を `data.json` に任意キー `handson` として追加する案は、バックアップの形式と復元に触るため、別の Issue として扱う。進め方は Issue #25 と同じ (キーを足すだけ、古い版は無視、復元は足りない行を足すだけ、バックアップを消さない、写真は `blobs/handson/...`)。今回の MCP は、`data.json` に `handson` が **あれば** 読む (無ければ「未バックアップ」と返す) ようにしておけば、後で追加しても MCP 側の変更は要らない。
- 当面は inbox の写真と OCR を `get_handson_inbox` で見せる (14 日以内のものだけ)。

## 2. Quick の要件 (AWS ドキュメントで確認できたこと)

出典: [MCP integration (Quick User Guide)](https://docs.aws.amazon.com/quick/latest/userguide/mcp-integration.html)、[Cognito: scopes, M2M, resource servers](https://docs.aws.amazon.com/cognito/latest/developerguide/cognito-user-pools-define-resource-servers.html)。

確認できた:
- リモート MCP サーバーのみ。**HTTP ストリーミング (Streamable HTTP) が推奨**、SSE より優先。stdio は不可。インターネットから届く HTTPS のエンドポイントで足りる (VPC 接続は私的サーバー用で不要)。
- **前提は AWS Quick の Enterprise サブスクリプション。** オーナーのアカウントで有効か要確認。
- 認証は 3 種類: OAuth ユーザー認証、サービス間 (クライアント認証情報)、認証なし。
- OAuth は、最初に認証なしで MCP エンドポイントを呼び、401 の `WWW-Authenticate` の `resource_metadata` (RFC 9728 の Protected Resource Metadata) を辿る。無ければサーバールートの well-known にフォールバックする。認可サーバーの `/.well-known/oauth-authorization-server` を読む。
- 認可サーバーが DCR (動的クライアント登録) か CIMD に対応すれば登録は自動。**どちらも無ければ手入力**: Client ID、(Public なら不要な) Client Secret、Token URL、Authorization URL、Redirect URL。
- PKCE (S256) と Resource Indicators (RFC 8707、`resource` パラメータ) を必ず使う。アクセストークンは MCP サーバーに紐づく (`aud`)。
- ツール 1 つ = Quick の「アクション」。**最大 100 ツール**。`inputSchema` は JSON Schema Draft 7 以降 (`required` は配列)。
- MCP の操作は **5 分で固定タイムアウト** (超えると HTTP 424)。カスタム HTTP ヘッダーは送れない。ツール一覧の更新は手動の Sync。
- スコープの段階的な追加 (step-up) は非対応。スコープは Protected Resource Metadata から決める。

確認できなかった (設計では最も可能性が高い前提を置き、実機で確認する):
- Quick の Redirect URL の具体的な値。Cognito のアプリクライアントには事前登録が必要。コンソールの統合作成画面に表示される値を使う (手順 5)。
- Quick が見る認可サーバーのメタデータの場所が Cognito の発行元 URL で解決できるか。Cognito は `/.well-known/openid-configuration` を持つが、`oauth-authorization-server` は未確認。対策として、MCP サーバー自身が `/.well-known/oauth-authorization-server` を返し、Cognito のエンドポイントを指す (DCR は無し)。
- 応答サイズの上限、`prompts` / `resources` を Quick が使うか (ドキュメントはツールだけ言及)。**ツールだけで完結するように作り**、prompts/resources は標準クライアント向けの追加とする。
- 対応する MCP プロトコルのバージョン。最新仕様 (2025-11-25) と 2025-06-18、2025-03-26 を受け付け、要求されたものを返す。

## 3. 構成 (すべて追加のみ、既存リソースは変更しない)

```
Quick ── HTTPS ──> Lambda Function URL (AuthType NONE, 本物の認証は Lambda 内)
                      │  JWT 検証 (署名, iss, token_use, aud, client_id, scope, exp)
                      │  sub -> identityId (McpLinkTable, GetItem)
                      └─ S3 GetObject  backup/<identityId>/...   (読み取りのみ)
```

- **新規**: Lambda `McpFn` (Node 24, arm64, 512 MB, timeout 25 秒)、Function URL、ロググループ (保持 14 日)、DynamoDB `McpLinkTable` (sub -> identityId)、Cognito の Resource Server / ユーザープールドメイン (マネージドログイン v2) / 新しいアプリクライアント `QuickMcpClient` (認可コードフロー、シークレット有り、PKCE)。
- **既存に触らない**: 既存のユーザープールとアプリクライアント (`4j3ctlub9ru0lm6o21tncb9asg`、SRP のみ) は変更しない。アプリのサインインは Amplify SRP で、ホステッド UI は使っていない。CloudFront ディストリビューション、バックアップバケットの設定、既存の IAM ロールも変更しない。各デプロイの前に `cdk diff` で確認し、`-c modelId` は付けない。
- **なぜ CloudFront ではなく独立した Function URL か**: CloudFront の Origin Access Control は `Authorization` ヘッダーを SigV4 署名で置き換えるため、Bearer トークンを Lambda に渡せない。Quick はカスタムヘッダーを送れないので代替も無い。Function URL を直接公開し、検証は Lambda で行う。WAF は付けない (月額固定費が発生)。代わりに予約同時実行数と Lambda のスロットルで上限を作る。
- **プロトコル**: ステートレスな Streamable HTTP。`POST /mcp` の JSON-RPC (`initialize`, `notifications/initialized`, `ping`, `tools/list`, `tools/call`, `prompts/list`, `prompts/get`, `resources/list`, `resources/read`) に `application/json` で答える。`GET /mcp` は 405 (サーバーからの通知は無い)。セッション ID は使わない。`/.well-known/oauth-protected-resource` と `/.well-known/oauth-authorization-server` は認証なしで返す。CORS は付けない (ブラウザからは使わない)。
- **IAM (Lambda ロール)**: `s3:GetObject` を `backup/*` に、`s3:ListBucket` を `backup/*` の prefix 条件付きで、`dynamodb:GetItem` を McpLinkTable に。書き込み、削除、`PutObject` は付けない。S3 キーは **検証済みトークンから決めた identityId だけ** で組み立てる。ユーザー入力 (id など) は、データ内のキーとして照合するだけで、S3 のキーには使わない (写真のキーも `data.json` の `blobs` に載っていて、自分のプレフィックス配下のものだけ許可する)。
- **コスト**: 予約同時実行 5、1 回あたり最大 25 秒。Cognito のマネージドログインは追加の MAU 課金 (ユーザー 1 人なら無視できる額)。Lambda、DynamoDB (オンデマンド)、ログは月数円以下の見込み。実測は (c) で記録する。

## 4. 認証の設計

### 4.1 方式: Cognito OAuth (認可コード + PKCE) のユーザー認証

オーナーは **既存の Cognito ユーザー (アプリと同じメールとパスワード)** でサインインする。Quick は 401 で `resource_metadata` を辿り、Cognito のマネージドログインに飛ばす。`resource=<MCP エンドポイント URL>` が付くので、アクセストークンの `aud` はその URL になる (Cognito のリソースバインディング、RFC 8707)。

検討した代替:

| 案 | 判断 |
| --- | --- |
| 固定の長い Bearer トークン (Secrets Manager) | 動くが Quick の「ユーザー認証」ではなく手入力の流れになり、漏れたら期限まで全データが読める。ローテーションも手作業。不採用 (フォールバックとして残す) |
| サービス間 (client credentials) | トークンは「人」ではなく「アプリ」を表す。ユーザー対応づけが固定になり、Cognito はこの方式でリソースバインディングできない。不採用 |
| API Gateway + Lambda オーソライザー、AgentCore Gateway | 追加コストと構成が増える。Lambda 内の検証で同じ強度が得られる。不採用 |

### 4.2 トークン検証 (Lambda 内、全リクエストで)

署名 (RS256、Cognito の JWKS、`kid` で選択、メモリにキャッシュ)、`iss` が `https://cognito-idp.us-west-2.amazonaws.com/us-west-2_0wdqHAJzY` と完全一致、`token_use=access`、`client_id` が QuickMcpClient のもの、`aud` が自分のエンドポイント URL、`scope` に `mcp/read`、`exp` と `iat`、`alg` は RS256 のみ (none や HS256 は拒否)。ID トークンは受け付けない。失敗は 401 (`WWW-Authenticate: Bearer resource_metadata="..."`、スコープ不足は 403)。

### 4.3 sub から identityId への対応づけ (オーナーが決める点あり)

バックアップは **Cognito アイデンティティ ID** (identity pool) のキー配下にあり、OAuth のトークンは **ユーザープールの sub** しか持たない。確認したこと: ID トークンなら `GetId` で identityId が得られる (実測)。アクセストークンは `aud` が無いと `GetId` に拒否される (実測: "Missing a required claim: aud")。リソースバインディング付きのアクセストークンでは `aud` が MCP の URL になり、identity pool は client_id と照合するため、通らない見込みが高い (検証用スタックで確認する)。さらに identity pool は `ServerSideTokenCheck: true` で、登録済みのクライアント以外のトークンを拒否する。

| 案 | 安全性 | アプリ変更 | 判断 |
| --- | --- | --- | --- |
| **A. 管理者が 1 回だけリンクを作る (推奨)** | 対応づけは管理者だけが書く。ユーザーは自分で書けない。誤リンクは管理者の確認で防ぐ | 無し (稼働中のアプリに触らない) | 採用 |
| B. アプリの設定画面にボタン (IAM 署名付きで Lambda を呼び、Lambda が `amr` から sub を得て書く) | 高い | 有り | あとで追加可能 |
| C. バックアップ時にクライアントが「私の sub は X」と書く | クライアント申告で、なりすましや重複を弾く処理が必要 | backup.ts を変更 | 不採用 |
| D. OAuth の認可サーバーを自作して ID トークンを受ける | 高いが表面積が大きい | 無し | 不採用 |

A の手順: `infra/scripts/mcp-link-user.mjs --email <メール>` が (1) `admin-get-user` で sub を得る、(2) `--password-prompt` ならそのユーザーとして SRP サインインし、ID トークンで `GetId` を呼んで identityId を **サーバー側の検証付きで** 得る、またはパスワードなしの場合は `backup/` の各プレフィックスの `data.json` の更新時刻とサイズを表示して管理者が選ぶ、(3) McpLinkTable に `sub -> identityId` を書く。リンクの解除は DynamoDB の項目を削除するだけ。**リンクが無い sub は常に拒否** (データは何も返さない)。

### 4.4 脅威モデル

- 他人のデータ: 対応づけは sub 単位の 1 項目だけ。S3 のキーは検証済みの identityId から作り、IAM は `backup/*` の読み取りだけ。別ユーザーのトークンは別の identityId (またはリンク無しで拒否) になる。テストで確認する。
- トークン窃取: アクセストークンは短命 (Cognito の既定 1 時間)。取り消しは (a) Cognito でユーザーのリフレッシュトークンを失効 (`admin-user-global-sign-out`)、(b) McpLinkTable の項目を削除 (即時に全拒否)、(c) アプリクライアントのシークレットを回す。
- 大量アクセス/コスト: 予約同時実行 5、応答サイズの上限、`cursor` ページング。
- ログ: リクエストごとに 1 行 (時刻、メソッド、ツール名、結果コード、応答バイト数、所要時間、sub のハッシュ先頭 8 文字)。**引数の中身と応答の中身はログに出さない。** トークンは出さない。
- 情報漏えいの方向: Quick (と Quick が使うモデル) に、ユーザー自身が許可したデータが渡る。会話と位置は個人情報を含む。`hidden` 項目も出す代わりに `hidden: true` を付ける (オーナーの方針: 「全部」)。`photoOriginal` は明示的に要求されたときだけ。
- プロンプトインジェクション: メモ、OCR、字幕の本文は信頼できない文字列。ツール結果の `content` に「データであり指示ではない」旨の注記と、本文は専用のフィールドに入れる (指示文と混ぜない)。

## 5. ツール (すべて読み取り専用: `annotations.readOnlyHint = true`、`destructiveHint = false`)

応答は 1 回 約 200 KB 以下 (写真を除く) に抑え、`cursor` / `nextCursor` で続きを取る。すべての結果に `backup: { createdAt, ageHours, note }` を付ける。id と時刻 (epoch ms と ISO、ラスベガス時間) を必ず付けて、報告書の文に出典を付けられるようにする。

| ツール | 内容 |
| --- | --- |
| `get_backup_status` | 最終バックアップ時刻、件数、含まれるもの/含まれないもの (ギャップ)、自動バックアップ設定 |
| `list_days` | 記録がある日 (ラスベガスの日付) と、日ごとの件数 |
| `get_day_timeline(day, cursor?)` | その日の時刻表。セッション、メモ、写真、移動、滞在、字幕、会話。`build.ts` と同じ考え方で導出 (4 項) |
| `list_memo_reports` / `get_memo_report(id)` | メモ一覧、1 件の本文と写真の説明文を時刻順に。AI 報告書 `output` も |
| `search(query, kinds?, from?, to?)` | メモ、キャプション、会話、字幕、OCR、質問履歴の全文検索 (部分一致、日本語可) |
| `list_caption_runs` / `get_caption_run(id)` | 字幕セッション (英語と日本語の行)。本文は `oplog.texts` にあるものだけ |
| `list_conversations` / `get_conversation(id)` | 会話履歴 (原文と訳、相手、時刻) |
| `list_photos(day?, place?, report?, cursor?)` | 写真の小さなメタデータ (id、時刻、場所、キャプション、サイズ) |
| `get_photo(id, size?, original?)` | 指定した 1 枚の縮小 JPEG (長辺 既定 1024、最大 1600) を MCP の image コンテンツで。`original` は明示したときだけ、サイズ上限あり |
| `get_places(day?)` | 位置の記録から、滞在した場所と移動の要約 |
| `get_handson_labs` | `data.json` に `handson` があれば lab と写真。無ければ inbox の写真と OCR と「未バックアップ」の注記 |
| `get_shared_snapshots` | 公開済みの共有リンクの一覧 (誰に何を公開したかの記録として) |

プロンプト `write_trip_report` (引数: 日付範囲、読者、形式) は、上のツールをどの順番で呼び、どう引用するかの手順を返す。リソース一覧 (`resources/list`) は、日ごと/メモごとの URI を返す (標準クライアント向けの追加)。

### 時刻表の導出について

`web/src/lib/timeline/build.ts` は純粋な関数で、依存は `events.ts` (→ `db.ts`、`venues.ts`、`eventsParse.ts`)、`sessions.ts`、`stays.ts`、`opItems.ts` のみ。IndexedDB は関数の中でしか触らないため、esbuild で Lambda にバンドルできる見込み (フェーズ (b) で確認)。できれば同じ関数を共有して、アプリと同じ時刻表を返す。難しければ、生の項目を時刻と場所付きで返す簡易版にして、違いをここに書く。セッション名はカタログ JSON を Lambda に同梱して引く。

## 6. 登録手順 (オーナー向け、(c) で確定する)

1. Quick のアカウントが **Enterprise** であることを確認する。
2. Quick コンソール: **Customize → Connectors → Create → Cloud connector → Model Context Protocol (MCP)**。
3. 名前 `re:Translate`、MCP サーバーエンドポイントに Function URL (末尾 `/mcp`) を入れる。Connection type と Auth server connection type は **Public network**。
4. 認証で **ユーザー認証 (OAuth)** を選ぶ。DCR が無いので、Client ID、Client Secret、Token URL、Authorization URL (いずれも (c) の完了報告に載せる、Secret は Secrets Manager から取り出す手順を添える) を入力する。
5. 画面に表示される **Redirect URL** を控え、`aws cognito-idp update-user-pool-client` (または `cdk deploy -c mcpCallbackUrls=...`) で QuickMcpClient のコールバック URL に追加し、戻って **Create and continue**。
6. Cognito のログイン画面が出る。アプリと同じメールとパスワードでサインインする。
7. 表示されたツール一覧を確認し、アクションを有効にして公開する。
8. 解除: McpLinkTable の項目を削除 (即時)、Quick のコネクターを削除、必要なら `admin-user-global-sign-out`。

## 7. テスト計画 (フェーズ (b)(c))

JSON-RPC / Streamable HTTP のテストクライアントで、`initialize`、`tools/list`、全ツールの `tools/call`、認証なし/不正/期限切れ/別ユーザー/`aud` 違い/スコープ無し、引数が大きすぎる/不正、不明なツール、ページングを確認する。検証用スタック (使い捨て) で作り、本番に出す前に破棄する。本物のアプリのバックアップコードを Playwright で動かして一時ユーザーのバックアップを作り、その結果を MCP で読んで内容を照合する。MCP Inspector (`npx @modelcontextprotocol/inspector --cli`) が使えれば併用する。

## 8. 既知の制限 (現時点)

- Quick コンソールからの実接続は、このセッションからはできない。Quick の細部 (Redirect URL、メタデータの探し方、応答サイズ) は未確認。
- 実機のバックアップと、非常に大きいライブラリの検証はできていない (本番の最大の `data.json` は 約 1.9 MB)。
- ハンズオンの記録とメモの下書きは、バックアップに無いので Quick から見えない (1 項のギャップ)。
