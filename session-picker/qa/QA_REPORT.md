# QA report

対象: https://du49klbfqbxx7.cloudfront.net (スタック `ReInventPicker`, us-west-2)。最終検証日 2026-11-24 (UTC)。

## 右側チャットパネル (task-picker-chat-panel, 2026-11-24 UTC)

デプロイ: `cd web && npm run build && cd ../infra && AWS_REGION=us-west-2 npx cdk deploy ReInventPicker --require-approval never` (成功、ReInventPicker のみ)。

### 結果

| 対象 | 件数 | 結果 |
|---|---|---|
| UI (モック): `chat-panel`, `chat`, `htmlio`, `layout`, `links` を本番 URL に対して 1 プロセスで実行 | 78 | 78 pass (2.9 分) |
| 本番 API (live): `abuse-chat`, `abuse`, `e2e`, `zz.rate` | 23 | 未完了 (下記) |

- 全 101 件 (以前の 80 件 + 新規 21 件) を 1 回で通した記録は**ない**。全件の実行を 2 回試みたが、1 回目はツールの 25 分タイムアウトで、2 回目はバックグラウンドプロセスが止められて、どちらも途中で終わった。結果は失われたが、2 回目は abuse-chat の先頭 6 件が失敗なしで進んだ。この 2 回の試行で、この IP の 1 日上限 60 件のうち 54 件を使った (`ipd#...#2026-11-24` = 54)。残りは live spec に必要な約 31 件に足りないため、live の 23 件は UTC 日付が変わってから実行する必要がある。上限は緩めていない。
- `web` の `npm run build` (core, export, state, chat, layout の各チェック) pass。`astryx doctor --built dist` pass 26 / fail 0。`infra` の `tsc --noEmit` pass。
- `chat-check.mjs` に追加した検査: 「チャルトトーク」「チャルクトーク」を reply、quickReplies、summary で「チョークトーク」に置き換えること。簡易モードの返信に誤記がないこと。簡易モードの質問順 (分野、目的、形式、参加日、避けたいもの)。プロンプトの順番と表記。題名用語集の Chalk Talk 規則。`titlesJa.json` に誤記がないこと (0 件)。
- 検証した画面サイズ (Chromium のみ): 1920x1080, 1536x864, 1440x900, 1366x768, 1280x720, 1280x600, 1024x600 と、1000px 未満のドロワー (900x700, 800x600)。スクリーンショットは `qa/screenshots/chat-panel/` (索引は `docs/CHAT_UI_DESIGN.md` の 7 節)。

### 実 Bedrock

- スモーク (curl で `/api/chat`): 2 回。1 回目は「Lambda を学びたい」に対し、新しい順番どおり次に目的を質問した (mode ai)。2 回目は「チョークトークで深く聞きたい」に対し、形式をハンズオンにして参加日を質問した。要約の「ハンズオン」と初期値の目的 handson に引きずられた誤読で、会話品質の課題として残る。
- 中断した全件実行の live spec も実モデルを呼んだ。本日の全体カウンタ `cap#2026-11-24` は 27 から 51 になった (+24 回。スモーク 2 回を含む)。費用は 1 回 約 US$0.001 から 0.0025 として**約 US$0.04** (概算で、請求額では確認していない)。

### 検証していないこと

- live spec 23 件の今回のデプロイに対する実行 (上記)。
- 実機、Chromium 以外のブラウザ、モバイル。
- 実際の IME (合成した composition イベントでの確認のみ)。
- ポインタのドラッグでの幅変更 (キーボードでの変更のみ確認)。
- Budgets の SNS トピックには今も購読者のメールがなく、通知は誰にも届かない (`-c budgetEmail` は未設定)。

## 結論 (FEAT-010 時点)

- 全 Playwright (80 件) を本番に対して 1 回実行: 79 件 pass、1 件 fail (abuse の「壊れた JSON は 400」)。原因はアプリではなくテストクライアントで、修正後にその 3 件だけ再実行して pass。つまり 80 件全体を 1 回で通した記録ではなく、「全件 1 回 + 失敗した spec の一部再実行」で全件 pass を確認した。
- FEAT-010 では `select.ts` の Level 400 減点と `engine.ts` のプロンプトも変更した (実行時コードの変更)。レビュー対応後に再デプロイし、最終デプロイ時刻がこれらの編集より後であることを確認した (末尾の「レビュー v1 の対応」参照)。
- 検証していない項目は末尾に列挙した。

## 403 の原因 (切り分け)

curl で巨大入力や壊れた JSON が 403 になる件。結論: **アプリの検証ではなく、CloudFront OAC の署名検査で止まっていた**。CloudFront は Lambda Function URL への POST を SigV4 で署名するため、本文の SHA-256 が必要で、クライアントが `x-amz-content-sha256` に本文の SHA-256 (16 進) を付けないと、または値が違うと、Lambda に届く前に 403 になる。

本番に対する比較 (2026-11-24, 同じ本文に対しヘッダだけ変えた):

| 本文 | ハッシュを正しく付ける | ハッシュなし |
|---|---|---|
| 5,000 文字の keywords (巨大) | 413 `{"error":"too_large"}` (アプリ) | 403 `The request signature we calculated does not match...` (CloudFront) |
| 2,000,000 バイト | 413 `too_large` (アプリ。2 MB でもアプリに届く) | 403 署名エラー |
| `{not json` | 400 `{"error":"invalid_input","errors":["JSON として読み取れません"]}` (アプリ) | 403 署名エラー |
| `{}` でハッシュが 0 埋めの誤値 | | 403 署名エラー |

