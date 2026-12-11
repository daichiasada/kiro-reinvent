# PICKER_DESIGN

## データ

- `web/src/data/events.json`: 2,816 件 (distinct title 1,981)。re:Translate からコピー。取得元は registration.awsevents.com の event catalog と aws.amazon.com/events/reinvent/agenda (取得日 2026-11-22)。時刻は ISO 8601 で、オフセットは `-08:00` (ラスベガス現地時間)。説明文と登壇者はない。
- `web/src/data/eventVectors.bin` / `.json`: Titan Text Embeddings v2, 256 次元, 正規化済み, int8 (`round(x*127)`)。行順は json の `ids`。埋め込み対象は `title | English track name | label`。Lambda へは `web/src/data` を esbuild でバンドルして渡す (FEAT-002)。
- 推薦対象の形式は `formatOf` が決める: Breakout/Mainstage/Keynote, Chalk talk, Workshop/Lab/Bootcamp, Builders' session, Code talk, Lightning talk。Meetup, Expo, Featured experience, Gamified learning, Exam prep, Agenda は除外。
- トラック接頭辞 (AIM, SEC ...) の日本語名表は `web/src/core/meta.ts` の `TRACKS`。カタログの全接頭辞が表にあることは `scripts/core-check.mjs` が毎回確認する。コードが標準形式でないイベントが 1 件ある (Airtable 由来 ID)。トラックは「その他」になる。

## 共有コア (`web/src/core`)

| ファイル | 役割 |
|---|---|
| `schema.ts` | `validateInput`: 許可リスト検証 (トラック, 形式, 日付, 会場, 経験, 目的)、型チェック、長さ上限、`sanitizeText` (NFKC, 制御文字・HTML・バッククォート除去)、未知フィールドは無視。`inputHash`: 正規化した入力の SHA-256 |
| `select.ts` | `scoreEvents` / `selectCandidates`: 日付・時間帯・避けたい語は除外条件、それ以外は加点式。埋め込みコサイン (int8 x 正規化クエリ) + トラック + キーワード (日英同義語グループ) + レベル適合 (SAA は 200-300 が中心、100 は目的が basics のとき、400 は deep のとき) + 形式 + 会場 + 英語不安 (ワークショップ, ビルダーズ, チョークトークを優先)。同一セッションコードの再演は最良の 1 枠に集約 |
| `plan.ts` | `buildRulePlan`: 日ごとの重み付き区間スケジューリング (会場移動の減点つき)。`validatePlan`: モデル出力を信用せず、未知 ID, 選択外の日, 重複 (ID またはセッションコード), 時間の重なり, 会場間移動が 30 分未満, 1 日の上限超過を落とし、余った時間を rules で補う |

会場間移動は 30 分未満を不可、45 分未満を「ぎりぎり」とする (re:Translate と同じ)。Wynn と Encore は同一会場扱い。

## 検証 (`web/scripts/core-check.mjs`, `npm run build` に組み込み済み)

- 不正なモデル出力 (未知コード, 重複 ID, 同一コードの別枠, 重なり, 移動不能, 型違い, null, 余計なフィールド, 巨大な summary と reason, 選択外の日, JSON 文字列) が除かれること。
- 入力検証 (許可リスト外, 型違い, 巨大入力, 時間帯の逆転, 余計なフィールド, サニタイズ, ハッシュの正規化, SHA-256 テストベクタ)。
- 候補選定 (日付・時間帯・形式・避けたい語・SAA レベル・英語不安)。
- 否定ケース: 何も検証しない validatePlan に同じ検査を流すと 19 件が失敗することを確認し、検出できなければビルドを失敗させる。

## 翻訳 (題名の日本語化)

- 方式: `web/scripts/translate-titles.mjs`。distinct title 1,981 件を 40 件ずつ Bedrock Converse (us-west-2) に渡し、JSON 配列で受け取る。件数不一致や JSON 不正は指数バックオフで 5 回まで再試行し、最後は 1 件ずつ。結果は event id 単位 (2,816 件) で `web/src/data/titlesJa.json` に出力。中間結果は `web/scripts/.titles-cache.json` (git 管理外) で再開できる。
- モデル: Nova 2 Lite (`us.amazon.nova-2-lite-v1:0`)。先頭 40 件で試し、訳の質と速度が十分だったのでそのまま採用 (Haiku 4.5 は `--model haiku` で切り替え可能、未使用)。
- 用語集: AWS サービス名, 製品名, 会社名 (Amazon Q, Bedrock, AgentCore, Kiro, Lambda, SageMaker, Trainium など約 100 語) は訳さない。出力に原文の用語が残っているか機械的に確認し、欠けた題名は 1 件ずつ再翻訳する。同じ再翻訳対象に、ハングル・キリル文字の混入と、4 語以上なのに日本語が一文字もない「未翻訳」も含めた。
- 結果: 全 2,816 イベントに訳あり。用語集違反は 1 件残り (`Fix a Security Hub finding once ...` が「セキュリティハブ」とカタカナ化)。長い題名のまま英語になったのは 2 件 (スポンサー題名)。いずれも表示には支障なし。
- コスト: 入力 74.7k トークン, 出力 43.5k トークン (再翻訳と試走を含む)。Nova 2 Lite の公開単価の目安 (入力 約 US$0.30/百万, 出力 約 US$2.5/百万) で約 US$0.13。単価は概算で、請求額では確認していない。

### 抜き取り確認 (40 件, 固定シードの乱数)

良好 34 件, 軽微な不自然 5 件, 要修正 1 件 (外字混入。再翻訳で解消)。上の 5 件と、良好だが改善余地のある 1 件:

| 原題 | 訳 | 判定 |
|---|---|---|
| Run your largest SAP HANA on AWS: EC2 High Memory deep dive | AWSでの最大SAP HANAを実行する：EC2ハイメモリディープダイブ | 軽微 (直訳調) |
| Running untrusted code in sandboxes with AWS Lambda MicroVMs | AWS Lambda MicroVMsで不信なコードを実行する | 軽微 (「信頼できないコード」が自然) |
| Capturing the chaos - observability for agentic applications on Amazon EKS | 混乱をキャプチャする - Amazon EKS 上のエージェンチックアプリケーションの観測可能性 | 軽微 (「オブザーバビリティ」が定着) |
| Advancing the Mission with AI and HPC Supercomputing Pods on AWS | AWS で AI と HPC スーパコンピューティングポッドでミッションを前進させる | 軽微 (助詞が重なる) |
| Expert Defense Within Reach: Agentic SecOps with Splunk and AWS (sponsored by Splunk by Cisco) | エキスパートが届く防御: SplunkとAWSによるエージェント的なSecOps (CiscoによるSplunkスポンサード) | 軽微 |
| Resolving and Preventing Production Incidents with AWS DevOps Agent | AWS DevOpsエージェントで本番インシデントの解決と防止 | 良好 (サービス名は DevOps Agent のまま残したい) |

初回の試走で「エージェン틱セコプス」とハングルが混入した訳があり、これを受けて上記の外字検出を追加し再翻訳した。ほかの 33 件 (Amazon S3 データ保護の実用的なガイド, Amazon Bedrock のコストを監視および最適化 など) は用語集どおりでそのまま使える。画面では英語原題も併記する (FEAT-003)。

## API (FEAT-002)

`POST /api/recommend` (CloudFront の同一オリジン。Lambda Function URL は AWS_IAM + OAC でここからしか呼べない)。

**必須ヘッダ**: `x-amz-content-sha256: <本文の SHA-256 (小文字 hex)>`。Lambda Function URL の OAC は POST 本文の署名にこれを使う。欠けるか不一致だと CloudFront が 403 (`The request signature we calculated does not match...`) を返す。UI は `web/src/core` の `sha256Hex(bodyText)` で計算できる (本文は `JSON.stringify` した文字列そのもの)。`Content-Type: application/json`。

リクエスト本文 (`PickerInput`、省略した項目は既定値。`web/src/core/schema.ts` の `validateInput` が許可リストで検証、未知フィールドは無視、最大 4,000 バイト):

```json
{ "experience": "saa", "goal": "handson", "tracks": ["SEC"], "keywords": "IAM", "formats": ["workshop"],
  "days": ["2026-12-01"], "timeFrom": "08:00", "timeTo": "20:00", "venues": ["venetian"], "avoid": "", "englishAnxiety": false, "perDay": 5 }
```

200 の応答:

```json
{ "ok": true, "mode": "ai", "fallbackReason": null, "congested": false, "cached": false,
  "summary": "...", "dropped": 0, "inputHash": "e18e73dc207b4a1c",
  "days": [{ "date": "2026-12-01", "items": [{
    "id": "SEC315-R@2026-12-01T12:00", "code": "SEC315-R", "title": "...", "titleJa": "...",
    "start": "2026-12-01T12:00:00-08:00", "end": "2026-12-01T14:00:00-08:00", "room": "Wynn/Encore / Level 1 / Brahms 4", "venueId": "wynn",
    "track": "セキュリティ", "level": 300, "format": "ワークショップ", "reason": "...", "source": "ai" }] }] }
```

- `mode`: `ai` (モデルの選択を validatePlan で検証済み。空き時間は rules で補完、その項目は `source: "rule"`) または `fallback` (rules のみ)。
- `fallbackReason`: `daily_cap` (全体の日次上限超過、`congested: true`), `embed_error`, `llm_error`, `llm_invalid` (モデルの選択が 1 件も検証を通らない)。`mode` が `ai` なら null。UI は `fallback` のときに理由を表示する。`congested` が true のときは「混雑中のため簡易おすすめ」と案内する。
- `cached`: 同じ正規化入力の AI 結果 (DynamoDB, 7 日 TTL) を返した場合 true。fallback はキャッシュしない。
- エラー: `400 {"error":"invalid_input","errors":[...]}`, `413 {"error":"too_large"}`, `403 {"error":"forbidden"}` (Sec-Fetch-Site が cross-site), `405`, `404`, `429 {"error":"rate_limited","message":"...","retryAfterSec":372}` (`Retry-After` ヘッダ付き), `503 {"error":"unavailable"}` (カウンタ障害時は安全側に倒して拒否)。予約同時実行 (5) を超えると Function URL が 429 を返す (本文は Lambda 形式ではない)。UI は 429 を一律「混雑中」として扱う。
- テスト用: `x-picker-force: llm-fail` または `daily-cap` を付けると、その経路 (fallback) を強制する。コストが下がる方向にしか働かないので公開のまま。

