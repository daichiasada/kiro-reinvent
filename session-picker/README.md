# re:Invent 2026 セッションピッカー

認証なしの PC 向けサイト。関心、経験、希望の形式や時間帯を入力すると、Bedrock が re:Invent 2026 のセッション (2,816 件、英語) から日本語でおすすめを選びます。対象は AWS SAA 取得者です。

| ディレクトリ | 内容 |
|---|---|
| `web/` | Vite + React 19 + TypeScript + Astryx + Lucide。`web/src/core` は Lambda と共有する純 TS (入力検証、候補選定、validatePlan) |
| `infra/` | CDK v2 (スタック `ReInventPicker`, us-west-2) と Lambda (FEAT-002) |
| `qa/` | Playwright (FEAT-004) |

## 開発

```
cd web
export npm_config_cache=/projects/sandbox/.scratch/.npm   # home が読み取り専用の環境のみ
npm install
npm run build        # tsc + scripts/core-check.mjs + vite build
npm run translate    # 題名の日本語訳を再生成 (Bedrock, us-west-2)
```

設計とデータの出どころは `PICKER_DESIGN.md`。データは re:Translate (`reinvent-translator`) から読み取り専用でコピーした `web/src/data/events.json`, `eventVectors.bin`, `eventVectors.json` (取得日 2026-11-22, 時刻はラスベガス現地時間 PST)。

## デプロイ (フェーズ 1, 公開済み)

- サイト: https://du49klbfqbxx7.cloudfront.net (API は `/api/recommend`。契約は `PICKER_DESIGN.md` の「API」)
- 出力は `infra/outputs.json`。リージョンは us-west-2、スタック名は `ReInventPicker`。

```
cd web && npm run build
cd ../infra
export npm_config_cache=/projects/sandbox/.scratch/.npm AWS_REGION=us-west-2
npm install
npx tsc -p . && npx cdk synth -q
npx cdk deploy --require-approval never --outputs-file outputs.json
```

CDK コンテキスト (`-c key=value`): `modelId` (既定 `us.amazon.nova-2-lite-v1:0`), `chatModelId` (既定は `modelId` と同じ), `dailyCap` (1500), `ipLimit10m` (10), `ipLimitDay` (60), `reservedConcurrency` (5), `budgetUsd` (100), `budgetEmail` (未設定)。

**予算アラートのメール**: 宛先が不明なので `budgetEmail` は未設定です。未設定でも 80% と 100% の通知は SNS トピック (`BudgetTopicArn`) に届きます。メールを受け取るには `npx cdk deploy -c budgetEmail=you@example.com` を実行し、届く確認メールで購読を承認してください。

### 動作確認 (curl)

```
B='{"tracks":["SEC"],"keywords":"IAM","days":["2026-12-01"],"perDay":3}'
curl -s -X POST https://du49klbfqbxx7.cloudfront.net/api/recommend \
  -H 'content-type: application/json' \
  -H "x-amz-content-sha256: $(printf '%s' "$B" | sha256sum | cut -d' ' -f1)" -d "$B"
```

`x-amz-content-sha256` が必須です (CloudFront OAC が POST を署名するため)。モデル比較は `cd infra && node scripts/run.mjs scripts/bench-models.ts` (`BENCH_MODELS="nova=us.amazon.nova-2-lite-v1:0,ergo=us.amazon.ergo-1.0"`, `BENCH_RUNS=2`, `BENCH_MAX_TOKENS`, `BENCH_TIMEOUT_MS` で変更可。結果は `qa/bench-models-results.json`)。

### ERGOモード (リクエストごとの任意)