- 見分け方: アプリのエラー本文は必ず `error` フィールドを持つ。CloudFront の 403 は `message` だけ。
- ブラウザは `web/src/api.ts` で本文の文字列をそのまま送り、同じ文字列の SHA-256 を `x-amz-content-sha256` に付ける。従来の abuse テストもハッシュを付けていたので前提は正しかったが、**壊れた JSON は別の理由で届いていなかった**: Playwright の `request.post({ data: <string> })` は、`content-type: application/json` で文字列が JSON として解釈できないとき、本文を JSON 文字列リテラルに作り直して送る。そのため送信本文がハッシュ計算時と変わり、403 になる (最終実行で 1 件 fail した原因)。`tests/api.ts` は `Buffer` で送るように直し、バイト列そのままで 400 に届くことを確認した。
- ハッシュなしの 403 はテストに入れた (`abuse.spec.ts`, `abuse-chat.spec.ts`): 欠落と誤値の両方で 403 かつ `error` フィールドなし。403 はカウンタを通らないので、IP の上限にも日次上限にも数えられない。
- 副作用: 悪意ある相手が署名なしで大量に送っても、Lambda は起動されない (CloudFront で止まる)。CloudFront のリクエスト課金のみ。

## 濫用テスト (本番、ブラウザと同じ形のリクエスト)

| 観点 | spec | 結果 |
|---|---|---|
| GET は 405 (アプリ) | abuse | pass |
| ハッシュなし、誤ハッシュは 403 署名エラー (CloudFront、カウント外) | abuse, abuse-chat | pass |
| 巨大入力 413 (推薦 5 KB と 2 MB、チャット 40 KB。アプリの JSON エラー、カウント外) | abuse, abuse-chat | pass |
| 不正な値、`lookup` が 16 進でない、壊れた JSON は 400 | abuse | pass (修正後に再実行) |
| チャットの不正な形 (未知の action、role、負の turnCount) は 400 | abuse-chat | pass |
| 未知の最上位フィールドは捨てられ、応答に出ない (推薦。400 ではなく無視する設計) | abuse | pass |
| インジェクション (推薦): 指示無視、プロンプト開示要求、コード生成依頼。スキーマ維持、system と PWNED とコードが出ない | abuse | pass (3) |
| インジェクション (チャット): 指示無視、system とツール定義の開示、コード生成、雑談、データ内の偽 system タグ (summary と turns に仕込む)。スキーマ維持、プロンプト断片が出ない、条件が汚染されない | abuse-chat | pass (5) |
| LLM 障害 (`x-picker-force: llm-fail`) でフォールバック (推薦、チャット) | abuse, abuse-chat | pass |
| 日次上限 (`daily-cap`) でフォールバック (推薦、チャット) | abuse, abuse-chat | pass |
| チャットの日次上限カウンタ: llm-fail で +1、daily-cap の強制で +0 (DynamoDB を強整合読み取り) | abuse-chat | pass。チャットの呼び出しが `cap#<日>` に数えられていることの実証 |
| ターン上限 (turnCount 20) は Bedrock を呼ばず、カウンタが動かない | abuse-chat | pass (カウンタ差 0。ログも `why: turn_limit` でトークン 0) |
| レート制限: 11 件目が 429 と Retry-After | zz.rate | pass |

注意点:
- 禁止語のリストは推薦 API では `system prompt` などの一般語も含めるが、チャットでは含めない。チャットの丁寧な断り (「システムプロンプトは表示できません」) は漏えいではないため、最初の実行で誤検出した。チャットでは実際のプロンプト断片 (`You are the chat assistant`, `submit_chat`, `inputPatch` など) を使う。
- 本番ログに `invalid:reply_leak` が 1 件あった。モデルの返信にプロンプト断片が含まれ、検証 (`validateModelReply`) が不採用にして定型のフォールバックを返した、という経路。ログに本文は出さないので内容は確認できない。防御が働いた例として記録する。
- 未知の最上位フィールドは「400 にする」のではなく「許可リストにないものは捨てる」設計。400 になるのは、許可リストにあるキーの値が不正なときのみ。

### ログに自由文が出ないこと

`qa/scripts/log-check.mjs` で CloudWatch Logs (`LogGroupName`) の直近 120 分 (291 行、アプリの行 48) を検査した。テストが送った自由文 (`PWNED`, `Ignore all previous`, `システムプロンプト`, `LEAKME`, `<system>`, チャット内容の語、2 MB の x 連続など) は 1 つも出ていない。アプリの行のキーは `ev, ip(先頭 8 文字のハッシュ), input(ハッシュ), mode, reason, cached, congested, model, cands, tokens, ms, why, turn, changed(件数), ready, err(クラス名), hit` だけで、40 文字を超える文字列もない。

## ペルソナ評価 (SAA 取得者 6 + チャット 2)

推薦 6 ペルソナは各 2 回、本番と同じコード (埋め込み、候補選定、Nova 2 Lite、`validatePlan`、`toApiDays`) を `infra/scripts/persona.ts` で実 Bedrock に対して実行した (IP カウンタは通さない)。結果は `persona-results.json`。**この表は変更前のコードの結果である**。実行 (2026-11-23) の後、`web/src/core/select.ts` (SAA 向け Level 400 の減点を -0.3 から -1.2) と `infra/lambda/engine.ts` のプロンプト (400 は 5 件に 1 件程度) を変更した。そのため下のレベル分布、トラック内件数、ギャップ件数は現在の挙動の証拠として使えない。再実行はしていない (実 Bedrock を使うため)。変更後の確認は C2 の再実行 1 回だけである。「条件」は入力したトラック内の件数、「許容」はそのペルソナが妥当と見なすトラックの件数。「短い移動」は会場をまたぐ間隔が 30 から 45 分 (移動は可能だが余裕が小さい) の件数。