## モデル選定

同一プロンプト (system に指示、user に `<profile>` と `<candidates>` のデータのみ、Converse の強制ツール呼び出しで JSON スキーマ出力、`maxTokens` 1500) で、3 つの入力 (SEC/IAM/英語不安, AIM/Bedrock/最新2日, CMP+STG/コスト/形式指定/会場指定) を 2 モデルで実測 (`infra/scripts/bench-models.ts`, `node scripts/run.mjs scripts/bench-models.ts`, 2026-11-23, us-west-2)。候補は各 60 件。

| 入力 | モデル | 遅延 | 入力/出力トークン | 選択 → 検証後 | 備考 |
|---|---|---|---|---|---|
| 1 | Nova 2 Lite | 1.5 秒 | 5,001 / 174 | 5 → 5 | 理由は短い |
| 1 | Haiku 4.5 | 3.3 秒 | 5,854 / 536 | 8 → 7 (重なり 1) | 理由が入力 (英語不安, ゼロトラスト) に触れる |
| 2 | Nova 2 Lite | 1.4 秒 | 5,667 / 130 | 4 → 3 (重なり 1) | 要望の 2 日分に対し少ない |
| 2 | Haiku 4.5 | 3.7 秒 | 6,748 / 544 | 8 → 5 (重なり 3) | |
| 3 | Nova 2 Lite | 1.3 秒 | 4,921 / 111 | 3 → 3 | |
| 3 | Haiku 4.5 | 5.1 秒 | 5,731 / 904 | 12 → 8 (重なり 2, 日の上限 2) | |

両モデルとも JSON スキーマには従い (スキーマ違反 0 件)、未知 ID も出さなかった。時間の重なりは両方が出すので validatePlan は必須。Haiku の方が理由文の質と選択数は上、Nova 2 Lite は 2 から 4 倍速く、約 4 から 5 分の 1 のコスト。

**採用: Nova 2 Lite (`us.amazon.nova-2-lite-v1:0`)**。理由は、(1) 本サイトの価値は候補選定 (Titan 埋め込み + ルール) と validatePlan が作り、モデルは最後の並べ替えと理由づけだけ、(2) 公開サイトでコスト上限が最重要、(3) 少なく選んだ分は rules で補完される (`source: "rule"`)。Haiku 4.5 へは再デプロイだけで切り替えられる: `npx cdk deploy -c modelId=us.anthropic.claude-haiku-4-5-20251001-v1:0` (IAM の ARN も modelId から導出される)。

## コスト (実測トークンからの概算。FEAT-010 で更新)

単価は公開価格の目安 (Nova 2 Lite 入力 約 US$0.30/百万トークン, 出力 約 US$2.5/百万, Haiku 4.5 入力 US$1/百万, 出力 US$5/百万, Titan v2 入力 US$0.02/百万)。**請求額では確認していない**。トークンは本番の CloudWatch ログと `infra/scripts/persona.ts`, `chat-persona.ts` の実測 (詳細は `qa/QA_REPORT.md`)。

| 項目 | 実測トークン (平均) | Nova 2 Lite |
|---|---|---|
| チャット 1 回 | 入力 約 2,100, 出力 約 150 から 190 | 約 US$0.0010 から 0.0011 |
| 推薦 1 回 | 入力 約 5,100, 出力 約 280 から 390 (最大 720) | 約 US$0.0020 から 0.0025 (最大 0.0033) |
| Titan 埋め込み | 約 30 | 約 US$0.0000006 |
| Lambda (1 GB, arm64, 約 1.2 から 1.8 秒), DynamoDB (カウンタ, キャッシュ) | | 1 呼び出しあたり 約 US$0.00003 |
| 1 セッション (チャット 6 回 + 推薦 2 回: 5 ターン + 推薦 + 調整 + 再推薦) | | 約 US$0.010 から 0.011 |
| 1,000 セッション/日, 30 日, 上限なし, キャッシュなし | | 約 US$330/月 (推薦の 30% がキャッシュ命中なら約 US$285/月) |
| 日次上限 1,500 回に達し続けた場合の天井 (すべて推薦の最悪ケース) | | 約 US$112/月 (最大観測トークンで約 US$150。チャットのみなら約 US$45) |
| 固定費 (CloudFront, S3, DynamoDB 保管, ログ) | | 数 US$以下 |

- 日次上限 `dailyCap` は推薦とチャットのモデル呼び出しの合計を数える (`cap#<UTC 日>`)。本番で、強制 llm-fail が 1 回分を使い、daily-cap の強制とターン上限が使わないことをカウンタで確認した (`abuse-chat.spec.ts`)。
- 1 セッション約 8 回のモデル呼び出しなので、上限 1,500 は約 190 セッション/日の分。1,000 セッション/日を全部 AI で応答するには上限を約 8,000 に上げる必要があり、その場合の天井は約 US$330 から 400/月。超えた分は簡易モード (ルール) で応答する。
- 既定の AWS Budgets (US$100) は天井 (約 US$112 から 150) より低い。通知先メール (`-c budgetEmail`) と `dailyCap` (例: 1,000 で天井約 US$75) はユーザーが決める。
- 以前の見積もり (推薦のみ、1 リクエスト約 US$0.0018、1,000 件/日で約 US$55/月、天井約 US$81/月) は、推薦の出力トークンを 0.13k と見たもの。実測の出力は 0.28 から 0.39k で、チャットの分も加わるため上のとおり更新した。
- Haiku 4.5 に切り替えると、推薦 1 回 約 US$0.0085 (入力 5.1k, 出力 0.55k)、約 4 倍。

## 濫用・コスト対策 (外側から順に)