`/api/recommend` と `/api/chat` の本文に `"mode": "ergo"` を足すと、そのリクエストだけ Amazon Ergo (`us.amazon.ergo-1.0`) で作ります (遅く、20〜40 秒かかります)。省略または `"default"` は従来どおり Nova 2 Lite です。日次上限 (`ergoDailyCap`, 既定 150)、IP 別の上限、同時 2 件を超えるときは、エラーにせず Nova で作り、応答の `ergo.notice` に日本語の理由を入れます。画面では、条件フォームの送信ボタンの上の「ERGOモード」スイッチ (既定オフ) をオンにして送信します。チャットもスイッチがオンの間は ERGO で答えます。待ち中は経過秒とキャンセル、25 秒後に「通常モードで今すぐ作る」が出ます。設定は CDK context で、既定値は `ergoDailyCap` 150、`ipLimitErgoDay` 5、`ipLimitErgo10m` 2、`ergoMaxConcurrent` 2、`ergoModelId` / `ergoChatModelId` `us.amazon.ergo-1.0` です (例: `npx cdk deploy -c ergoDailyCap=100`)。チャットの IP 別上限 (10 分 6 回、1 日 20 回) は環境変数 `IP_LIMIT_ERGO_CHAT_10M` / `IP_LIMIT_ERGO_CHAT_DAY` のみです。ERGO は通常と同じ予約同時実行数 5 を共有します。Lambda と CloudFront `/api/*` のタイムアウトは 60 秒、サーバーの処理は 58 秒以内に終えます。クライアントは ERGO を推薦 65 秒、チャット 62 秒で打ち切ります (サーバーより後)。結果がルールだけのときは、`ergo.notice` が「時間内に作れなかったため、ルールだけで作りました」などになり、`ergo.rulesOnly` が `true` になります (追加のフィールド)。日次上限 150 回を 1 か月続けると、最悪で月 約 US$277 になり、月の予算アラート (`budgetUsd` 100) を超えます。根拠、フォールバックの表、未確認の事項、未決事項は PICKER_DESIGN.md の「ERGO モード 全体のまとめ」。チェック: `cd infra && node scripts/run.mjs scripts/mode-check.ts`。

### Amazon Ergo を使う (デプロイ時の選択、2026-12-03)

以前は「Ergo はデプロイ時にだけ選べる」としていましたが、今は上の「ERGOモード」でリクエストごとに選べます。ここで説明するデプロイ時の選択は、残してあるオプションです (全員のすべてのリクエストを Ergo にします。ERGOモードの日次上限や同時 2 件の制限は掛からず、通常の `dailyCap` 1,500 が適用されます)。コードの変更なしで、再デプロイだけで切り替えられます。

```
npx cdk deploy -c modelId=us.amazon.ergo-1.0 -c chatModelId=us.amazon.ergo-1.0
```

- IAM はモデル ID から導出されます (推論プロファイル `us.amazon.ergo-1.0` と `bedrock:*::foundation-model/amazon.ergo-1.0`)。Ergo 用の追加設定は不要です。
- `global.amazon.ergo-1.0` (グローバル推論プロファイル) も同じ IAM で呼べますが、米国外のリージョンに送られることがあります。データの所在を米国に限るなら `us.` を使ってください。
- Ergo 向けの設定は `infra/lambda/model.ts` にあります (temperature を送らない、推論トークン用に出力上限 16,000、チャットは 4,000、短く考える指示を追加)。Nova など他のモデルの動作は変わりません。
- **既定は Nova 2 Lite のままです。** 以下は、デプロイ時に Ergo を既定にした場合の話で、ERGOモード (40 秒のタイムアウト、150/日の上限) には当てはまりません。実測では Ergo の推薦は平均 22 秒 (最大 37 秒) かかり、Lambda の `callModel` のタイムアウト 25 秒で 3 割から 6 割が簡易モードになります。1 回の費用は約 14 倍 (約 US$0.034) で、日次上限 1,500 回の最悪ケースは約 US$87/日 (約 14,000 円) です。詳細と判断は `PICKER_DESIGN.md` の「Ergo の実測 (2026-12-03)」。

## UI (FEAT-003)

- 画面: `web/src/App.tsx` (条件フォーム + 結果)。サイトは <https://du49klbfqbxx7.cloudfront.net>。
- 条件はすべて任意で、レベル、目的、分野、日、形式、会場、職種、経験年数は複数選択です。何も選ばない項目は「指定なし」(日は全日程、時間帯は制限なし、件数は 5 件) として扱います。古い共有リンク、JSON / HTML の書き出し、API の入力はそのまま使えます (状態は v2、v1 も読む)。詳細は PICKER_DESIGN.md の「すべての項目を任意・複数選択に」と `docs/HTML_EXPORT_SPEC.md`。
- 書き出し: CSV / ICS (re:Translate のイベント取り込み形式。`npm run build` で `scripts/export-check.mjs` が検証)、印刷、共有リンク (`#r=<ハッシュ>`、入力は含まない)。
- ローカル開発 (AWS 呼び出しなし): `cd infra && node scripts/run.mjs scripts/mock-api.ts` と `cd web && npx vite`。
- 詳細は PICKER_DESIGN.md の「UI (FEAT-003)」。

## 元リンクと HTML 書き出し (フェーズ 1)