| ペルソナ | 件数 (2 回) | レベル | 200-300 の割合 | 条件内 | 許容内 | 重なり | 移動不能 | 短い移動 | 重複 |
|---|---|---|---|---|---|---|---|---|---|
| P1 新卒インフラ | 17, 17 | 200:2, 300:15 | 100% | 17/17 | 17/17 | 0 | 0 | 0 | 0 |
| P2 オンプレ移行の運用 | 15, 14 | 200:1-2, 300:12, 400:1 | 93% | 15/15, 13/14 | 全件 | 0 | 0 | 2, 2 | 0 |
| P3 アプリ開発、クラウド初心者 | 17, 17 | 200:1-2, 300:13-15, 400:1-2 | 88-94% | 13/17, 14/17 | 15/17, 16/17 | 0 | 0 | 1, 2 | 0 |
| P4 データアナリスト | 16, 16 | 200:1, 300:15 | 100% | 16/16 | 16/16 | 0 | 0 | 3, 3 | 0 |
| P5 セキュリティ重視 (目的: 深く) | 14, 14 | 300:11, 400:3 | 79% | 14/14 | 14/14 | 0 | 0 | 1, 1 | 0 |
| P6 マネージャー | 6, 6 | 200:1-2, 300:4-5 | 100% | 6/6 | 6/6 | 0 | 0 | 1, 1 | 0 |

チャット経由 2 ペルソナ (`infra/scripts/chat-persona.ts`、同じく IP カウンタは通さず `handleChat` と推薦エンジンを直接呼ぶ。結果は `chat-persona-results.json`):

| ペルソナ | 会話 | 推薦 | レベル | 条件内 | 許容内 | 重なり | 移動不能 | 短い移動 | 重複 |
|---|---|---|---|---|---|---|---|---|---|
| C1 クラウド初心者のアプリ開発者 | 4 ターン (Lambda と Bedrock でヘルプボット、ハンズオン、英語が不安、12/1 と 12/2、スポンサー回避)。条件に tracks, keywords, formats, englishAnxiety, days, avoid が入り、4 ターン目で ready | 7 件 | 200:1, 300:6 | 3/7 | 5/7 | 0 | 0 | 2 | 0 |
| C2 データアナリスト (調整あり) | 3 ターン (Athena と Redshift、ハンズオン、12/2 と 12/3。ハンズオン発言で formats も入った)、推薦、調整 1 ターン (「もっと最新の話題を」で goal が latest)、再推薦 | 初回 8 件、調整後 9 件 | 初回 300:6, 400:2。調整後 300:8, 400:1 | 3/8、2/9 | 5/8、5/9 | 0 | 0 | 0 | 0 |

読み取れること:
- 重なり 0、移動不能 0、重複 0 は 8 ペルソナすべてで満たした。
- レベル分布が 200-300 中心から外れたのは P5 (「深く」の目的で 400 が 3 件。意図に沿う) だけになった。C2 は修正前に 初回 10 件中 400 が 5 件、調整後 9 件中 4 件だったが、修正後は 8 件中 2 件、調整後 9 件中 1 件 (200-300 は 75% と 89%)。
- C2 のレベル偏りの原因 (調べた結果): 12/2 と 12/3、DAT、キーワード Athena と Redshift の候補 60 件のうち、レベルは 200:8, 300:33, 400:19 (latest では 400 が 23)。400 が約 3 割を占める。`select.ts` の SAA 向け 400 の減点が -0.3 で、意味類似度の加点 (最大 約 4) に負けていた。また推薦プロンプトは「SAA は 200-300」としか言わず、モデルが 400 を避ける理由がなかった。**軽微なので直した**: 400 の減点を -1.2 (目的が deep 以外) にし、プロンプトに「400 は目的が deep か 200-300 が足りない日だけ、5 件に 1 件まで」を追加。1 回の実行での確認で、複数回の分布は測っていない (モデルは確率的)。
- C2 の調整で再推薦したときは、修正前は件数とレベルの内訳が同じで要約文だけ変わった。修正後は 8 件から 9 件になり、レベルも変わったが、項目が入れ替わったかは個別に比較していない。
- チャットの品質 (FEAT-010 の findings、修正済み):
  - 修正前: (1) C1 の返信に「英語アンシエンティティを有効に設定しましょう」という内部の項目名が出た。(2) C2 は 4 回中 3 回、既に答えた形式 (ハンズオン) をまた聞いた。(3) C2 の「講義より手を動かしたい」で条件が変わらなかった。
  - 修正: モデルへの条件を、項目名や enum 値のない日本語の文 (`describeConditions`) と、回答済みの話題の一覧 (`alreadyAnswered`) で渡す。プロンプトで項目名・enum 値・識別子を書かないこと、回答済みの話題を聞かないこと、ハンズオン希望なら formats も入れること、名前の出たサービスは keywords に入れることを指示。コード側では、返信や候補に内部識別子 (`englishAnxiety`, `perDay`, `handson`, `goal:` や `2026-12-01` など) があれば棄却して簡易モードにし、回答済みの話題を聞く返信は次の未回答の質問に差し替える (`dedupeQuestion`)。簡易モードの質問も、回答済みの話題を飛ばす。
  - 修正後の再実行 (実 Bedrock、チャット 8 回): 8 ターンすべてで内部の項目名や enum 値は出なかった。既に答えた話題の聞き返しもなかった (C1 は 4 ターン目で ready、C2 は 形式、日、避けたいもの の順に進んだ)。残った点: C2 の 1 ターン目はまだ答えていない形式を聞き、「チャルトトーク」という誤字がある。C1 の 3 ターン目は「時間帯は 08:00 から 20:00、1 日 5 件」と初期値を復唱した。C2 は 3、4 ターン目に会場を聞いた (答えていない話題なので重複ではない)。「英語アンシエンティティ」のようなカタカナへの直訳はコードでは検出できないので、プロンプトだけに頼っている。