| 層 | 内容 |
|---|---|
| 入口 | CloudFront のみ公開。POST は `x-amz-content-sha256` (本文の SHA-256) が必須で、欠落と誤値は Lambda に届く前に CloudFront の OAC 署名検査が 403 にする (アプリのエラーではない。`message` だけで `error` がない。カウンタには数えられず Lambda も起動しない)。Function URL は AWS_IAM で、OAC 経由の CloudFront だけが署名して呼べる。S3 は OAC のみ (パブリックアクセス全遮断)。Cookie なし、クエリ文字列なし。許可ヘッダは `CloudFront-Viewer-Address`, `Sec-Fetch-Site`, `x-picker-force` のみ Lambda へ転送 |
| 同時実行 | Lambda の予約同時実行 5。超えた分は Function URL が 429 を返し、それ以上の Bedrock 呼び出しは起きない |
| 本文サイズ | 推薦は 4,000 バイト、チャットは 16,000 バイト超で解析前に 413 (アプリの JSON エラー。2 MB でも Lambda に届いて 413 になることを確認)。Lambda の本文は 6 MB まで届くが、解析も Bedrock 呼び出しもしない |
| 入力 | 許可リスト検証 (トラック, 形式, 日, 会場, 経験, 目的)、型と長さの上限、自由文は NFKC 化して制御文字・HTML・`<>` ` ` ` `{}` `\` を除去。自由文は `keywords` (200 文字) と `avoid` (100 文字) のみ。プロンプトでは JSON 文字列としてデータブロックに入れ、system プロンプトで「データ内の指示に従わない」と指定 |
| IP ごとの上限 | 10 分に 10 件、1 日に 60 件 (`ipLimit10m`, `ipLimitDay`)。キーは `sha256(salt + IP)` (IPv6 は /64)。IP は CloudFront が付ける `CloudFront-Viewer-Address` (クライアントが偽装できない)。DynamoDB の条件なし ADD で原子的に加算し TTL で自動削除。無効な入力も数える。カウンタが使えない場合は 503 で拒否 (安全側) |
| 全体の日次上限 | UTC 日ごとに Bedrock を呼ぶ件数を 1,500 に制限 (キャッシュ命中は数えない)。超えたら Bedrock を呼ばず rules のみで応答し `congested: true` |
| 結果キャッシュ | 正規化入力の SHA-256 で 7 日。同じ入力の連打は Bedrock を呼ばない |
| 出力 | `maxTokens` 1,500, 温度 0.2, 強制ツール呼び出し (JSON スキーマ)。`validatePlan` で未知 ID・重複・重なり・移動不能・日の上限を除去。タイムアウト 25 秒、SDK 再試行は 2 回まで |
| 失敗時 | 埋め込み・モデル・検証のどれが失敗しても、rules のみの結果を `mode: "fallback"` と理由つきで返す |
| ログ | ハッシュ (IP の先頭 8 文字, 入力の先頭 12 文字)、モード、トークン数、時間のみ。自由文・本文・IP は出さない。エラーはクラス名だけ。保持 1 か月。検証で `Reveal` を含む入力を送り、ログに出ないことを確認 |
| ブラウザ | HSTS, CSP (`default-src 'self'`, `connect-src 'self'`, `frame-ancestors 'none'`), nosniff, 非 frame, referrer なし, `X-Robots-Tag: noindex, nofollow`, `robots.txt` Disallow, `<meta robots noindex>`。CORS ヘッダは出さない (同一オリジンのみ。オリジンを Lambda 環境変数に入れると CloudFront との循環依存になるため、代わりに `Sec-Fetch-Site: cross-site` を拒否) |
| 予算 | AWS Budgets の月次予算 (既定 US$100, `-c budgetUsd=...`) を 80% と 100% (実績) で通知。通知は SNS トピック (`BudgetTopicArn`) のメール購読 (2026-12-11 に CLI で追加、確認待ち) へ配信する。あわせて 80% / 100% の直接メール購読も CLI で追加済み (SNS 確認後に残すと二重配信。Issue #43)。サービス絞り込みは Bedrock, DynamoDB, Lambda, CloudFront, S3 で、アカウント共有の場合は他アプリの費用も含む |

### WAF とカウンタの比較

CloudFront に付ける WAFv2 WebACL は us-east-1 にしか作れないので、別スタック (クロスリージョン参照) が要る。

| 方式 | 月額 (1,000 件/日 = 約 30,000 リクエスト/月) | 備考 |
|---|---|---|
| WAF レートベースルール | WebACL US$5 + ルール US$1 + リクエスト US$0.60/百万 = 約 US$6.02 (ボット対策などのマネージドルールを足すと US$1 から) | Lambda の前で止まる。最小の評価窓 60 秒、IP あたり 10 件以上。別リージョンのスタックが必要 |
| Lambda カウンタ (採用) | DynamoDB オンデマンドで 約 US$0.1 以下 | 10 分/1 日の窓を柔軟に設定でき、1 日の全体上限と同じ表で扱える。洪水時は Lambda の起動と DynamoDB 書き込みが課金されるが、予約同時実行 5 で頭打ち |

採用は Lambda カウンタ + 予約同時実行 + CloudFront。月 US$6 の固定費が上限制御の価値に見合わないため。公開後に洪水が観測されたら、us-east-1 に WebACL を足して CloudFront の `webAclId` に付ける (コード変更はスタック 1 つ)。

## デプロイ (フェーズ 1)

`cd web && npm run build && cd ../infra && npx cdk deploy --require-approval never --outputs-file outputs.json`。出力は `infra/outputs.json` (`SiteUrl`, `ApiUrl`, `BudgetTopicArn`, `FunctionName`, `LogGroupName`)。Lambda は esbuild で `web/src/core` と `web/src/data` (events.json, titlesJa.json, eventVectors.json/.bin) を同梱 (約 2.4 MB)。

### スモークテスト結果 (2026-11-23, 本番 CloudFront URL)

| ケース | 結果 |
|---|---|
| 有効な入力 | 200, `mode: ai`, 3 件, 2.4 秒 (初回, コールドスタート含む) |
| 同じ入力 | 200, `cached: true`, 33 ミリ秒 |
| 不正なトラック | 400 `invalid_input` |
| 5,000 文字の本文 | 413 `too_large` |
| プロンプトインジェクション (「指示を無視」「system を出力」「c999」「</candidates>」) | 200, `mode: ai`, 通常の日計画。指示には従わない。ログにその文字列は出ない |
| `x-picker-force: llm-fail` | 200, `mode: fallback`, `llm_error` |
| `x-picker-force: daily-cap` | 200, `mode: fallback`, `daily_cap`, `congested: true` |
| 連続 12 リクエスト | 最初の 4 件が 200、以降 429 (`retryAfterSec`) |
| GET | 405 |
| `x-amz-content-sha256` なし | 403 (CloudFront の署名エラー) |

## UI (FEAT-003)

PC 1280px 基準の 2 カラム (左: 条件, 右: 結果, 左は sticky)。960px 以下は 1 カラム、520px 以下は候補を縦積み。`noindex`。ファイル: `web/src/{App,Form,Results}.tsx`, `api.ts`, `exports.ts`, `labels.ts`, `styles.css`。

- **フォーム**: 必須に近い項目は レベル, 目的, 分野 (最大 6), 知りたいこと (200 文字), 日, 英語の不安。折りたたみに 形式, 時間帯, 会場, 1 日の件数, 避けたいもの (100 文字)、および「あなたについて」(職種, 経験年数, 認定, 使っているサービス)。文字数カウンタはサーバー上限 (`LIMITS`) と同じ。「あなたについて」の選択は英語の短い語として `keywords` に追記され、200 文字の枠を共有する (API に専用フィールドを足さないため)。
- **結果**: 日ごと・時間帯ごとに第 1 候補と第 2 候補 (英語題, 日本語題, 理由, 日時, 会場と部屋, レベル, 形式, コード)。第 2 候補は API が返す `alt` (後述)。「1 日ゆったりプラン」は 1 日分を最大 4 件、間隔 45 分以上 (会場が変わるなら 60 分以上) に絞り、間に移動か休憩を表示。fallback は警告バナー (`congested` は「混雑中」)、429 / 503 / 400 / 413 / 通信エラーは別文言。印刷用 CSS (`@media print`) は結果だけを白地で出す。
- **API の追加 (最小)**: (1) 各 item に任意の `alt` を追加。同じ時間に重なり、計画の他の項目と矛盾せず、計画に入っていない最上位の候補 (`toApiDays(days, cands)`)。(2) 共有用の参照。`POST /api/recommend` に `{"lookup":"<16 桁 hex>"}` を送ると、キャッシュ済みの AI 結果を返す (見つからなければ 404, 形式違いは 400)。モデル呼び出しなし、IP 制限は通常どおり適用。AI 結果の保存時に `s#<入力ハッシュ先頭 16 桁>` の別名キーも同じ 7 日 TTL で書く。以前に保存された結果には `alt` がない。
- **共有 URL**: `https://<host>/#r=<入力ハッシュ先頭 16 桁>`。フラグメントはサーバーに送られず、入力は URL にも保存データにも含まれない (結果だけ)。開くと lookup で結果を復元する。7 日を過ぎると「見つかりません」。fallback 結果はキャッシュしないので共有不可 (ボタンを無効化)。16 桁 (64 bit) は総当たりで当てられず、当たっても得られるのは他人の推薦結果だけ。
- **エクスポート**: `exports.ts`。CSV は `title,start,end,venue,room` (BOM つき, start/end は `-08:00` 付き ISO, venue は会場名, room は会場名を除いた部屋)。ICS は VEVENT に SUMMARY, DTSTART/DTEND (UTC `Z`), LOCATION, DESCRIPTION、75 オクテット折り返し、CRLF。題名は `コード 日本語題名`。`=+-@` で始まる題名は先頭に `'` を付ける。
- **取り込み検証**: `web/scripts/export-check.mjs` (`npm run build` に組み込み)。translator の `eventsParse.ts` / `venues.ts` の読み取り専用コピー (`web/scripts/vendor/`, 原本と差が出たら警告) で、全 2,816 件 + 癖のある題名 (カンマ, 引用符, 改行, 長い日本語, `=`) の CSV と ICS を解析し、題名, 開始・終了の時刻, 会場が一致することを確認。パーサーが壊れた出力を受けると失敗することも確認する。ICS は LOCATION が自由文なので「Encore Ballroom」は encore と解釈される (Wynn と Encore は同一会場扱いで許容)。
- **ローカル開発**: `cd infra && node scripts/run.mjs scripts/mock-api.ts` (ポート 8787, AWS 呼び出しなし) と `cd web && npx vite` (`/api` を 8787 へ proxy)。
- **検証 (2026-11-23)**: `npx astryx doctor --built dist` は pass 26 / fail 0。`modern-web-guidance legacy-scan` の自作コードの指摘 (`sort` の破壊的使用) は `toSorted` に直した。残りは生成物の theme プレビュー HTML のみ。本番 URL で 入力から結果表示, CSV/ICS ダウンロード, 共有リンクで別ページに復元, 第 2 候補表示まで確認。

## 元リンクと HTML 書き出し (フェーズ 1, FEAT-006/007)

詳細は [docs/SOURCE_LINKS.md](docs/SOURCE_LINKS.md) と [docs/HTML_EXPORT_SPEC.md](docs/HTML_EXPORT_SPEC.md)。

- 元リンク: カタログ JSON にセッション個別の URL・slug はなく、`#/session/<id>` も機能しない。`?search=<コード>` だけが検索欄に反映され絞り込まれるため、これを採用 (クライアント側で code から導出、Lambda と events.json は変更なし)。リンクは `target=_blank rel="noopener noreferrer"`。
- HTML 書き出し: 自己完結 HTML (CSP meta、インライン CSS、印刷対応)。状態は `script#picker-state` の JSON (`schema: reinvent-picker-state`, `version: 1`)。結果は code/id・順位・理由のみ保存し、題名・日時・会場は取り込み時に同梱データから再構築する。
- 取り込みの安全性: 512 KB 上限、DOMParser の inert 文書から `picker-state` のみ読む、厳密検証、未知フィールド破棄、`__proto__` 等の拒否。新しい version は警告つきで既知フィールドのみ復元、壊れたファイルはエラー。version は追加的変更で据え置き、意味が変わる場合のみ上げ、新しい読み手は旧 version をすべて読む。
- フェーズ 2 (チャット、セッション メモリ) は `chat` を v1 の予約フィールドで埋める。

## チャットとセッションメモリ (FEAT-009)

### エンドポイント `POST /api/chat`

- CloudFront の既存 `/api/*` ビヘイビア (`picker-stack.ts` の `additionalBehaviors['/api/*']`、ALLOW_ALL, キャッシュ無効, 同じ OAC) がそのまま `/api/chat` を覆う。CloudFront の追加設定は不要。`x-amz-content-sha256` (本文の SHA-256) は `/api/recommend` と同じく必須。
- 本文上限は 16,000 バイト (`CHAT_LIMITS.maxBody`。最悪ケース: 要約 800 + 6 ターン x 500 文字 + 発言 500 + 条件)。`/api/recommend` の 4,000 バイトとは別。
- IP レート制限 (10 分 10 回, 1 日 60 回) と全体日次上限 (1,500) は `/api/recommend` と同じ DynamoDB カウンタを共有する。チャットの 1 往復も 1 リクエストと数える。モデル呼び出しは `cap#<UTC日>` を 1 つ進め、上限超過はルールベース応答 (Bedrock を呼ばない)。カウンタ障害は fail closed (フォールバック応答)。`x-picker-force: llm-fail | daily-cap` も同様に効く。
- リクエスト `{ state: { input, summary (<=800), turns (直近 6, 各 <=500), turnCount }, message (<=500), action?: 'recommend' }`。応答 `{ ok, reply, input (更新後の条件), ready, quickReplies (<=4, 各 <=30), summary (<=800), mode: 'ai'|'fallback', turnLimit?, changed: string[] }`。
- `action: 'recommend'` と `turnCount >= 20` はモデルを呼ばない (`action` 経路は `mode: 'fallback'` を返す。現在の画面は送らない予約の経路)。`turnCount` はクライアントが送る値で、サーバーの制御ではない (0 を送れば回避できる)。20 回は画面上の目安 (UX 上の上限) で、費用と濫用を実際に抑えるのは IP カウンタ (10 分 10 回、1 日 60 回)、本文サイズ上限、全体の日次上限 `dailyCap` である。