- 元リンク: 公式カタログに個別 URL はなく、コード検索のディープリンク `?search=<コード>` を各候補に付けます (ICS の URL / DESCRIPTION にも反映、CSV の列は不変)。調査結果と制約は [docs/SOURCE_LINKS.md](docs/SOURCE_LINKS.md)。
- JSON 保存/取り込み: ヘッダーの「JSON で保存」は結果が出る前でも使え、条件、チャット、結果 (あれば) を `reinvent2026-picker.json` に保存します。「取り込んで再開 (JSON / HTML)」は JSON と従来の HTML の両方を受け付けます (JSON は 512 KB まで)。
- HTML 書き出し: 結果を 1 ファイルの HTML (外部参照なし、印刷向け、埋め込み JSON 状態 `picker-state` v1) で保存し、「HTML を取り込んで再開」で条件と結果を復元できます。スキーマ、検証上限、互換性方針は [docs/HTML_EXPORT_SPEC.md](docs/HTML_EXPORT_SPEC.md)。
- 画面崩れ対策: サイドパネルを通常フローにし、`web/scripts/layout-check.mjs` (ビルド) と `qa/tests/layoutAssert.ts` (E2E) で再発を検出します。

## チャットとセッションメモリ

- 画面は左に結果、右にチャット欄 (一般的なチャット型エージェントアプリの配置。AWS の Cloudscape の Generative AI chat パターンを参考に Astryx で実装)。幅 1000px 未満では右からのドロワーになる。チャット欄は幅の変更 (ドラッグか左右キー) と折りたたみができる。返信ごとにコピーと再生成、送信中は停止、エラー時は再試行。設計メモは [docs/CHAT_UI_DESIGN.md](docs/CHAT_UI_DESIGN.md)。
- 質問は 1 回 1 問で、順番は 分野・サービス、目的、形式 (ハンズオンか講義か)、参加日、避けたいもの。Chalk Talk は「チョークトーク」と表記する (誤記はサーバーで直す)。
- 知りたいことを 1 回 1 問のやり取りで詰めると、条件フォーム (折りたたみ式、同じ state) に反映され、「おすすめを出して」で推薦します。結果が出たあとの発言で条件が変わると再推薦します。
- API は `POST /api/chat` (同じ Lambda、同じ IP 上限と日次上限)。サーバーは状態を持たず、リクエストに要約と直近 6 ターンを載せます。AI が使えないときは簡易モードの固定質問になります。契約と設計判断は `PICKER_DESIGN.md` の「チャットとセッションメモリ」。
- メモリは `sessionStorage` (タブ内のみ。タブを閉じると消える。共有 PC に残さないため)。リロードで復元し、「新しい相談を始める」で消します。会話ごと続きを残したいときは「HTML で保存」を使います (チャットも入ります。保存前に表示あり)。
- 発言は 1 セッション 20 回までが画面上の目安です (`turnCount` はクライアントが送る値なのでサーバーの制御ではありません)。費用と濫用を実際に抑えるのは IP 上限 (10 分 10 回、1 日 60 回)、本文サイズ上限、全体の日次上限 `dailyCap` です。チャットと推薦は同じ IP 上限と `dailyCap` を共有します。会議会場の共有回線などで 429 が出る場合は `-c ipLimit10m=` と `-c ipLimitDay=` で調整してください。

## 品質確認と最終版 (FEAT-010)

- 結果は [qa/QA_REPORT.md](qa/QA_REPORT.md)、設計判断は `PICKER_DESIGN.md` の「最終検証と判断した既定値」。
- 403 の原因: `x-amz-content-sha256` の欠落と誤値は CloudFront の署名検査が返す (アプリの 413/400 ではない)。ハッシュを付けたリクエストはアプリに届き、巨大入力は 413、壊れた JSON は 400 になる。
- 濫用テスト (`qa/tests/abuse.spec.ts`, `abuse-chat.spec.ts`, `zz.rate.spec.ts`) と、CloudWatch Logs に自由文が出ないことの確認 (`qa/scripts/log-check.mjs`)、ペルソナ評価 (`infra/scripts/persona.ts`, `chat-persona.ts`)。
- 費用の目安 (単価は概算で請求額では未確認): 1 セッション約 US$0.011。日次上限 1,500 回の天井は約 US$112/月。
- ユーザーが決めること: Budgets の通知先メール (`-c budgetEmail`、未設定で購読者ゼロ)、公開範囲 (現在は認証なし)、日次上限と予算額。
- 全 Playwright は約 20 分かかります (IP 制限のため待ちが入る)。1 日の IP 上限 60 件のうち約 31 件を使うので、1 日に何度も回さないでください。