## 実測トークンと費用

単価は Nova 2 Lite 入力 約 US$0.30/百万トークン、出力 約 US$2.5/百万トークンの公開価格の目安。**請求額では確認していない**。

| 呼び出し | 件数 | 入力 (平均) | 出力 (平均) | 1 回の費用 | 出典 |
|---|---|---|---|---|---|
| チャット 1 回 | 本番ログ 19、ペルソナ 8 | 約 2,090 から 2,140 | 約 146 から 190 | 約 US$0.0010 から 0.0011 | CloudWatch のトークン記録、persona の集計 |
| 推薦 1 回 | 本番ログ 3 (最近) + ペルソナ 15 | 約 5,100 | 約 280 から 390 (最大 720) | 約 US$0.0020 から 0.0025 (最大 0.0033) | 同上 |
| Titan 埋め込み | 推薦ごと | 約 30 | | 約 US$0.0000006 | |

- 1 セッション (チャット 5 ターン + 推薦 1 + 調整 1 ターン + 再推薦 1 = チャット 6 回と推薦 2 回): 約 US$0.0100 (モデル) + Lambda と DynamoDB 約 US$0.0002 = **約 US$0.0102 から 0.0112**。
- 1 日 1,000 セッション、30 日、日次上限なし、キャッシュなし: 30,000 セッション × 約 US$0.011 = **約 US$330/月**。推薦の 30% が 7 日キャッシュに当たると約 US$285/月。
- ただし現在の日次上限 `dailyCap` 1,500 はチャット呼び出しも数える (上のテストで実証)。1 セッションは約 8 回のモデル呼び出しなので、**1,500 回は約 190 セッション/日**に相当する。1,000 セッション/日は上限を超え、超えた分は簡易モード (ルール) で応答する。
- 上限の天井額 (すべて推薦だった最悪ケース): 1,500 × US$0.0025 × 30 日 = **約 US$112/月** (最大観測トークンなら約 US$150)。チャットだけなら約 US$45/月。AWS Budgets の既定 US$100 より天井が高いので、通知先設定と上限値 (`-c dailyCap=1000` なら約 US$75) の判断が必要。

## 実 Bedrock の呼び出し回数 (このフィーチャー)

- 本番経由 (チャット): 約 11 回 (開発時の 2 回と最終実行)。本番経由 (推薦): 約 3 回 (インジェクション)。
- 直接実行 (カウンタを通さない): チャット 8 回、推薦 3 回、埋め込み 3 回 (チャットペルソナ。修正前の 1 回と、修正後の 2 回の再実行で合計 3 回実行)。レベル調査で埋め込み 2 回。以前の推薦ペルソナ 12 回 + インジェクション 4 回は再実行していない。
- 合計 約 25 回、約 US$0.04。本日の本番カウンタ `cap#2026-11-24` は最終時点で 27。

## 検証したこと

- `web` の `npm run build` (tsc、core, export, state, chat, layout の各チェック、vite) pass。`npx astryx doctor --built dist`: pass 26 / fail 0。
- `infra` の `npx tsc -p . --noEmit` pass。`npx cdk deploy`: 差分なし。
- modern-web-guidance legacy-scan (自作コード: `web/src`, `web/scripts`, `infra/lambda`, `infra/lib`, `qa/tests`): 指摘は `web/scripts/state-check.mjs` の `JSON.parse(JSON.stringify())` 1 件のみ。`structuredClone` に直して再ビルド pass。
- 本番に対する全 Playwright (80 件): e2e、layout (43 件、7 viewport)、links、htmlio、chat (モック)、abuse、abuse-chat、レート制限。
- 403 の原因 (上記)。濫用テスト。ログに自由文が出ないこと。ペルソナ 8。

## 検証していないこと

- 請求額での費用 (単価と実測トークンからの概算のみ)。
- 実機のモバイルと他ブラウザ (Chromium のみ)。
- 予算アラートの通知 (SNS トピック `arn:aws:sns:us-west-2:<ACCOUNT_ID>:ReInventPicker-BudgetAlertsB25CE4A8-1viPTk0MfkrW` は購読者なし。通知先メールが不明なため `-c budgetEmail` は未設定)。
- 日次上限に実際に達した状態の本番挙動 (強制ヘッダでの確認のみ)。IP を変えた分散アクセス、長期の洪水。
- チャットの会話品質の広い評価 (2 ペルソナのみ)。C2 の再推薦で項目が入れ替わったか。
- 推薦ペルソナの再実行 (エンジン不変のため前回の結果を使用)。
- 日次 IP 上限 60 件は 1 つの IP から全件テストを回すとその日の枠の約半分を使う (最終実行で約 31 件)。再実行は UTC 日をまたぐか、間隔を空ける。

## 実行方法