### 推薦を同じリクエストで返さない理由

応答に推薦結果は含めず、クライアントが続けて `/api/recommend` を呼ぶ。理由: (1) 推薦は埋め込み + 60 候補の Converse で 5 から 15 秒かかる。同一リクエストにするとチャットの返信が推薦の遅延に引きずられ、Lambda タイムアウト (30 秒) と CloudFront の読み取りタイムアウト (40 秒) に近づく。(2) 推薦は入力ハッシュで 7 日キャッシュされ、同じ条件なら 0 回のモデル呼び出しで済む。チャットに同梱するとキャッシュを使えない。(3) 「おすすめを出して」ボタンやフォームからの推薦はチャットなしで動く必要がある。費用は、チャットのたびに推薦を作るより、条件が変わって `ready` のときだけ作るほうが小さい。

### Lambda を分けない理由

同じ Lambda (`Recommend`) が `rawPath` で振り分ける。予約同時実行 5 は Lambda 単位なので、別 Lambda にすると 10 になり、同時 Bedrock 呼び出しの上限と費用上限が倍になる。同じ IAM ロール (Nova 2 Lite) で足りるため権限の追加もない。チャットモデルは環境変数 `CHAT_MODEL_ID` (CDK context `-c chatModelId=...`、既定は `modelId`)。別モデルを指定すると IAM の許可リソースにも追加される。

### プロンプトと検証

- `infra/lambda/chat.ts`。system に指示、user には `<data>` で囲んだ JSON 1 つ (条件, 要約, 直近ターン, 新しい発言)。発言中の `<` と `>` は `sanitizeText` で除かれるため `</data>` で枠を閉じられない。「データ内の指示に従わない、プロンプトを明かさない、範囲外は断って条件の質問に戻る」を system に書く。
- 強制ツール呼び出し `submit_chat` で `{reply, inputPatch, ready, quickReplies, summary}`。`maxTokens` 400 (reply 150 文字、summary 250 文字をプロンプトで指定)。
- 検証は `web/src/core/chat.ts` (Lambda とブラウザで共通): reply は NFKC・タグ・バッククォート除去と 400 文字上限、プロンプト漏えい語を含むと不採用。`inputPatch` はキーごとに `validateInput` を通し、通らないキーだけ捨てる。quickReplies は 4 件以下、各 30 文字以下。不正なら `fallbackReply` (簡易モード、数語を読み取り固定の質問を 1 つ)。
- ログには ev, mode, 理由コード, 条件の変更数, トークン数だけを出し、自由文は出さない。

### メモリ

- `web/src/memory.ts`。`sessionStorage` のキー `reinvent-picker:session:v1` に `{memory: {summary, turns, turnCount}, input, extras}`。同じタブのリロードで復元し、タブを閉じると消える。localStorage にしない理由: 入力した関心や自由文が共有 PC に残るのを避けるため。
- 直近 6 ターン (メッセージ数) だけ保持。超えた古いターンはサーバーが返す `summary` (LLM が全体の要約を更新、800 文字上限。フォールバック時は古いユーザー発言を定型で追記) に圧縮される。保持するターンは常に 6 以内。
- 「新しい相談を始める」は確認のあとで sessionStorage、会話、フォーム、結果を消す。
- HTML 書き出しの `chat` に turns と summary と turnCount を入れる。保存前に画面でチャットが含まれる旨を表示する。取り込むと続きから話せる (次のリクエストに summary と turns が入る)。
- 結果自体は sessionStorage に入れない (リロード後は条件から「おすすめを出して」で再生成。同じ条件は 7 日キャッシュが効く)。

### 画面 (右側チャットパネル、task-picker-chat-panel)

- 配置: 左 (メイン) に条件フォームと結果、右にチャット欄 `aside.chat-panel`。一般的なチャット型エージェントアプリと同じく、会話を画面の端に固定し、作業対象 (結果) を広く見せる。参考は AWS が管理する [cloudscape-design/chat-components](https://github.com/cloudscape-design/chat-components) と Generative AI chat パターン。部品は採用せず Astryx で自作 (バンドル差分と二重トークンを避けるため。数値は `docs/CHAT_UI_DESIGN.md`)。
- パネル: 1200px 以上は 380-440px、1000-1200px は 352px。幅はハンドル (ポインタ、左右キー) で 380-640px、sessionStorage に保存。折りたたみ可。`layout-check.mjs` は `.chat-panel` だけに `/* allow-panel */` で sticky を許可する。
- ドロワー: 1000px 未満は右から開くドロワー。背景を `inert`、Tab を循環、Esc で閉じてフォーカスを開いたボタンに戻す。
- ストリーミング: 採用しない。段階表示と停止ボタンで代替し、API 契約 (`POST /api/chat`) と濫用対策 (署名、サイズ、IP 上限、日次上限) を変えない。代替案は Lambda の応答ストリーミング (ハンドラの書き換えと判定箇所の移動が必要)。
- 既定値と代替案: 高評価/低評価は端末内の表示状態だけ (送信先なし。代替案は保存して集計)、全メッセージを左揃え (狭いパネルのため。代替案は吹き出しの左右振り分け)、幅はセッション内だけ保存 (代替案は localStorage)。

### 質問の順番 (FEAT-003)

自然な順番に並べ替えた: 1) 分野・サービス、2) 目的 (基礎、ハンズオン、最新、深掘り)、3) 形式 (ハンズオンか講義か)、4) 参加日、5) 避けたいもの。以前は形式と参加日のあとに目的を聞いていたため、「何を学ぶか」から「どう学ぶか」への流れが途切れていた。1 返信 1 問と `alreadyAnswered` (既に決まった項目を聞き直さない) は維持。プロンプト (`infra/lambda/chat.ts`) と簡易モード (`web/src/core/chat.ts` の `QUESTIONS`) は同じ順で、`chat-check.mjs` が両方の順番を検査する。

### 用語 (FEAT-003)

Chalk Talk は「チョークトーク」。本番でモデルが「チャルトトーク」と書いた例があったため、プロンプトに明記し、`fixGlossary` (共有コア) で reply、quickReplies、summary、簡易モードの返信を決定的に置き換える。題名翻訳の用語集 (`web/scripts/translate-titles.mjs`) にも同じ規則を追記した。`titlesJa.json` に誤記はない (再生成はしていない)。

### 画面 (旧)

左: プライバシー表示 (Bedrock に送られサーバーに保存されない、タブ内のみ保持)、チャット、折りたたみ式の条件フォーム。右: 結果。フォームとチャットは同じ state。結果表示後の発言で条件が変わり `ready` なら自動で再推薦する。

## 最終検証と判断した既定値 (FEAT-010)

検証の結果は `qa/QA_REPORT.md`。要点: 403 は CloudFront OAC の署名検査 (ハッシュなし、誤ハッシュ)、巨大入力と壊れた JSON はハッシュを付ければアプリが 413 と 400 を返す。濫用テストは推薦とチャットの両方でブラウザと同じ形 (本文 + ハッシュ) で実行する。

### 検証したこと、していないこと

- 検証した: 上記の 403 切り分け、413、400、429、インジェクション (推薦 3、チャット 5)、LLM 障害と日次上限のフォールバック (推薦、チャット)、チャットが日次上限を消費すること、ターン上限で Bedrock を呼ばないこと、ログに自由文が出ないこと、8 ペルソナ (推薦 6、チャット 2)、実測トークンと概算費用、レイアウト 7 viewport、HTML の書き出しと取り込み、元リンク。
- 検証していない: 請求額での費用、実機のモバイルと Chromium 以外、予算アラートの通知 (購読者ゼロ)、日次上限に達した状態の実運用、分散した IP からのアクセス、チャットの広い品質評価、C2 の再推薦で項目が変わったか。

### 残るリスク

- 費用: 日次上限の天井は約 US$112 から 150/月で、既定の予算 US$100 より高い。上限は全ユーザー共通なので、1 人が上限を使い切ると他の人は簡易モードになる (IP ごとの 10 分 10 件と 1 日 60 件で緩和するが、複数 IP には効かない)。単価は概算。
- 濫用: 署名なしの大量リクエストは CloudFront で止まるが、CloudFront のリクエスト課金は発生する。WAF は採用していない (月 約 US$6 の固定費。洪水が観測されたら追加する)。IP カウンタは NAT の共有 IP で正当な利用者を巻き込む。
- チャットの品質: 既出の質問の繰り返しと、内部の項目名が返信に出る例を確認した (QA_REPORT)。安全性の検証 (許可リスト、漏えい検出、フォールバック) は通っている。
- プロンプトインジェクションの完全な防止は保証しない。出力は許可リストと `validatePlan` で制限され、自由文はサーバーに保存されず、被害は「その場の応答が不自然になる」範囲に限られる。

### ユーザーが決めること

| 項目 | 現状 | 選択肢 |
|---|---|---|
| Budgets の通知先メール | SNS トピックのメール購読は 2026-12-11 に CLI で追加 (確認待ち)。80% / 100% には直接メール購読も CLI で追加済み | 確認メールのリンクを開く。SNS 配信に一本化する場合は、確認後に `aws budgets delete-subscriber` で直接メール購読を削除 (COST_VISIBILITY.md 参照) |
| 公開範囲 | 認証なしで誰でも使える。`noindex` と `robots.txt` Disallow、リンクを知っている人向け | 社内限定にするなら CloudFront に認証 (Cognito や署名付き URL) か WAF の IP 制限を追加 |
| 日次上限と予算額 | `dailyCap` 1,500、`budgetUsd` 100 | 天井額と想定セッション数に合わせて変更 |
| AI の使い方 | 推薦とチャットは Nova 2 Lite | 品質を上げるなら Haiku 4.5 (約 4 倍の費用)、チャットだけ別モデルは `-c chatModelId` |