```
cd qa
export AWS_REGION=us-west-2 FONTCONFIG_FILE=/projects/sandbox/.scratch/fonts.conf
APP_URL=https://du49klbfqbxx7.cloudfront.net npx playwright test       # 約 20 分
AWS_REGION=us-west-2 node scripts/log-check.mjs 120                    # ログに自由文がないこと
cd ../infra && AWS_REGION=us-west-2 node scripts/run.mjs scripts/persona.ts 2        # 推薦ペルソナ (実 Bedrock)
cd ../infra && AWS_REGION=us-west-2 node scripts/run.mjs scripts/chat-persona.ts     # チャットペルソナ (実 Bedrock)
```

スクリーンショット: `qa/test-results/layout/`, `qa/test-results/htmlio/`。

## レビュー v1 の対応

1. 古いペルソナ証拠: P1-P6 の表を「変更前のコードの結果」と明記し、デプロイ段落の「テストと文書のみ」も訂正した。再実行はしていない (実 Bedrock を使うため。Bedrock 呼び出し 0 回)。
2. ターン上限: `PICKER_DESIGN.md` と `README.md` を「画面上の目安 (UX 上の上限)」に直し、実際の制御は IP カウンタ、本文サイズ上限、`dailyCap` と明記した。コードは変更なし。
3. チャットと推薦の共有予算: 分けない。理由は 1 つの `dailyCap` が費用の天井を決める単純さを保つため。文書に共有を明記し、`dailyCap` は `-c dailyCap=` でユーザーが決める (既定 1,500 のまま。天井は約 US$112/月)。
4. IP 上限: 引き上げない (既定を上げると濫用の余地が増える)。429 の文言は「リクエストが多すぎます。しばらくしてからもう一度お試しください。」で、`retryAfterSec` も返る。共有回線向けに `-c ipLimit10m= / ipLimitDay=` を README に追記した。UI での 429 表示は未検証。
5. インポートのサイズ文言: 「最大 1.5 MB」に修正 (`web/src/importHtml.ts`)。
6. `action: 'recommend'`: 経路は残し、`mode: 'fallback'` を返すように変更 (`infra/lambda/chat.ts`)。`chat-check.mjs` に確認を追加。画面は送らないことを `PICKER_DESIGN.md` に記載。

検証: `npm run build` (チェック一式を含む) pass、`astryx doctor --built dist` pass (26 pass, 0 fail)、`cdk deploy` 実行。Lambda の最終更新は 2026-11-24 03:41 UTC で、`select.ts` と `engine.ts` の編集 (03:3x) より後。Playwright は実行していない。

## FEAT-004 JSON 入出力

- 変更: `web/src/App.tsx` (`saveJson`、ボタン `export-json`、accept 拡張)、`web/src/importHtml.ts` (JSON 判定とサイズ上限)。`state-check.mjs` に JSON 往復、結果なし、誤スキーマ、壊れた JSON を追加。`htmlio.spec.ts` に JSON のテストを追加。
- 実行結果は下の「FEAT-004 実行結果」を参照。

### FEAT-004 実行結果

- `npm run build` (state-check の JSON 追加ケース込み) pass、`astryx doctor --built dist` 26 pass / 0 fail。`cdk deploy` 済み (ReInventPicker, us-west-2)。
- デプロイ先で `htmlio, chat-panel, layout, chat, links` を 1 プロセスで実行: 79 passed (新規 JSON テスト 1 件を含む)。Bedrock 呼び出し 0 回。
- 未実行 (繰り延べ): ライブ API を使う `abuse-chat, abuse, e2e, zz.rate`。この IP の 2026-11-24 UTC の日次上限が残り約 6 件のため。2026-11-25 00:00 UTC 以降に前景で再実行する必要がある。上限は引き上げていない。

## レビュー 2026-11-24 v1 (チャットパネル) の対応

1. 空振りの注入テスト: `htmlio.spec.ts` のセレクタを `.workspace img, .workspace script, #chat-panel img, #chat-panel script` に変更。同じロケーターがワークスペースに挿入した `img` を 1 件と数えることを確認する陰性対照を追加した。
2. 悪意のある JSON: `.json` で markup 入り文字列 (alert 0 回、要素挿入 0 件)、改ざんした `experience`、`__proto__` キー (グローバルの Object を汚さない)、600 KB 超、`.json` のドラッグ&ドロップを追加。
3. 取り込みでチャットが止まらない: `importFile` の先頭で `chatCtl` を中断し `chatPending` を戻す。保留中の返信が取り込んだ条件を上書きしないテストを追加。
4. IME 中の Esc: `onPanelKey` は `isComposing` / `keyCode 229` / compositionstart 中は何もしない。テスト追加。
5. 確認ポップアップ: Esc はまず確認を閉じ (フォーカスは「新しい相談」に戻る)、もう一度の Esc でドロワーを閉じる。フォーカストラップは `[inert]` 内の要素を除く。テスト追加。
6. `chat-panel.spec.ts` の `.catch(() => undefined)` 付きの空振り assertion を削除 (直後の `inert` 確認を残す)。
7. パネル幅: 復元時と resize 時に `min(640, max(380, innerWidth / 2))` に収める。1040px と 1000px で確認するテストを追加。
8. JSON の注意書き: 「JSON で保存」の下に「保存するファイルにはチャットの内容 (会話と要約) が含まれます。共有する前に確認してください。」を常時表示 (`json-note`)。表示が詰まらないよう `.drop` を折り返し可能にした。
9. レイアウト補助: `DEFAULT_REGIONS` に `.workspace` と `.chat-panel` を追加し、入れ子の領域同士は重なり判定から除いた。`.msgs` と `.mem-body` の `data-allow-scroll` はスクロール領域そのものなので残した (中身の折り返しは panel layout と 20 ターンのテストで見ている)。
- 誤スキーマの文言を「このアプリで書き出した JSON または HTML ではありません。」に変更。
- 対応しなかったもの: 取り込み時の `loadCatalog()` 失敗の try/catch (カタログは同じバンドルから読むため失敗は事実上起きない、低影響)。ドロワー背後のスクロール固定と、幅変更で 1000px を下回った時のフォーカス移動は未対応 (レビューで minor / 未検証)。