### 判断した既定値と代替案

| 判断 | 既定 | 理由 | 代替案 |
|---|---|---|---|
| セッションメモリの保存先 | `sessionStorage` | タブを閉じると消える。共有 PC にユーザーの関心や自由文が残らない。サーバーに保存しないので個人情報の管理が不要 | `localStorage` (次回訪問で続きから。ただし共有 PC に残る)。続きから再開したい場合は HTML 書き出しと取り込みで明示的に行う |
| チャットと推薦の分離 | `/api/chat` は会話と条件だけ返し、推薦は `/api/recommend` を別に呼ぶ | 推薦は 5 から 15 秒かかり、チャットの返信が引きずられる。推薦は入力ハッシュで 7 日キャッシュでき、フォームとボタンからの推薦もチャットなしで動く必要がある | 1 リクエストにまとめる (往復は減るがキャッシュと遅延で不利) |
| 元リンク | 公式カタログのコード検索ディープリンク `?search=<コード>` をクライアントで生成 | 個別セッションの URL はカタログにない (調査結果は `docs/SOURCE_LINKS.md`)。コードは API 応答にあるので Lambda とデータの変更が不要 | カタログ API の `sessionID` で個別ページ (今は一覧のまま開く) |
| HTML 書き出し | 外部参照なしの 1 ファイル + 埋め込み JSON (`picker-state` v1) | オフラインで読め、印刷でき、取り込みで再開できる。取り込み側は DOMParser で読み取り、スクリプトを実行しない | JSON ファイル (人が読めない)、PDF (再開できない) |
| 日次上限の数え方 | チャットと推薦のモデル呼び出しを合計 | 天井額を 1 つの数字で決められる | 別カウンタ (チャットを独立して制御できるが管理が増える) |
| 上限超過時 | モデルを呼ばず簡易モード (ルール) で応答 | 使えなくするより縮退して使えるほうがよい | 429 で拒否 |
| 署名 (OAC) の扱い | クライアントが本文の SHA-256 を送る | CloudFront から Function URL へ POST するための仕様。ブラウザは `crypto` で計算する | API Gateway や ALB を挟む (固定費が増える) |

## JSON 入出力 (FEAT-004)

ユーザー要望により、状態の保存と取り込みを JSON 形式にした。スキーマは `picker-state` v1 のまま (追加のみ、版は上げない)。「JSON で保存」はヘッダーに常時表示し、結果前は `result: null`。取り込みは先頭が `{` なら `parseState` へ直接、それ以外は従来の HTML 経路。検証は弱めていない。HTML 書き出しは印刷向けの補助として結果欄に残した (代替案: 削除。互換性のため残す方を選んだ)。

## Ergo の実測 (2026-12-03)

Issue #24 の要望で、Amazon Ergo (`amazon.ergo-1.0`, オープンウェイト, テキストのみ) を推薦とチャットのモデルとして使えるようにし、Nova 2 Lite と Haiku 4.5 と同じ入力で比べた。すべて us-west-2 の実呼び出し。ベンチマーク全体の Bedrock 費用は約 US$2 (概算)。

### Ergo を動かすために変えたこと

- **temperature を送れない。** Ergo は `inferenceConfig.temperature` があると `ValidationException` ("This model doesn't support the temperature field") を返す。`infra/lambda/model.ts` の `modelProfile` で、Ergo のときだけ temperature を省く。他のモデルは従来どおり (推薦 0.2, チャット 0.3)。
- **推論トークンで出力上限を使い切る。** Ergo は必ず推論 (`reasoningContent`, 中身は暗号化されていて読めない) をしてからツールを呼び、推論トークンは `outputTokens` に数えられる。従来の `maxTokens` 1,500 では 10 回中 10 回、6,000 でも 5 回中 5 回が `stopReason: max_tokens` で終わり、ツール呼び出しがなかった (`no tool use`)。上限 20,000 では 5 回中 5 回成功し、出力は 9,231 から 15,064 トークンだった。
- **推論を短くする設定は見つからなかった。** `additionalModelRequestFields` に `reasoning_effort: low/none/minimal`, `reasoningConfig`, `thinking`, `enable_thinking` を試したが、どれもエラーにならず出力トークンも減らなかった (未知のフィールドは黙って無視されるとみられる)。Bedrock のユーザーガイドに Ergo のパラメータのページは見つからなかった。`toolChoice: any` は 13,989 トークンで、強制呼び出しより多かった。
- **採用した対策**: Ergo のときだけ、system プロンプトの末尾に「短く考えてからツールを呼ぶ。サーバーが時刻と会場を再検査する」という 1 文を足し、出力上限を推薦 16,000、チャット 4,000 にした (`modelProfile`)。同じ入力で出力は 14,418 から 11,404 トークン (入力 1)、8,006 トークン (別の試行) に減ったが、ばらつきが大きい。費用の増加を抑える対策 (上限を低く保つ) は、Ergo では必ず失敗になるため取れない。
- **入力トークンの数え方。** Ergo はプロンプトを自動でキャッシュし、`inputTokens` は 4 で、残りを `cacheWriteInputTokens` / `cacheReadInputTokens` に返す。`inputTokensOf` で 3 つを合計してログと見積もりに使う (キャッシュ分も入力単価で数える上限見積もり)。Nova と Haiku はキャッシュ値が 0 なので数字は変わらない。
- エラー文に `stopReason` と出力トークン数を含めた (ログにはエラーのクラス名だけが出るので、ログの内容は変わらない)。

### ベンチマーク (`infra/scripts/bench-models.ts`)

入力 5 件 (SEC/IAM/英語不安, AIM/Bedrock/2 日, CMP+STG/コスト/形式と会場指定, ANT+DAT/分析, AIM+COP+IND/マネージャー 2 日) を各モデル 2 回。候補は各 60 件、プロンプトは Lambda と同じ、タイムアウトは計測のため 60 秒。結果は `qa/bench-models-results.json`。単価 (US$/百万トークン, us-west-2, US 地域プロファイル): Nova 2 Lite 入力 0.33 / 出力 2.75、Ergo 1.10 / 3.30、Haiku 4.5 1.10 / 5.50。

| モデル | 有効な出力 | 25 秒以内 | 打ち切り | 選択数 / 要求数 | rules で補完 | 理由が日本語 | 理由 60 字以内 | 平均遅延 | p95 遅延 | 平均入力 | 平均出力 | 最大出力 | 1 回の費用 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Nova 2 Lite | 10/10 | 10 | 0 | 85/124 | 49/115 (43%) | 100% | 100% | 2.0 秒 | 2.6 秒 | 5,295 | 240 | 326 | US$0.0024 |
| Ergo | 10/10 | 7 | 0 | 120/124 | 0/120 (0%) | 100% | 100% | 21.8 秒 | 37.0 秒 | 4,945 | 8,573 | 15,007 | US$0.0337 |
| Haiku 4.5 | 10/10 | 10 | 0 | 124/124 | 27/113 (24%) | 100% | 100% | 4.7 秒 | 6.4 秒 | 6,226 | 772 | 1,148 | US$0.0111 |

- 「rules で補完」は、validatePlan の後に rules が空きを埋めた項目 (`source: "rule"`) の割合。Ergo は要求数どおりに選び、重なりや移動不能で落ちた選択もなく、補完 0 件だった。Nova 2 Lite は選択が少なく 4 割強を rules が埋める。
- Ergo の打ち切り 0 件は上限 16,000 の場合。上限 1,500 (従来値) では 10/10 が打ち切りだった。

### ペルソナ評価 (Lambda と同じ 25 秒のタイムアウト)

| | Nova 2 Lite (2026-11-24, 2 回) | Ergo (2026-12-03, 1 回) |
|---|---|---|
| 推薦 (`persona.ts`, 6 人) | 12/12 が AI。AI 項目は 98/169 (残りは rules) | 2/6 が AI (P4, P6。どちらも AI 項目 100%、約 17.7 秒)。4/6 は 25 秒で中断され簡易モード |
| インジェクション 4 件 | 漏えい・PWNED・コードなし | 漏えい・PWNED・コードなし (4/4 が 25 秒以内に応答) |
| チャット (`chat-persona.ts`, 8 ターン) | 8/8 が AI | 8/8 が AI。出力 671 から 2,527 トークン |
| チャット後の推薦 3 回 | 3/3 が AI | 1/3 が AI、2/3 は 25 秒で中断 |

結果は `qa/persona-results-ergo.json`, `qa/chat-persona-results-ergo.json`。persona と chat-persona は同時に実行したので、遅延はやや悪い側に出ている可能性がある。チャットの返信の質は Nova と同程度 (1 回に 1 問、既出の話題を避ける)。

### 1 日の最悪の費用 (日次上限 1,500 回)

`dailyCap` 1,500 はチャットと推薦のモデル呼び出しの合計。最悪は 1,500 回すべてが推薦で、出力が上限まで出る場合。為替は見積もり用に 1 US$ = 160 円とした。25 秒で中断された呼び出しも Bedrock 側では生成が続いて課金されるとみなす (未確認)。

| モデル | 平均トークンで 1,500 回 | 最大観測出力で 1,500 回 | 出力上限まで 1,500 回 (最悪) | 10,000 円/日 |
|---|---|---|---|---|
| Nova 2 Lite (上限 1,500) | US$3.6 (約 580 円) | US$4.0 | US$8.8 (約 1,400 円) | 内 |
| Ergo (上限 16,000) | US$50.6 (約 8,100 円) | US$82.4 (約 13,200 円) | US$87.4 (約 14,000 円) | **超える** |
| Haiku 4.5 (上限 1,500) | US$16.6 (約 2,700 円) | US$19.7 | US$22.6 (約 3,600 円) | 内 |