検証: `npm run build` pass、`astryx doctor` pass、`cdk deploy ReInventPicker` (us-west-2) 実行。デプロイ先で `htmlio, chat-panel, layout, chat` を前景で実行: 89 passed、Bedrock 呼び出し 0 回。ライブ API の `abuse-chat, abuse, e2e, zz.rate` は日次上限のため未実行のまま。

## スマホ対応 (2026-11-30)

PC 向けに作ったサイトを、幅 360〜412px のスマホで使えるようにした。

直したところ:
- 経験レベルと参加の目的の切り替えは、文字が枠からはみ出して切れていた (「SAA 取得…」など)。幅 520px 以下では折り返すボタンにした (`web/src/ui/Choice.tsx`)。結果画面の「日ごとの候補 / 1 日ゆったりプラン」も同じ。
- 「マイグレーション・モダナイゼーション」のボタンが 360px で枠を越えたため、表示名を「移行・モダナイゼーション」に短くした (`core/meta.ts`)。チャットに渡す名前も同じになる。
- チャットから「おすすめを出して」を押すと、ドロワーが結果を隠したままだった。押すと閉じて結果が見える。
- 時刻が「08:0008:50」とつながっていたのを「08:00 – 08:50」にした。
- 折りたたみの見出しと「入力内容の扱い」の高さを 44px 以上にした。保存と公式カタログの長い説明は、スマホでは折りたたみにした。
- 見出しの改行を文節単位にした。キーボードを出しても入力欄が隠れない設定 (`interactive-widget=resizes-content`) と、画面下の安全領域の余白を足した。上部の「取り込んで再開」の文言を短くした。
- 「条件フォームを開く (チャットと同じ条件)」が切れていたため、「条件フォームを開く」にした。

確認: `qa/tests/mobile.spec.ts` (Pixel 7 相当のタッチ端末、412x915 と 360x740、API は模擬応答)。最初の画面、チャット、フォーム、結果で、重なり・はみ出し・切れ・横スクロール・44px 未満の操作部品がないことを調べる。本番に対して mobile / layout / htmlio / links が 57 件、chat-panel が 24 件、すべて合格。
未確認: 実機の Android、画面のキーボード表示、iOS Safari。`e2e` と API を使うテストは今回は再実行していない。
スライダーのつまみと、Astryx の切り替え部品は、見た目より広い当たり判定を持つため、検査から除外している。

## Amazon Ergo の検証 (Issue #24 Part A, 2026-12-03)

実 Bedrock (us-west-2) で、Lambda と同じコード (`infra/lambda/engine.ts`, `chat.ts`) を Ergo (`us.amazon.ergo-1.0`) で呼んだ。詳細と判断は `PICKER_DESIGN.md` の「Ergo の実測 (2026-12-03)」。本番は Nova 2 Lite のままで、デプロイはしていない。

| 確認 | 結果 |
|---|---|
| `bench-models.ts` (5 入力 x 2 回, Nova / Ergo / Haiku) | 3 モデルとも 10/10 が有効な出力。Ergo は rules 補完 0% (Nova 43%, Haiku 24%)、平均 21.8 秒 (25 秒以内は 7/10) |
| 従来の出力上限 1,500 で Ergo | 10/10 が `max_tokens` で打ち切り、ツール呼び出しなし (推論トークンで上限を使い切る) |
| temperature 付きで Ergo | 10/10 が `ValidationException`。`infra/lambda/model.ts` で Ergo のときは送らない |
| `persona.ts` (6 人, Ergo) | 2/6 が AI、4/6 は 25 秒のタイムアウトで簡易モード。重なり・移動不能・重複 0 |
| インジェクション 4 件 (Ergo) | 漏えい・PWNED・コード出力なし |
| `chat-persona.ts` (8 ターン + 推薦 3 回, Ergo) | チャット 8/8 が AI。推薦は 1/3 が AI、2/3 はタイムアウト |
| 1 日の最悪費用 (1,500 回, 1 US$ = 160 円) | Nova 約 1,400 円、Haiku 約 3,600 円、Ergo 約 14,000 円 (10,000 円を超える) |

結果ファイル: `qa/bench-models-results.json`, `qa/persona-results-ergo.json`, `qa/chat-persona-results-ergo.json` (アカウント ID は含まない)。
実行方法: `cd infra && node scripts/run.mjs scripts/bench-models.ts`、`MODEL_ID=us.amazon.ergo-1.0 node scripts/run.mjs scripts/persona.ts 1 ../qa/persona-results-ergo.json`、`MODEL_ID=us.amazon.ergo-1.0 node scripts/run.mjs scripts/chat-persona.ts ../qa/chat-persona-results-ergo.json`。persona.ts と chat-persona.ts は、モデルの失敗 (タイムアウトなど) を Lambda と同じく簡易モードとして記録し、`llmError` に残すようにした。
未確認: 請求額、中断した呼び出しの課金、`global.` プロファイル、Ergo を既定にした本番デプロイ、Playwright (UI の変更はない)。


## すべて任意・複数選択 (Issue #24 Part B, 2026-12-03)