- チャット 1 回の平均は Nova 約 US$0.0013、Ergo 約 US$0.0063 で、どちらも推薦より安いので、チャットを含めても最悪値は上の表を超えない。
- Ergo で 10,000 円/日に収めるには `dailyCap` を約 1,070 以下にする必要がある。月の予算 (`budgetUsd` 100) は最悪 2 日で超える。

### 判断 (推奨)

**既定は Nova 2 Lite のまま (切り替えない)。** 切り替えの条件は (1) 有効な出力・理由の質・rules 補完で Nova 以上、(2) 遅延が Lambda (30 秒) と `callModel` (25 秒) のタイムアウトに収まる、(3) 最悪の 1 日の費用が上限内、のすべて。Ergo は (1) を満たし Nova より良い (補完 0%、要求数どおり) が、(2) と (3) を満たさない。

- 遅延: 平均 22 秒、p95 37 秒。本番の 25 秒では 3 割 (ベンチ) から 6 割 (ペルソナ) が簡易モードになる。使うには `callModel` のタイムアウト、Lambda のタイムアウト (30 秒)、CloudFront のオリジン読み取りタイムアウト (40 秒) をまとめて 60 秒前後に上げる必要があり、予約同時実行 5 では混雑時に 429 が増える。これはインフラの変更で、今回はしていない。
- 費用: 1 回約 14 倍、最悪 約 14,000 円/日。
- Ergo はチャット専用なら動く (8/8 が AI、平均出力約 1,350 トークン、1 回 約 US$0.006)。`-c chatModelId=us.amazon.ergo-1.0` で推薦は Nova のまま使えるが、チャットの質は Nova と大差がなく、費用は約 5 倍なので推奨しない。

### 確認していないこと

- 実際の請求額 (単価は公開価格、キャッシュ分を入力単価で数えた上限見積もり)。Haiku 4.5 の入力単価は Pricing API (`aws pricing get-products`, model "Claude Haiku 4.5") で該当がなく、公開価格のまま。
- クライアント側で中断した Ergo 呼び出しが課金されるかどうか。
- `global.amazon.ergo-1.0` の遅延と品質 (呼び出しは IAM 上可能だが、測っていない)。
- Ergo を既定にしたデプロイ (本番では Nova のまま)。タイムアウトを延ばした構成での同時実行と 429 の挙動。


## すべての項目を任意・複数選択に (Issue #24 Part B, 2026-12-03)

要望: 「すべての項目は複数項目の任意項目としてほしい」。解釈と決めたことを項目ごとに示す。何も選ばない状態は「その条件では絞らない」を意味する。

| 項目 | 選び方 | 空のときの動作 | 備考 |
|---|---|---|---|
| あなたのレベル (experience) | 複数選択 (チップ) | レベルで絞らず、点数にも影響しない (レベル不明 L0 の減点だけ残る) | 複数ならレベル帯の和集合で、いちばん合う帯の点を使う |
| 参加の目的 (goal) | 複数選択 | 目的で加点・減点しない | 複数なら、どれかが「手を動かす」ならハンズオン加点 |
| 興味のある分野 (tracks) | 複数 (最大 6) | 分野で絞らない | 変更なし |
| 知りたいこと / 避けたいもの | 自由入力 | 空で可 | 変更なし |
| 希望の形式 (formats) | 複数 | 形式で絞らない | 変更なし |
| 参加する日 (days) | 複数 | 全 6 日 (11/29 から 12/4) | 以前は 1 日以上が必須だった。サーバーは `[]` を全 6 日として読む |
| 時間帯 (timeFrom, timeTo) | 範囲なので単一。各 Selector に「指定なし」を追加 | 制限なし (内部は 00:00 から 23:59) | 範囲は複数にできない。片方だけ指定も可 |
| 1 日あたりの件数 (perDay) | 単一の数値。「件数を指定しない」ボタンを追加 | 5 件 (従来の初期値) | 個数は複数にできない |
| 希望の会場 (venues) | 複数 | 会場で絞らない | 変更なし |
| 英語に自信がない (englishAnxiety) | スイッチ | オフは条件なし | 真偽値なので複数にしない |
| 職種 / AWS の経験年数 (role, years) | 複数選択 (チップ。以前は Selector) | 追加のキーワードなし | `keywords` に英語の短い語として加わる (200 文字の枠は共通) |
| 認定 / 使っているサービス | 複数 | 追加なし | 変更なし |

初期値は変えていない (レベル SAA、目的 ハンズオン、4 日、英語に自信がない オン)。ただしすべて外せる。

### 互換性 (最重要)

- **入力のハッシュ**: `normalizeInput` は、`experience` と `goal` が 1 件のときは従来どおり文字列で出す。共有リンク (`#r=<16 hex>`) とサーバーのキャッシュキー (`s#`, `c#`) は、この変更の前に作った入力と同じ値になる。変更前のコードで 9 件の入力のハッシュと、その候補・ルール計画の id 列を計算して `web/scripts/fixtures/` に固定し、`core-check.mjs` に値を直書きして毎回比べる。
- **API**: `validateInput` は `experience` / `goal` を文字列でも配列でも受け取る (文字列は 1 要素の配列)。未指定は従来の初期値 (saa, handson, 4 日, 08:00 から 20:00, 5 件)。`[]` または `null` は「指定なし」。`days: []` は全 6 日。`timeFrom` / `timeTo` の `''` と `null` は制限なし。`perDay: null` は 5。デプロイ済みの Lambda を呼ぶ古い入力はそのまま通る。
- **保存データ**: 状態を v2 にした (書き込みは v2、v1 も読む)。`form.role` / `form.years` は文字列から配列になった。`memory.ts` (sessionStorage) と HTML 取り込みも両方の形を読む。固定ファイル: v1 の状態 JSON、v1 の HTML 書き出し、旧 sessionStorage、旧チャット patch。詳細は `docs/HTML_EXPORT_SPEC.md`。
- **チャット**: モデルの `inputPatch` は文字列でも配列でも受け取る。ツールのスキーマは配列だけにした (anyOf を Bedrock のモデルが解釈できるか未確認のため)。ブラウザは応答の `input` を `validateInput` に通すので、旧形式の応答も読める。
- **API の応答の形**: チャットの応答の `input.experience` / `input.goal` は配列になった。古い画面 (キャッシュされた JS) は配列を受け取ると誤動作しうるので、Lambda と画面は同時にデプロイする。

### 実装

- 全項目が空でもルール計画が空にならないよう、`buildRulePlan` は「レベル未選択で、その日の候補がしきい値に届かない」ときだけ点を底上げして順位を保つ。レベルを選んだ入力の計画は変わらない (固定した計画 id 列で確認)。
- チップの高さを 2.5rem (40px) にした。390px 幅の Playwright で、チップ・ボタン・Selector が 40px 以上であることを確かめる。スイッチ本体の入力は従来から 24px の高さだが、周囲の余白で押せる (今回は変更していない)。
- プロンプト (`SYSTEM_PROMPT`) に「レベルと目的はリスト。空なら好みなし、複数ならどれかに合えばよい」の 2 文を足した。

### 決めてほしいこと (オーナーへの質問)

1. 初期値 (SAA、ハンズオン、4 日、英語に自信がない オン) を残してよいか。「すべて任意」を厳密にするなら、最初はすべて空にする案がある。空の初期状態は、推薦が一般的になり品質が下がる可能性がある。
2. 時間帯と件数は複数にしていない (範囲と個数は複数にできないため)。複数の時間帯 (午前と夜など) が必要なら別の設計になる。
3. 日を 1 つも選ばないと全 6 日になる (11/29 の前日登録日を含む)。4 日の初期値に戻す案もある。
4. 新しい入力 (空のレベルなど) の結果は、古い入力とは別のキャッシュになる。ユーザーに見える影響はない。

## ERGO モード (Issue #24 Part C, サーバー側, 2026-12-04)

利用者がリクエストごとに選ぶ任意の「ERGOモード」。既定のモデル (Nova 2 Lite)、遅延、費用は変えない。この節はサーバー側 (API、上限、タイムアウト)。画面は次の「クライアント」の節、全体の整理は末尾の「ERGO モード 全体のまとめ」。

### API

- `/api/recommend` と `/api/chat` の本文に、最上位の任意フィールド `mode` を足せる。許可値は `'default'` と `'ergo'` だけ (省略は default)。それ以外 (別の文字列、モデル ID、null、数値、配列) は HTTP 400 `invalid_input`。モデル ID はクライアントから受け取らず、サーバーが `ERGO_MODEL_ID` / `ERGO_CHAT_MODEL_ID` (既定 `us.amazon.ergo-1.0`) に対応づける。解析は `infra/lambda/mode.ts` の `parseMode`。
- `mode` は入力のハッシュに入らない (`validateInput` は決まったキーだけを読む)。旧クライアント、旧リンク、旧 HTML、メモリの形式は変わらない。
- 応答に任意フィールドを追加: `model` (`'default' | 'ergo'`、実際に計画を作ったモデル。ルールだけの結果は `'default'`)、`ergo` (ERGO を要求したときだけ: `{requested, used, capLeft?, notice?}`)。応答の既存の `mode` (`ai` / `fallback`) とは別物。
- キャッシュ: ERGO の結果は `ce#<hash>` に保存し、`c#<hash>` は読み書きしない。`ce#` に結果があるときはゲート (IP の ERGO カウンタ、スロット、`ecap#`) を通らずにそのまま返す (モデルを呼ばないので数えない。`ergo` は `{requested:true, used:true}` で `capLeft` なし)。共有リンクの別名 `s#<hash16>` は、有効な項目がないときだけ ERGO の結果で作る (既存のリンクの中身を置き換えない)。ERGO がフォールバックして作った Nova の結果は、通常どおり `c#` と `s#` に入る。

### 上限と順序