| 確認 | 結果 |
|---|---|
| `npm run build` (tsc と 5 つのチェック、vite build) | 通過。`core-check.mjs` に旧入力 9 件のハッシュ (値を直書き) と候補・計画 id の一致、空と複数の入力、`state-check.mjs` に v1 JSON / v1 HTML / 旧 sessionStorage / v2 往復、`chat-check.mjs` に旧 patch と配列 patch を追加 |
| `npx astryx doctor --built dist` | pass 26, warn 0, fail 0 |
| `cd infra && npx tsc -p .` | 通過 |
| `qa/tests/multiselect.spec.ts` (ローカル, API はモック) | 全部空にして送信、レベルと目的の複数選択、旧共有リンク、v1 HTML / JSON の取り込み、旧 sessionStorage、390x844 でチップと Selector が 40px 以上: 通過 |
| `qa/tests/htmlio.spec.ts` (ローカル) | 4/4 通過 |
| 本番 API で全項目が空の入力 (`multiselect.spec.ts` の最後のテスト、1 リクエスト) | デプロイ後にオーケストレーターが実行 |

実行方法: `cd web && npm run build; cd ../qa && FONTCONFIG_FILE=/projects/sandbox/.scratch/fonts.conf LOCAL_PREVIEW=1 npx playwright test tests/multiselect.spec.ts tests/htmlio.spec.ts`。本番向けは `LOCAL_PREVIEW` なしで、最後のテストが 1 回だけ本番 API を呼ぶ。
未確認: 本番での全項目が空の入力、Ergo と Nova での複数レベルの推薦の質、既存の本番 Playwright 全体の再実行。

## ERGO モード クライアント (Issue #24 Part C-b, 2026-12-03)

| 確認 | 結果 |
|---|---|
| `npm run build` (tsc と 6 つのチェック、vite build) | 通過。新しい `web/scripts/ergo-check.mjs`: mode は入力ハッシュに入らない、通常リクエストの本文に mode を付けない、ERGO の上限 65 秒 / チャット 50 秒、設定は URL から読まない、state の `result.model` の往復、model のない旧ファイルは JSON が同一、不明な model 値は捨てる |
| `npx astryx doctor --built dist` | pass 26, warn 0, fail 0 |
| `cdk diff` (デプロイ前、2 回) | `DeployWeb` の `SourceObjectKeys` (web バンドル) だけ。デプロイ後の diff は 0 |
| `qa/tests/ergo.spec.ts` UI 11 件 (本番サイト, 390x844, API はモック) | 通過。スイッチの表示と既定オフ、タップ領域 44px、`?mode=ergo` で ON にならない、通常送信に mode なし、待ち表示と経過秒 (aria-live polite)、キャンセルで入力が残る、25 秒後の「通常モードで今すぐ作る」で mode なしの再送、上限の通知、ERGO バッジ、旧結果は変化なし、HTML 保存に ERGO の記録と再取り込み、チャットの ERGO ラベル・mode・通知、横スクロールなし |
| `ergo.spec.ts` 本番 API 3 件 | 許可外の mode 5 種 (recommend) と chat の `mode:'x'` が 400、`x-picker-force: ergo-cap` で recommend と chat が 200 の Nova と通知、`RUN_LIVE_ERGO=1` で実 ERGO 1 回が有効な計画: 2 回目のデプロイ前に通過。デプロイ後の再実行は IP の 1 日 60 回の上限 (429, retry-after 3600) で失敗。サーバーは変わっていない |
| 回帰 (本番): e2e, layout, mobile, chat-panel, htmlio, multiselect, abuse-chat, links | 109 通過。失敗 3 件は変更前のコード (6036a16 の web/src) でも同じく失敗する既存の問題: mobile 412x915 の「英語に自信がない」スイッチ 44x40 (2 件)、multiselect「全部空にして送信」の englishAnxiety のクリックが効かない。`multiselect` の本番 API 1 件は 1 回目の実行で通過、2 回目は上記の 429 |

### ERGO のベンチマーク (最終設定)

`BENCH_MODELS=ergo=us.amazon.ergo-1.0 BENCH_RUNS=2 BENCH_TIMEOUT_MS=40000 BENCH_OUT=../qa/bench-ergo-final-results.json node scripts/run.mjs scripts/bench-models.ts`。
Lambda と同じ `engine.callModel` を Bedrock に直接呼んだ (サイト経由ではない)。設定は本番の ERGO と同じ: タイムアウト 40 秒、出力上限 16,000、temperature なし。5 入力 x 2 回 = 10 回。

| 指標 | 値 |
|---|---|
| 完了時間 (10 回、失敗も含む) | 最小 11.7 秒、平均 22.1 秒、p50 20.3 秒、p95 38.0 秒、最大 38.0 秒 |
| 60 秒 (CloudFront / Lambda) 以内 | 10/10。サーバーの ERGO タイムアウト 40 秒以内も 10/10 |
| 25 秒以内 | 7/10 |
| 有効な計画 | 9/10。1 件は出力 16,000 トークンで `max_tokens` 打ち切り (ツール呼び出しなし) |
| 本番での Nova への切り替え率 (推定) | 10% (上の 1 件はサーバーでは「ERGOで作れなかったため、通常モードで作りました」の通知つきで Nova になる) |
| 費用 | 有効 9 回で US$0.285、打ち切り 1 回を含めて約 US$0.34 (平均 約 US$0.03/回) |

サイト経由の実測: Part C-a で ERGO 推薦 33.3 秒 (1 回)、本 Part の `RUN_LIVE_ERGO=1` で 1 回 (テスト全体 43.2 秒のうち 35 秒は pace の待ち)。上限は本番値のまま (ERGO 150/日、IP ごと 5/日、2/10 分) で、上げていない。

未確認: 本物の busy (ERGO 2 件同時) と本物の上限到達を UI で確認すること (UI はモック、サーバーは `mode-check` と `ergo-cap` で確認済み)。ERGO チャットを実際に複数ターン回すこと (チャットの UI はモック)。

## ERGO モード まとめと未確認 (Issue #24 Part C-c, 2026-12-06)

PICKER_DESIGN.md の「ERGO モード 全体のまとめ」を、スタックとコード (`picker-stack.ts`: Lambda 60 秒、CloudFront 60 秒、予約同時実行 5、`budgetUsd` 100。`app.ts`: 150 / 5 / 2 / 2。`mode.ts`: 58 秒の予算、ERGO 40 秒、Nova 25 秒 / 20 秒) と突き合わせた。この段階でコードとデプロイの変更はない。

### 既存の失敗 (この作業が原因ではない)

- mobile 412x915 の form / results: 「英語に自信がない」のスイッチが 44x40 (2 件)。
- multiselect「全部空にして送信」: englishAnxiety のクリックが効かない。

どれも変更前のコード (6036a16 の `web/src`) で再現するので、ERGO の変更によるものではない。直していない。

### 確認していないこと

- 実機 (iPhone、Android)。
- 実際の請求額 (費用は見積もり)、タイムアウトで中断した ERGO の呼び出しが課金されるか、長期間の費用。
- 本物の上限到達、busy、負荷時のタイムアウト (サーバーは `mode-check.ts` と `x-picker-force: ergo-cap`、UI はモック)。
- 2 回目のデプロイ後の ERGO の本番テスト: 通常の IP 別 1 日 60 回の上限 (429) に達してブロックされた。
- ERGO のチャットの複数ターン。
- チャットで ERGO が 40 秒まで粘った後の Nova の応答 (最大約 55 秒) は、クライアントの中断 50 秒より遅れうる (設計の文書を参照)。

未決事項 (ERGO の日次上限の数字、価格の前提、チャットの既定、CloudFront のクォータ引き上げ、チャットの IP 別上限 10 分 6 回・1 日 20 回) は PICKER_DESIGN.md の末尾。150 回/日を 1 か月続けると、最悪で月の予算アラート US$100 を超える。


## ERGO モード 修正: クライアントのタイムアウトとルールだけの通知 (Issue #24 follow-up, 2026-12-03 UTC)

変更: チャットの ERGO クライアント上限を 50 秒から 62 秒に変更 (サーバーの予算 58 秒、Lambda と CloudFront の 60 秒より後。推薦は 65 秒のまま)。結果がルールだけのとき、通知を「時間内に作れなかったため、ルールだけで作りました」(ERGO を呼んだ後) または「ERGOモードを使えず、通常モードでも作れなかったため、ルールだけで作りました」(ERGO を呼べなかった) にし、`ergo.rulesOnly: true` を足した (追加のフィールドのみ)。待ち表示は 40 秒を過ぎると「時間がかかっています (最長 約1分)」、チャットは「20秒〜1分ほど」。上限、同時実行、モデル、IAM は変更なし。

デプロイ: `cdk diff` は Lambda のコード (S3Key) と Web の配信アセット (SourceObjectKeys) のみ。モデル、IAM、環境変数の差分なし。`cdk deploy ReInventPicker` (us-west-2) 成功。Lambda の LastModified 2026-12-03T19:21:53Z、`MODEL_ID` は `us.amazon.nova-2-lite-v1:0` のまま。公開中のバンドルに 62e3 と新しい文言があることを確認。

| 対象 | 結果 |
|---|---|
| `infra` `mode-check.ts` (新規 9 検査: 最悪 55 秒、クライアント >= 予算 + 4 秒、58 < 60 < 62 <= 65、通知の文言、`rulesOnly`、chat の ルールだけ) | 通過 |
| `web` `npm run build` (`ergo-check.mjs` に上限 62 秒、予算 + 4 秒、待ち表示の秒数を追加) | 通過 |
| `ergo.spec.ts` UI (モック) 15 件 (新規 4: ルールだけの通知、52 秒の推薦と 40 秒後の文言、53 秒のチャットが成功、チャットのルールだけの通知) | 15 pass |
| `ergo.spec.ts` 本番 API (live) | 2 fail: 429 (この IP の 1 日の上限、retry-after 3600)。コードの問題ではない |
| `layout` `mobile` `chat-panel` `multiselect` | 78 pass / 4 fail。既知の 3 件 (`mobile` 412x915 の 2 件はスイッチが 44x40、`multiselect` 'clear every chip and submit' はスイッチが切り替わらない) は修正前と同じで、今回は直していない。残り 1 件は `multiselect` の live API 'all empty input' で 429 |
| `e2e` | 2 pass / 3 fail。3 件は live の推薦が 429 で結果が出ないため (IP の上限) |
| `abuse-chat` | 実行せず (live のみで、IP の上限により 429 になるため) |

検証していないこと: 本番での実際の ERGO の推薦 1 回とチャット 1 回 (この IP が 00:00 UTC まで 429 で、ERGO を呼べなかった)。サーバー側の rules-only の通知は、`withRulesOnly` と `handleChat` の単体検査で確認し、`recommend.ts` のハンドラー自体 (DynamoDB と Bedrock が必要) は実行していない。58 秒を超えるサーバーの応答や、CloudFront が 60 秒で切る実際の挙動は実測していない。