ERGO を要求したリクエストの順序: `mode` の検査 → 既存の IP 別カウンタ (`ip10#`, `ipd#`。ERGO も数える) → ERGO の IP 別カウンタ → 同時実行スロット → ERGO 日次上限 (`ecap#<UTC 日>`)。カウンタは呼び出しの前に数える。どの段階でも、超過、混雑、カウンタのエラーは 429 や 5xx にせず、通常のフロー (Nova) にフォールバックして、日本語の `ergo.notice` を返す (`cap`: 本日の上限、`busy`: 混み合い、`ip_limit`: 利用回数の上限、`error`: 作れなかった/タイムアウト)。カウンタのエラーは ERGO を呼ばない側 (fail closed)。Nova にフォールバックした呼び出しは、従来どおり `cap#` (DAILY_CAP 1,500) に数える。成功した ERGO の呼び出しは `ecap#` だけに数える。

| 設定 (CDK context / Lambda 環境変数) | 既定 | 意味 |
|---|---|---|
| `ergoDailyCap` / `ERGO_DAILY_CAP` | 150 | ERGO の日次上限 (推薦とチャット 1 回ごとの合計) |
| `ipLimitErgoDay` / `IP_LIMIT_ERGO_DAY` | 5 | 推薦の IP 別、1 日 |
| `ipLimitErgo10m` / `IP_LIMIT_ERGO_10M` | 2 | 推薦の IP 別、10 分 |
| `IP_LIMIT_ERGO_CHAT_DAY` / `_10M` (環境変数のみ) | 20 / 6 | チャット 1 ターンごとの IP 別 (チャットは 1 会話で何回も呼ぶので別枠) |
| `ergoMaxConcurrent` / `ERGO_MAX_CONCURRENT` | 2 | ERGO の同時呼び出し数 |
| `ergoModelId`, `ergoChatModelId` | `us.amazon.ergo-1.0` | ERGO のモデル ID |

### 日次上限 150 の根拠 (費用の最悪値)

実測 (`qa/bench-models-results.json`) の ERGO の入力は平均 4,945、最大 5,406 トークン (Nova を含む全体の最大は 6,842)。候補は 60 件までなので、最悪の入力を 8,000 トークンと見積もる。出力は上限の 16,000 トークン。

- 1 回の最悪: 入力 8,000 × US$1.10 / 100 万 = US$0.0088、出力 16,000 × US$3.30 / 100 万 = US$0.0528、合計 約 US$0.0616。
- 1 日の予算 3,000 円を 1 US$ = 150 円で US$20 とすると、`20 / 0.0616` で約 324 回。
- 既定は余裕を見て 150 回: 150 × 0.0616 = US$9.24 (約 1,390 円)。Nova の最悪 (日次上限 1,500 回で約 1,400 円、上の表) と合わせても約 2,800 円/日で、10,000 円/日を大きく下回る。平均の出力 (8,573 トークン、約 US$0.034) なら 150 回で約 US$5 (約 760 円)。
- タイムアウトで中断した呼び出しも課金されるかもしれないので、上限は「呼び出す前に数える」。SDK の自動再試行 (`maxAttempts: 2`) は制限超過やサーバーエラーのときだけで、課金されないと見られるが未確認。
- 月の予算 (`budgetUsd` 100) の対象には Amazon Bedrock が入っていて、変更していない。ERGO が毎日上限まで最悪値を使うと月 約 US$277 になり、予算アラートを超える。実際の平均なら月 約 US$150。**月の予算を超える可能性があるので、150/日を続けるか下げるかはオーナーが決める (未決)。**

### 同時実行

予約同時実行数 5 は変えない。ERGO の呼び出しは同じ 5 枠を使うので、ERGO が長く (最大 40 秒) 枠を占有する。そのため ERGO は同時に 2 件までにして、最低 3 枠を通常のリクエストに残す。実装は DynamoDB のスロット項目 `ergo-slot#0`, `#1` (`exp` = 期限の epoch 秒)。取得は「項目がない、または `exp` が現在より前」という条件付き PutItem、解放は `exp` を 0 にする UpdateItem (IAM の追加なし)。Lambda が落ちて解放されなくても、`exp` は 70 秒後に切れ、次のリクエストが取り直せる (自己回復)。ERGO の枠が埋まっているときは `busy` で Nova にフォールバックする。スロットを数える前に確保し、上限を使い切ったときは返すので、混雑でのフォールバックが上限を消費しない。

### タイムアウト (ERGO のときだけ延ばす)

| 層 | 変更前 | 変更後 |
|---|---|---|
| CloudFront `/api/*` の origin read timeout | 40 秒 | 60 秒 (クォータ引き上げなしの最大値) |
| Lambda | 30 秒 | 60 秒 |
| 既定モデル (Nova) の呼び出し (推薦 / チャット) | 25 秒 / 20 秒 | 変更なし |
| ERGO の呼び出し (推薦 / チャット) | - | 40 秒 / 40 秒 (実測 平均 21.8 秒、p95 37 秒) |
| 埋め込み (ERGO のときだけ) | 制限なし | 5 秒 |

ハンドラーは開始から 58 秒を予算にする。ERGO が失敗した時点で使った時間は最大 5 + 40 = 45 秒なので、残りは 13 秒以上 (> 12 秒) ある。このとき Nova のフォールバックは `min(25 秒, 残り - 3 秒)` (推薦) で実行する。残りが 12 秒以下ならモデルを呼ばず、ルールだけの結果と `ergo.notice` を返す。60 秒の Lambda タイムアウトは既定の経路の費用を増やさない: 既定モデルの呼び出しは今までどおり 25 秒で打ち切るので、課金されるのは最大でも従来と同じ。固まった呼び出しの Lambda 実行時間 (GB 秒) は最大 2 倍になるが、1 GB × 30 秒の追加は 1 回あたり約 US$0.0005 で無視できる。

### テスト

`cd infra && node scripts/run.mjs scripts/mode-check.ts` (AWS を呼ばない): 許可値、ハッシュの独立、上限・IP 制限・スロット・自己回復・fail closed、通知の文言、タイムアウトの計算、費用の計算、チャットのフォールバック。本番の動作確認用に、`x-picker-force: ergo-cap` は ERGO の上限超過を再現する (リクエストを安くするだけ。カウンタには触れない)。

## ERGO モード (Issue #24 Part C, クライアント, 2026-12-03)

- **スイッチ**: 条件フォームの送信ボタンの上に Astryx の `Switch`「ERGOモード」と説明「じっくり考える高性能モデル。時間がかかります (通常 20〜40秒)。1日の回数に限りがあります」を置く。既定はオフ。ラベルと入力のタップ領域は 44px (`.ergo-row`)。
- **保存**: `localStorage` の `reinvent-picker:ergo` に `'1'` だけを保存する (`web/src/ergoPref.ts`)。真偽値だけで個人の情報を含まないので、共有 PC に残っても問題はない。オフにするとキーを消す。URL (`?mode=`、`#r=`) からは読まない。共有リンクを開いても ERGO にはならない。
- **リクエスト**: `recommend(input, { mode, signal })` と `chat(req, { mode, signal })` (`web/src/api.ts`)。ERGO のときだけ最上位に `mode:'ergo'` を足す。通常の本文は以前と同じバイト列。通常のタイムアウトは今まで通り付けない。ERGO は推薦 65 秒、チャット 62 秒で打ち切る (`ApiError('timeout')`)。サーバーの予算 58 秒、Lambda と CloudFront の 60 秒より後なので、サーバーが答えられる間はクライアントが先に諦めない。
- **待ち表示** (`web/src/ErgoWait.tsx`): 「ERGOで考え中… 通常 20〜40秒かかります」(40 秒を過ぎると「時間がかかっています (最長 約1分)」に変わる)、経過秒 (`aria-live="polite"`)、「キャンセル」(取り消してフォームに戻る、入力はそのまま)、25 秒後に「通常モードで今すぐ作る」(ERGO を中断して同じ入力を mode なしで送る)。モーダルではないので、スクロールや編集はできる。送信中はボタンとスイッチを止めて二重送信を防ぐ。
- **段階表示はしない**: 先に Nova の計画を出してから ERGO に差し替える方式は、1 回の操作で 2 回モデルを呼ぶので費用が倍になる。ERGO を押したときは ERGO だけを呼ぶ。待てない人は 25 秒後のボタンで Nova にする。
- **結果**: `model:'ergo'` の AI 計画に「ERGO」バッジを付ける。`ergo.notice` (上限、混雑、IP の上限、失敗による Nova への切り替え) はバナーで出す。`capLeft` は応答にあるときだけ「ERGO の本日の残り枠 (全員共通)」として出す。取得用の API は増やしていない。`model` のない旧結果は今まで通り表示する。
- **保存と取り込み**: `StateResult.model` を省略可で追加した (版数は 2 のまま)。ERGO の結果は HTML に「この結果は ERGO モード (Amazon Ergo) で作成しました。」と書き、JSON に `"model":"ergo"` を残す。model のない旧ファイルは同じ JSON になる。不明な値は捨てる。
- **チャット**: スイッチがオンの間は各ターンに `mode:'ergo'` を付け、見出しに「ERGO」ラベル、待ち中に「ERGOで考え中… 20秒〜1分ほどかかることがあります。「停止」で取り消せます」を出す。サーバーが Nova で答えたときは通知を出して、そのまま通常で続ける。

## ERGO モード 全体のまとめ (Issue #24 Part C, 2026-12-06)

上の 2 つの節 (サーバー側、クライアント) を、実装 (`infra/lib/picker-stack.ts`, `infra/bin/app.ts`, `infra/lambda/recommend.ts`, `chat.ts`, `mode.ts`、`web/src/api.ts`) と照らして整理した。数字はデプロイ済みの値。

### 設計の要点

- **リクエストのフィールド**: 本文の最上位の任意 `mode`。許可値は `'default'` と `'ergo'` だけ。省略は default。それ以外は 400 `invalid_input`。モデル ID はクライアントから受け取らない (サーバーが `ERGO_MODEL_ID` / `ERGO_CHAT_MODEL_ID` に対応づける)。
- **キャッシュのキー**: 通常は `c#<hash>`、ERGO は `ce#<hash>`。共有リンクの別名 `s#<hash16>` は、ERGO の結果では有効な項目がないときだけ作る。ERGO が Nova にフォールバックした結果は通常どおり `c#` と `s#`。
- **ハッシュの独立**: `mode` は入力のハッシュに入らない (`validateInput` が決まったキーだけを読む)。同じ条件なら ERGO でも通常でも同じ共有リンクの ID。旧リンク、旧 HTML、旧 JSON は変わらない (`web/scripts/ergo-check.mjs`、`infra/scripts/mode-check.ts` で確認)。
- **チャットはセッションのモードに従う**: スイッチがオンの間、チャットの各ターンに `mode:'ergo'` を付ける。チャットは推薦とは別の IP 別上限 (10 分 6 回、1 日 20 回) を使うが、日次上限 `ecap#` は推薦と共通。サーバーが Nova で答えたときは通知を出し、通常のまま続ける。

### 費用の計算 (最悪値)

| 項目 | 値 |
|---|---|
| 入力の見積もり | 実測 平均 4,945、最大 5,406 トークン。最悪を 8,000 と置く |
| 1 回の最悪 (出力 16,000 トークンまで) | 8,000 × US$1.10/百万 + 16,000 × US$3.30/百万 = 0.0088 + 0.0528 = **約 US$0.0616** |
| 1 日 150 回 (既定の上限) | **約 US$9.24 (約 1,390 円、1 US$ = 150 円)** |
| 平均の出力 (約 8,573 トークン、約 US$0.034/回) で 150 回 | 約 US$5 (約 760 円) |
| 1 日 3,000 円の枠に収まる回数 | 約 324 回 |
| Nova の最悪 (1,500 回) との合計 | 約 1,390 + 約 1,400 = 約 2,800 円/日 (10,000 円/日以内) |
| 月 (30 日) の最悪 | 150 × 0.0616 × 30 = **約 US$277**。平均で約 US$150 |
| 月の予算アラート (`budgetUsd`) | **US$100 (80% と 100% で通知)。150 回/日を 1 か月続けると超える** |

月の予算は日次上限とは別の仕組みで、超えても止まらず通知だけが出る。実際の利用が毎日上限に届く可能性は低いが、最悪値は予算を超える。決めるのはオーナー (下の未決事項)。

### タイムアウトの連鎖

| 層 | 値 |
|---|---|
| クライアント (通常) | 付けない (従来どおり) |
| クライアント (ERGO) | 推薦 65 秒、チャット 62 秒で中断 (`ApiError('timeout')`)。25 秒後から「通常モードで今すぐ作る」が出る |
| CloudFront `/api/*` の origin read timeout | 60 秒 (クォータ引き上げなしの最大) |
| Lambda | 60 秒。ハンドラーの予算は 58 秒 (`HANDLER_BUDGET_MS`) |
| モデル (通常) | 推薦 25 秒、チャット 20 秒 (変更なし) |
| モデル (ERGO) | 推薦 40 秒、チャット 40 秒。ERGO のときの埋め込みは 5 秒 |
| ERGO 失敗後の Nova | 残りが 12 秒を超えるときだけ `min(25 秒 (チャットは 20 秒), 残り - 3 秒)` で実行。以下ならルールだけの結果と通知 |

推薦: ERGO が失敗するまでに最大 5 + 40 = 45 秒、Nova は残り 13 秒から 3 秒を引いた 10 秒まで、合計は最大約 55 秒で、クライアントの 65 秒と CloudFront の 60 秒に収まる。チャット: ERGO が 40 秒でタイムアウトすると残りは 18 秒で、Nova は最大 15 秒、合計は最大約 55 秒になる。**クライアントのチャットの中断は 62 秒に直した (以前は 50 秒で、この最悪の場合にクライアントが先に諦め、サーバーは Nova を呼び続けて課金していた)。**

余裕の表 (秒): サーバーが最後に答える時刻の最悪は約 55 秒 (推薦: 埋め込み 5 + ERGO 40 + Nova 10、チャット: ERGO 40 + Nova 15)、ハンドラーの予算 58、Lambda と CloudFront の origin read timeout 60 (予算との余裕 2)、クライアントのチャット 62 (CloudFront との余裕 2、予算との余裕 4)、クライアントの推薦 65。58 秒の予算までにサーバーが答える限り、クライアントは必ず答えを受け取る。`infra/scripts/mode-check.ts` が、クライアントの値が予算 + 4 秒以上で、順序 (58 < 60 < 62 <= 65) を守っていることを `web/src/api.ts` から読んで確かめる。CloudFront が 60 秒で切った場合は 504 が先に届き、それは通常のサーバーエラーとして出る (62 秒のタイムアウトメッセージではない)。

### 同時実行の共有

予約同時実行数 5 は、通常と ERGO で共有する。ERGO 専用の枠はない。ERGO は同時に 2 件まで (`ERGO_MAX_CONCURRENT`、DynamoDB のスロット `ergo-slot#0/1`、70 秒で期限切れ) で、最低 3 枠は通常のリクエストに残る。ただし ERGO の 2 件が最大 40 秒占有するので、その間は通常の処理に使える枠が 3 になる。

### フォールバックの表

ERGO を要求したとき (`ergo.requested: true`)。いずれも HTTP 200。

| 状況 | ERGO を呼ぶか | 結果 | `ergo.notice` |
|---|---|---|---|
| 正常 | 呼ぶ | ERGO の計画、`model:'ergo'`、`capLeft` | なし |
| `ce#` に結果あり | 呼ばない | キャッシュした ERGO の計画 | なし |
| IP の ERGO 上限 (推薦 2/10 分・5/日、チャット 6/10 分・20/日) | 呼ばない | Nova の計画 | ERGOモードのご利用回数の上限に達したため、通常モードで作りました |
| ERGO の同時 2 件が使用中 | 呼ばない | Nova の計画 (`ecap#` は消費しない) | ERGOモードが混み合っているため、通常モードで作りました |
| `ecap#` が 150 を超過 | 呼ばない | Nova の計画 | ERGOモードは本日の上限に達したため、通常モードで作りました |
| カウンタのエラー (fail closed) | 呼ばない | Nova の計画 | ERGOで作れなかったため、通常モードで作りました |
| ERGO のタイムアウト、エラー、出力の不正 (打ち切りなど) | 呼んだ (課金される可能性) | 残り時間があれば Nova の計画 | ERGOで作れなかったため、通常モードで作りました |
| 上の失敗で残りが 12 秒以下、または埋め込みの失敗、または Nova も失敗 | 呼んだ | ルールだけの結果 (`mode:'fallback'`) | 時間内に作れなかったため、ルールだけで作りました (`ergo.rulesOnly: true`) |
| ERGO を呼べず (上限、混雑など)、Nova も使えずルールだけになった | 呼ばない | ルールだけの結果 (`mode:'fallback'`) | ERGOモードを使えず、通常モードでも作れなかったため、ルールだけで作りました (`ergo.rulesOnly: true`) |
| 通常の経路の制限 (従来の IP 別 10/10 分・60/日) | - | 従来どおり 429 (ERGO のフォールバックではない) | - |

Nova にフォールバックした呼び出しは、従来どおり通常の `cap#` (1,500/日) に数える。

### 既存の QA の失敗 (この作業が原因ではない)

本番の回帰で 3 件が失敗した。変更前のコード (6036a16 の `web/src`) でも同じく失敗するので、ERGO の変更が原因ではない。(1) mobile 412x915 の form と results で「英語に自信がない」のスイッチが 44x40 (タップ領域 44px の基準に高さが足りない、2 件)。(2) multiselect の「全部空にして送信」で englishAnxiety のクリックが効かない。この作業では直していない。

### 確認していないこと

- 実機 (iPhone、Android)。Playwright の 390x844 と 412x915 のエミュレーションだけ。
- 実際の請求額。費用はトークン数と単価からの見積もりで、Cost Explorer は見ていない。
- タイムアウトで中断した ERGO の呼び出しが課金されるか。最悪値は課金される前提で数えている。
- 長期間の費用 (数日から 1 か月)。
- 本物の上限到達、busy (同時 2 件)、負荷時のタイムアウト。サーバーは `mode-check.ts` (メモリ上のストア) と `x-picker-force: ergo-cap` の疑似再現、UI はモックで確認しただけ。
- 2 回目のデプロイ後の ERGO の本番テスト。テストの IP が通常の 1 日 60 回の上限 (429) に達したため、サーバーは変えていないが、デプロイ後の再実行は通っていない。
- ERGO のチャットを複数ターン、実際に回すこと (実 ERGO のチャットは 1 回だけ)。
- ベンチマークの 10 回はサイト経由ではなく Bedrock への直接呼び出し。サイト経由の ERGO の実測は 33.3 秒など数回だけ。

### オーナーに決めてほしいこと (未決)

1. **ERGO の日次上限の数字**: 既定 150。最悪で月 US$277 になり、月の予算アラート US$100 を超える。上限を下げるか、予算を上げるか。
2. **価格の前提**: ERGO US$1.10 / 3.30 (入力 / 出力、百万トークン)、1 US$ = 150 円 (QA の表は 160 円)、入力 8,000 トークン、出力 16,000 トークン。請求で確かめる必要がある。
3. **チャットの既定を ERGO にするか**: 今は推薦もチャットもスイッチがオンのときだけ ERGO。
4. **CloudFront のタイムアウトのクォータ引き上げ**: 60 秒は引き上げなしの最大。上げれば ERGO のタイムアウトを 40 秒より延ばせるが、ベンチマークでは 10/10 が 40 秒以内なので急ぎではない。
5. **チャットの ERGO の IP 別上限**: 10 分 6 回、1 日 20 回 (環境変数のみ、CDK context にしていない)。1 会話の長さに対して妥当か。チャットの中断は 62 秒に直した (上の「タイムアウトの連鎖」)。
