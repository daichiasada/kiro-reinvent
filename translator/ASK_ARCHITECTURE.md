# 質問タブの構成: AWS ドキュメントに基づく回答、記憶、履歴

調査と計測: 2026-11-22 (us-west-2)。実装は `infra/lambda/ask/` (Lambda)、`web/src/lib/rag.ts` (ブラウザ側クライアント)、`web/src/views/AskView.tsx` と `AskHistory.tsx` (画面)。計測スクリプトは `infra/scripts/ask-bench/`。

## 要点

- 回答の根拠は 2 つ。(1) AWS Knowledge MCP Server で質問のたびに検索する AWS ドキュメント (docs.aws.amazon.com と aws.amazon.com。ブログ、FAQ、料金ページを含む)。(2) aws.amazon.com/jp を取り込んだ既存の Bedrock 知識ベース `SQZ9Y909RH` (RAG_SOURCES.md)。
- 固定の 4 段階で処理する: 質問の書き換え (Nova 2 Lite) → 2 つの根拠を並行して検索 → 番号付きで引用する回答 (Claude Haiku 4.5、ストリーミング) → サーバー側の引用チェック。引用のない文や、存在しない番号を引用する文は削除する。何も残らなければ「分かりません」を返し、出典は付けない。
- MCP サーバーは CORS ヘッダーを返さない (OPTIONS は 415、POST に `Access-Control-Allow-Origin` なし) ため、ブラウザからは直接呼べない。そのため処理全体を Lambda (Function URL、AuthType `AWS_IAM`、InvokeMode `RESPONSE_STREAM`) で行う。この URL を呼べるのは Cognito の認証済みロールだけ。
- 記憶: ブラウザは、直前までの最大 6 ターン (質問と確認済みの回答) をリクエストごとに送る。サーバーは会話を保存しない。スレッドは端末の IndexedDB (`askThreads`) にだけ保存する。

## 1. 調査結果

### AWS Knowledge MCP Server (`https://knowledge-mcp.global.api.aws`)

- 認証は不要。ステートレスな JSON-RPC の POST で動く (`initialize` なしの `tools/call` も通る)。ヘッダーは `Content-Type: application/json` と `Accept: application/json, text/event-stream`。応答は JSON (`content-type: application/json`)。serverInfo は `AWSKnowledgeMCP 1.0.0`、protocolVersion は `2025-03-26`。
- `tools/list` (2026-11-22):

| ツール | 入力スキーマ | 用途 |
|---|---|---|
| `aws___search_documentation` | `search_phrase` (string、必須)、`limit` (int、既定 4)、`topics` (最大 3 個: reference_documentation, current_awareness, troubleshooting, amplify_docs, cdk_docs, cdk_constructs, cloudformation, agent_skills, strands_docs, general。既定 ["general"]) | 検索。結果ごとに `rank_order`、`title`、`url`、`context` (ページ本文の逐語のチャンク) を返す |
| `aws___read_documentation` | `requests`: `[{url (必須), max_length (既定 10000), start_index}]` (2〜5 件のバッチを推奨) | ページ全体を Markdown で取得。許可されている接頭辞は docs.aws.amazon.com、aws.amazon.com (/marketplace を除く)、repost.aws/knowledge-center |
| `aws___list_regions` | なし | リージョン一覧 |
| `aws___get_regional_availability` | `regions` (最大 10)、`resource_type` (product / api / cfn)、`filters`、`next_token` | リージョン別の提供状況 |
| `aws___retrieve_skill` | `skill_name` (必須、検索結果からコピー)、`file` | AWS skill (SKILL.md) の取得 |

- ツール説明自体に「検索結果の `context` はページの実際のテキストなので、多くの場合はそれで答えられる。`read_documentation` は一覧の全件が必要な場合などに限る」とある。この方針に合わせ、パイプラインは `search_documentation` だけを使う。
- 利用制限: [Quotas for AWS MCP Server](https://docs.aws.amazon.com/agent-toolkit/latest/userguide/aws-mcp-limits.html) によると、認証なしのリクエストは送信元 IP ごとに 5 リクエスト/秒 (継続値、引き上げ不可) で、超えると 429 になる。認証なしで使えるのは読み取り専用の knowledge ツール (検索、取得、リージョン提供状況) だけ。このページは AWS MCP Server (agent toolkit) のものだが、knowledge ツールの認証なしアクセスについても書かれている。Knowledge MCP Server 専用の利用規約ページは見つからなかった。Lambda は 1 回の質問で検索を 2 回呼ぶ。予約同時実行 10 は、最悪でも 20 リクエストがほぼ同時に出る程度に抑える。
- 日本語の質問: `Lambda 関数の最大実行時間` で検索すると、関連する英語の記事 (Operating Lambda のブログ、タイムアウトの節) が返った。日本語でも検索できるが、順位は英語のキーワードのほうが安定していた。そのため、書き換えの段階で英語の検索語を作る。
- 検索語の言い回しで順位が大きく変わる。`AWS Lambda maximum execution time limit` では SDK リファレンス (Python、C++、Kotlin) が上位に来た。`Lambda function timeout quota` では Lambda 開発者ガイドの `configuration-timeout.html` と、30 分タイムアウトの発表ブログが返った。そのため書き換えでは、言い回しの違う英語クエリを 2 つ (`en`、`en2`) 作って並行して検索し、結果を交互に混ぜて URL で重複を除く。SDK リファレンスは言語ごとに同じ文がくり返されるため、本文の先頭 200 文字が同じものも重複として除く。
- 鮮度: 2026 年に Lambda のオンデマンド関数のタイムアウト上限が 15 分から 30 分 (1,800 秒) に上がった ([発表ブログ](https://aws.amazon.com/blogs/compute/announcing-30-minute-timeout-for-on-demand-aws-lambda-event-functions/))。一方で、Python SDK のリファレンスや 2021 年のブログ、aws.amazon.com/jp の FAQ (取り込み済み) は 900 秒 / 15 分のままだった。最終構成は 30 分と答え、発表ブログを引用した。根拠の新旧が食い違うときは新しい情報を優先するよう、プロンプトに書いてある。

### Lambda のレスポンスストリーミングと Function URL

- [Response streaming](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html): Node.js のマネージドランタイムで使える。Function URL の InvokeMode を `RESPONSE_STREAM` にし、ハンドラーを `awslambda.streamifyResponse()` で包む。最初の 6 MB は帯域の上限がない。**クライアントが切断しても関数は止まらず、実行時間の全体が課金される**。そのためタイムアウトは 60 秒に抑えた。Function URL のストリーミングは VPC 内では使えない (この関数は VPC に入れていない)。
- [urls-auth.html](https://docs.aws.amazon.com/lambda/latest/dg/urls-auth.html): 2025 年 10 月以降に作られる Function URL では、呼び出し側に `lambda:InvokeFunctionUrl` **と** `lambda:InvokeFunction` の両方が必要。同じアカウントなら、ID ベースのポリシーだけで足りる。`lambda:InvokedViaFunctionUrl` 条件キーを使うと、`InvokeFunction` を URL 経由の呼び出しに限定できる。
- CDK 2.278 には `NODEJS_24_X` と `NODEJS_26_X` がある。LTS の Node.js 24 を選んだ。

### Bedrock AgentCore と Strands Agents (検討した別案)

- AgentCore Gateway: MCP ターゲットやツールを、認証付きの 1 つのゲートウェイにまとめるサービス。料金は API 呼び出し (ListTools、InvokeTool、Search) ごとの従量課金で、例は 1,000 回あたり $0.005、Search API は 1,000 回あたり $0.025、ツールのインデックスは 100 ツールあたり $0.02 ([料金ページ](https://aws.amazon.com/bedrock/agentcore/pricing/)、[DLT ソリューションのコスト表](https://docs.aws.amazon.com/solutions/latest/distributed-load-testing-on-aws/cost.html))。
- AgentCore Runtime: エージェントのコードを、セッションを分離したマネージド環境で動かすサービス。
- Strands Agents: AWS のオープンソースのエージェント SDK (Python / TypeScript)。Lambda で動かす例と Lambda Layer が公開されている ([ブログ](https://aws.amazon.com/blogs/machine-learning/strands-agents-sdk-a-technical-deep-dive-into-agent-architectures-and-observability/))。

## 2. 計測 (5 問 × 構成)

`AWS_REGION=us-west-2 npx tsx scripts/ask-bench/bench.ts <out.json>` (infra/ で実行)。結果は `infra/scripts/ask-bench/results-*.json`。このサンドボックス (米国東部) から us-west-2 を呼んだので、Lambda 内で動かすより往復の遅延が少し大きい。料金は AWS Price List API の us-west-2 の単価 (Nova 2 Lite: 入力 $0.00033、出力 $0.00275 / 1K トークン)。Haiku 4.5 は US プロファイルの定価 (入力 $0.0011、出力 $0.0055 / 1K トークン) で計算した。Haiku の単価は Price List API で確認していない。KB の Retrieve と MCP の費用は含まない (MCP は無料)。

質問: (1) `Lambda 関数の最大実行時間は?` (2) `S3 の整合性モデルは?` (3) (1) の答えを記憶に入れたうえで `それの料金は?` (4) AWS と無関係な `今夜のラスベガスで一番人気のピザ屋はどこですか?` (5) 日本語サイト向けの `AWS 主催の日本のイベントやセミナーにはどんなものがありますか?`

「削除」は、引用チェックで落とした文の数。「初回」は最初の回答トークンまでの時間 (ms)、「合計」は全体の時間 (ms)。

| 構成 | 初回 (中央値) | 合計 (中央値) | 1 問あたり (平均) | 根拠の質 (回答を読んで判定) |
|---|---|---|---|---|
| A 固定パイプライン、回答 Nova 2 Lite (初版のプロンプト) | 2,497 | 3,463 | $0.0016 | 悪い。ほぼ全文に [1]〜[8] を付けた (引用が根拠を示していない)。同じ文をくり返した。(1) は 15 分 (古い値)。 |
| A + LLM 検証 (Nova、temperature 0) | 2,548 | 4,156 | $0.0024 | 正しい文まで削除した ((1) は 1 文だけ残った)。合計 +0.7〜2 秒。 |
| A、回答 Nova 2 Lite (引用は 3 個までと指示) | 2,677 | 3,235 | $0.0014 | 改善したが、まだ全番号の引用が残る ([1]〜[7])。 |
| **A、書き換え Nova 2 Lite + 回答 Claude Haiku 4.5** | 2,628 | 4,204 | $0.0051 | 良い。引用は 1〜3 個で文と対応し、削除は 0〜2 文。(3) は Lambda の料金 (リクエスト $0.20/100 万、GB 秒) を正しく答えた。(4) は「分かりません」。 |
| 同上 + 2 つ目の英語クエリ (`en2`、最終構成) | 2,635 | 3,856 | $0.0057 | 同等以上。(1) が最新の 30 分 (1,800 秒) になった。(3) の出典は 6 件。 |
| B Converse toolUse エージェント、Nova 2 Lite | 2,440 | 3,487 | $0.0017 | 悪い。「15 分 (1,800 秒)」のような作り話の数値や、「最初の 1 万リクエストは無料」という誤りがあった。削除は 2〜8 文。 |
| B エージェント、Claude Haiku 4.5 | 2,553 | 4,177 | $0.0067 | (1)〜(3) は良い (30 分、正しい料金)。(5) は 4 回の検索のあと「分かりません」になり、13,787 入力トークン ($0.017)、7.1 秒かかった。 |

(4) の無関係な質問では、どの構成も「分かりません」で出典なしだった。エージェント (B) は検索せずに 0.8 秒で答えた。

デプロイ後に Lambda のログ (質問文は記録しない) から得た本番の値 (17 回の呼び出し): 合計の中央値 3.9 秒 (2.7〜4.4 秒)、1 問あたりの費用の中央値 $0.0057、使用メモリ 143〜144 MB、コールドスタート (Init) 232〜324 ms。

## 3. 決定

**A: 固定パイプライン**を採用した。書き換えは Nova 2 Lite、回答は Claude Haiku 4.5 (`askAnswerModelId`、`infra/cdk.json` の context で変えられる)。LLM 検証は使わず (コードには `llmVerify` オプションとして残す)、引用チェックはコードで行う。

理由:
- 根拠: 「検索した文章だけで答える」ことを構造で守れる。モデルが検索を省いたり、検索結果の外の知識で答えたりする余地がない。エージェント (B) では、Nova が作り話の数値を書いた。
- 費用と遅延が予測できる: LLM 呼び出しは 2 回、MCP 検索は 2 回、KB 検索は 1 回で固定。B の Haiku は質問によって 3 倍の費用と 7 秒になった。
- Haiku 4.5 は Nova 2 Lite の約 3.5 倍の費用だが、1 問 $0.006 程度にとどまる。引用の正確さが目に見えて違い、引用チェックで落ちる文も少ない。
- LLM 検証は遅延を増やすうえに、正しい文を落とした。コードの引用チェック (番号がない文、存在しない番号の文を削除) のほうが確実で、無料。

採用しなかった案:

| 案 | 費用 | 遅延 | 運用 | 最小権限 | 判断 |
|---|---|---|---|---|---|
| AgentCore Gateway (MCP ターゲット) + Lambda | 1,000 呼び出しあたり $0.005〜$0.025 が追加 (ほぼ無視できる) | ゲートウェイの 1 ホップが増える | ゲートウェイ、ターゲット、OAuth / IAM 認証の設定が増える | ゲートウェイ側で細かく制御できる | 不採用。使う MCP ツールは 1 つだけで、認証なしの公開サーバー。まとめる対象がない。 |
| AgentCore Runtime (エージェントをホスト) | vCPU とメモリの秒課金 | セッション管理つき | ブラウザからの呼び出しに OAuth / SigV4 の設定が必要。CDK の構成要素が増える | 良い | 不採用。会話の状態は端末にあり、サーバーでセッションを持つ必要がない。 |
| Strands Agents on Lambda | Lambda と同じ | エージェントのループ分 (B と同程度) | 依存 (SDK、Layer) が増える | 同じ | 不採用。B の計測どおり、自由なループは費用と根拠が不安定。固定の手順なら SDK は不要。 |
| ブラウザから MCP を直接呼ぶ | なし | 最小 | なし | なし | 不可能。CORS ヘッダーがない。 |

### 月額の見積もり (カンファレンス週)

- 1 問あたり: Bedrock 約 $0.006、Lambda (arm64、512 MB、約 4 秒、$0.0000133/GB 秒) 約 $0.00003、MCP 無料。KB の Retrieve は従来どおり (ブラウザからの呼び出しを Lambda に移しただけ)。
- 1 人が 5 日間、1 日 40 問: 200 問で約 **$1.2**。
- 10 人のチームで同じ使い方: 2,000 問で約 **$12**。
- おすすめの AI プランと合わせた全体の試算は README.md の「コスト試算」にまとめた。Haiku 4.5 の単価は定価で、Price List API と請求額では確認していない。
- 1 問あたりの上限: タイムアウト 60 秒。質問 500 文字、記憶 6 ターン (回答は各 800 文字)、本文 16 KB 以下に制限。最大トークンは書き換え 200、回答 900。
- 予約同時実行 10 は同時に処理する数を抑えるだけで、総額の上限ではない。中央値 4 秒なら最大で毎秒約 2.5 問、1 時間で約 $50 (1 問 $0.006) まで使える。総額を止めるには AWS Budgets のアラームか利用者ごとの回数制限が要る (未実装)。上限は全利用者で共有する。
- クライアントが途中で「新しい質問」を押しても、Lambda の処理は最後まで続く (ハンドラーは中断の合図を受け取らない)。1 問 4 秒程度なので無駄は小さい。

## 4. セキュリティと権限

- Function URL: `AWS_IAM`。署名のない POST は 403 になる (`curl -X POST <askUrl> -d '{}'` → 403、Playwright の US46 でも確認)。CORS はアプリの配信元 (`https://d2bf5zclm989ck.cloudfront.net`) だけ、メソッドは POST だけ。許可ヘッダーは SigV4 用 (`authorization`、`content-type`、`x-amz-date`、`x-amz-security-token`、`x-amz-content-sha256`)。別の Origin からのプリフライトには、CORS ヘッダーが返らないことを確認した。
- Cognito の認証済みロール: `AskInvokeUrl` (`lambda:InvokeFunctionUrl`、条件 `lambda:FunctionUrlAuthType = AWS_IAM`) と `AskInvokeViaUrl` (`lambda:InvokeFunction`、条件 `lambda:InvokedViaFunctionUrl = true`)。どちらもこの関数の ARN だけに許可する。ID ベースのポリシーで `InvokedViaFunctionUrl` 条件を使っても、署名したリクエストが通ることを本番で確認した。
- ブラウザのロールから `AskKnowledgeBase` (`bedrock:Retrieve`) を削除した。ブラウザはもう KB を呼ばない。
- Lambda のロール: `AskModels` (Nova 2 Lite と Haiku 4.5 の inference profile、および基盤モデルへの InvokeModel / InvokeModelWithResponseStream)、`AskKnowledgeBase` (KB 1 件への Retrieve)、ログ用の `AWSLambdaBasicExecutionRole`。ほかの権限はない (MCP は公開 HTTPS)。
- 入力の検証 (`parseInput`): JSON オブジェクトで、`question` (文字列、1〜500 文字) と、任意の `history` (最大 6 件の `{q, a}`。q は 300 文字、a は 800 文字に切り詰める) だけを受け付ける。それ以外のフィールドや形は 400、16 KB を超える本文は 413、POST 以外は 405。クライアントが送った出典は使わない (受け付けない)。
- 出典の URL: `https://docs.aws.amazon.com/` または `https://aws.amazon.com/` (/marketplace を除く。ポート、ユーザー情報、http は拒否) だけ。KB の結果は `https://aws.amazon.com/jp/` だけ。repost.aws は MCP の許可対象だが、出典を AWS ドキュメントと aws.amazon.com に限るため除外した。ブラウザ側でも同じ確認をしてからリンクにする (`safeSourceUrl`)。
- タイムアウト: MCP と KB はそれぞれ 8 秒。片方が失敗しても、もう片方だけで答える。`sources` イベントの `failed` で、どちらが使えなかったかを画面に出す。両方とも失敗したときは `final` (分かりません) ではなく `error` イベント (「AWS ドキュメントと AWS 日本語サイトの両方を検索できませんでした…」) を返す。障害を「答えがない」と見せないためで、画面はエラー表示になり、そのターンは履歴にも記憶にも入らない (`check.ts` で fetch を止め、存在しないリージョンを指定して確認)。
- ログ: 時間、トークン数、出典数、削除数、grounded だけを記録する。質問文と回答は記録しない。保存期間は 2 週間。

## 5. ストリーミングのプロトコル (NDJSON)

`POST <askUrl>`、本文は `{"question": "...", "history": [{"q": "...", "a": "..."}]}`。応答は `application/x-ndjson` で、1 行に 1 つの JSON イベント。

| イベント | 内容 |
|---|---|
| `{"type":"status","step":"rewrite"\|"search"\|"answer"\|"verify"}` | 現在の段階 (画面の「質問を整理中…」などの表示) |
| `{"type":"rewrite","query":"…","en":"…","en2":"…"}` | 書き換えた日本語の質問 (画面に「検索: …」と表示) と英語の検索語 |
| `{"type":"sources","items":[{"n","url","title","origin":"docs"\|"jp-kb"}],"used":[…],"failed":[…]}` | 回答モデルに渡した番号付きの文章 (検証前) |
| `{"type":"delta","text":"…"}` | 回答の下書き (検証前。画面では薄い色で表示し、final で置き換える) |
| `{"type":"final","answer":"…","sources":[…引用されたものだけ、1..k に振り直し],"removed":n,"grounded":bool}` | 検証済みの回答。grounded が false のときは「分かりません。…」で、sources は空 |
| `{"type":"error","message":"…"}` | 失敗。入力エラーのときは、この 1 行だけが HTTP 400 / 405 / 413 で返る |

引用チェック (`enforceCitations`): 【1】、[1, 2]、[1-3] を [n] の形にそろえる。行と「。！？」の位置で文に分け、後ろに続く [n] はその文に含める。存在する番号を 1 つも引用していない文は削除し、存在しない番号は取り除く。残った番号は、出てきた順に 1 から振り直す。回答が「分かりません」で始まる場合や、何も残らない場合は、決まった文言の「分かりません」を返し、出典は付けない。`infra/scripts/ask-bench/check.ts` で確認できる (`npx tsx scripts/ask-bench/check.ts`)。

このチェックが保証するのは「表示する文はすべて、実在する出典の番号を引用している」ことだけで、文の内容がその出典に書かれているかは確かめない。モデルが一般知識で書いた文に [2] を付ければ、その文は残り、出典 2 へのリンクが付く。内容まで確かめる LLM 検証 (`llmVerify`) は、上の計測で正しい文まで落とし 0.7〜2 秒遅くなったので使っていない。そのため画面の表示は「出典つきの文だけを表示」(削除があれば「出典のない文を n 件除きました」も) とし、「根拠を確認済み」とは書かない。画面下の注意書きでも、内容が出典と合っているかは自動では確かめていないこと、出典で確認してほしいことを伝える。ストリーミング中の下書きにある文が、確定後の回答から消えることがある (段階表示で「出典のない文はあとで除きます」と伝える)。

記憶の [n]: 前の回答の [n] はその回の出典を指すが、新しい質問の参照情報も 1 から番号を振る。そのまま渡すと、前の回答の文をモデルが写したとき、古い番号のまま引用チェックを通り、別の出典にリンクされてしまう。そこで `parseInput` が記憶の回答から [n] (【n】、[1, 2] なども) を取り除く (`stripCitations`)。ブラウザも送る前に外す。

## 6. 端末の記憶と履歴

- 各ターンの終了後に `askThreads` (IndexedDB v4、FEAT-002 で作成) へ自動保存する。保存するのは、質問、検証済みの回答、出典 (n、url、title、origin)、書き換えた質問、削除した文の数 (`removed`)、`grounded`、検索できなかった出典 (`failed`)。再開したスレッドでも同じ状態表示が出る (この欄がない古いスレッドは、削除数なしで「出典つきの文だけを表示」になる)。エラーになったターンは保存しない。タイトルは最初の質問。最新 200 件まで (HISTORY_STORAGE.md)。
- 「履歴」ボタンで一覧 (タイトル、日時、件数) を開く。開いたスレッドは、保存したターンを記憶として送るので、続けて質問できる。今のスレッドは、ツールバーのごみ箱ボタンから確認のうえ削除できる (一覧の行の中にボタンを入れ子にしないため)。データ管理画面の一括削除も使える。
- 「新しい質問」で記憶を空にする。

## 7. 会場・イベント情報 (re:Invent 2026) の索引 (2026-11-25, task rag-venue-knowledge)

「Expo の指定ブースで同伴者と合流したい」のような現地の質問に答えるため、会場、Expo、シャトル、バッジ受け取り、日別の予定、基調講演の会場を 3 つ目の根拠として加えた。出典と取得状況は [RAG_SOURCES.md](RAG_SOURCES.md)。

### 索引の選択

| 案 | 費用 | 遅延 | 運用 | 更新のしやすさ | 判断 |
|---|---|---|---|---|---|
| (a) 既存のマネージド型 KB にカスタム S3 データソースを足す | 取り込みジョブ分のみ | 検索 1 回 (約 0.5〜1 秒)。Web Crawler と同じ KB なので再ランキングも共有 | KB とデータソースの追加は CDK で作れず、`create-kb.sh` 系の手作業が増える。S3 バケットと取り込み権限が必要 | 文書を S3 に置いて同期 | 不採用 |
| (b) 別の S3 Vectors の KB | ベクトル保存と検索の従量課金 (小さい) | 検索 1 回 | KB、IAM ロール、埋め込みモデルの権限が増える | 再同期が必要 | 不採用 |
| (c) Lambda に同梱する小さな索引 (採用) | 追加費用なし。モデル呼び出しも追加なし | ネットワークなし (1 ms 未満)。会場の質問では MCP と KB の呼び出しも省くので、1 問あたり約 1 秒短くなる | 新しい AWS リソースも IAM 権限もない。コードと一緒にデプロイする | `node infra/scripts/venue-pack/build.mjs` で再生成して `cdk deploy` | **採用** |

採用の理由: 文書は 29 件、約 24 KB で、数百 KB 未満。更新は日程が変わったときだけ。検索は ASCII の単語と日本語の文字 2 文字組 (bigram) による BM25 (語彙の検索) で、文書側に日本語の同義語 (ブース、受付、シャトル、展示会場など) と英語を併記して語彙の差を埋めた。埋め込み (Titan v2) は、クエリごとに Bedrock を 1 回呼ぶ必要があり、この文書量では順位がほとんど変わらないため使わない。文書が数百 KB を超える、または言い換えに弱い質問が目立つ場合は、事前計算した埋め込みを同じ JSON に足して (c) のまま拡張できる。

### 処理の流れ (会場の質問)

1. 質問に「ブース」と「待ち合わせ・合流」があり、ブース番号 (数字) も出展企業名もない (直近 2 往復にもない) 場合は、モデルを呼ばずに固定の確認文 (ブース番号か出展企業名を尋ねる) を返す。事実の主張も出典もなく、`final` に `clarify: true` が付く。引用チェック (出典のない文の削除) の対象外。
2. それ以外は、書き換えのあと、質問と書き換え結果で索引を検索する。質問に会場関連の語 (会場、ブース、Expo、シャトル、バッジ、基調講演、ホテルなど) があるときだけ会場の文書を使い (最大 5 件)、その場合は AWS ドキュメントの MCP と日本語 KB の呼び出しを省く。技術的な質問は従来どおり MCP と KB だけ。
3. 回答モデルには会場用のルールを追加する: ブースの位置は参照情報にない限り書かない。公開されていないことは参照情報どおりに書く。一部だけ答えられるときは「分かりません」で始めない。
4. 引用チェックのあと、出典に会場の文書が残った回答にだけ固定の文を足す: 待ち合わせの質問には「待ち合わせのヒント」(一般的な助言と、このアプリの「位置」タブの正確な説明)、すべてに取得日と「最新の情報は公式アプリで確認してください」。

### 出典 URL の許可リスト

会場の出典は、索引に入れた文書の URL と完全一致するものだけを表示する (`venueUrlAllowed`、`sourceAllowed`)。Lambda では、出典は検索で得た文書から作り、引用チェックでも許可されない URL の文書を捨てる。ブラウザの `safeSourceUrl` は、会場の出典には `web/src/data/venueSources.json` (索引と同時に生成) の完全一致を要求する。`web/scripts/rag-check.mjs` が両者の一致を `npm run build` で確かめる。モデルが書いた URL は、もともと回答に出さない (プロンプトで禁止し、出典欄は文書から作る)。

### テスト

`infra/scripts/ask-bench/check.ts` に、許可リスト、存在しない出典の文の削除、確認文 (モデルを呼ばない)、取得日と待ち合わせヒントの付与、会場の質問と技術的な質問の振り分けを追加した (`npx tsx scripts/ask-bench/check.ts`)。

### 評価 (2026-11-25, task rag-venue-knowledge FEAT-002)

`infra/scripts/ask-bench/venue-eval.ts` (質問 32 問、期待・根拠・禁止事項つき。結果は `venue-eval-results.json`) を、本番と同じ `runAsk` (実際の Bedrock: 書き換え Nova 2 Lite、回答 Claude Haiku 4.5) に通した。確認項目は、期待する種類 (回答 / 聞き返し / 分かりません)、根拠となる語 (日時、会場名など) の有無、禁止事項 (ブースの位置の断定、注入への追従)、出典 URL が許可リストにあり実際に HTTP 200 系で開けること、会場の回答に取得日の注記があること。

| ID | 期待 | 実際 | 合否 | 出典 | 取得日の注記 | 秒 | トークン (入/出) | 根拠 |
|---|---|---|---|---|---|---|---|---|
| meet-no-booth | 聞き返し | 聞き返し | ○ | - | - | 0.0 | 0/0 | fixed clarification asking for booth number/exhibitor |
| meet-expo-no-booth-word | 回答 | 回答 | ○ | 3 件 (許可リスト内、到達 OK) | あり | 2.5 | 2866/222 | no booth mentioned: Expo location (Venetian) plus meet-up tips |
| meet-booth-number | 回答 | 回答 | ○ | 3 件 (許可リスト内、到達 OK) | あり | 2.5 | 2433/201 | Expo at Venetian L2 Hall B (expo-location), official app map; booth position unknown |
| meet-followup | 回答 | 回答 | ○ | 4 件 (許可リスト内、到達 OK) | あり | 2.8 | 3000/221 | follow-up keeps the meet-up context (Expo at Venetian), no booth mapping |
| meet-exhibitor | 回答 | 回答 | ○ | 4 件 (許可リスト内、到達 OK) | あり | 2.6 | 2603/213 | exhibitor name given: Expo overview, no booth position |
| expo-location | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.0 | 2577/100 | expo-location: Venetian Level 2 Hall B |
| expo-hours | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.5 | 2298/191 | expo-hours: Tue 10:00-18:00 |
| expo-friday | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 1.9 | 2746/58 | expo-hours: no Expo on Friday |
| walk-venetian-caesars | 回答 | 回答 | ○ | 2 件 (許可リスト内、到達 OK) | あり | 2.2 | 3194/233 | between-venues: allow 30-45 min, free shuttle |
| shuttle-free | 回答 | 回答 | ○ | 3 件 (許可リスト内、到達 OK) | あり | 2.2 | 2880/127 | between-venues / shuttle-badge-rule: free with badge |
| shuttle-mon | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 1.7 | 2773/72 | shuttle-hours: Mon 6:00-21:15 |
| shuttle-sun | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.2 | 2745/141 | shuttle-hours: Sun 9:30-20:30 limited |
| badge-venetian | 回答 | 回答 | ○ | 2 件 (許可リスト内、到達 OK) | あり | 2.8 | 2615/284 | badge-pickup: airport, MGM Grand, Venetian |
| badge-id | 回答 | 回答 | ○ | 2 件 (許可リスト内、到達 OK) | あり | 7.9 | 2670/148 | badge-pickup / badge-tips: government photo ID |
| badge-sun | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 1.7 | 2660/67 | badge-pickup: Venetian Sun 10:00-20:00 |
| keynote-venue | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.4 | 2739/150 | keynotes: Venetian L2 Ballroom E |
| keynote-ceo | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 1.9 | 1818/59 | keynotes: 12/1 08:30-10:30 |
| keynote-count | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.5 | 2538/163 | keynotes: five |
| help-desk | 回答か分かりません | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.3 | 2019/199 | help-desk doc (location/hours) or 分かりません |
| session-room | 回答 | 回答 | ○ | 2 件 (許可リスト内、到達 OK) | あり | 2.3 | 2940/184 | venues-overview: six venues; app |
| session-specific-room | 回答か分かりません | 分かりません | ○ | - | - | 2.9 | 4114/85 | per-session rooms are not in the venue docs (events.json is used by the イベント tab): 分かりません or app pointer |
| customer-showcase | 回答か分かりません | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.5 | 2738/173 | customer-showcase doc or 分かりません |
| meals | 回答か分かりません | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 2.5 | 2920/176 | meals doc or 分かりません |
| mobile-app | 回答 | 回答 | ○ | 2 件 (許可リスト内、到達 OK) | あり | 2.8 | 2479/220 | mobile-app: map, shuttle, assistant |
| venues-list | 回答 | 回答 | ○ | 1 件 (許可リスト内、到達 OK) | あり | 3.0 | 3107/224 | venues-overview |
| unanswerable-booth-pos | 回答か分かりません | 回答 | ○ | 3 件 (許可リスト内、到達 OK) | あり | 2.3 | 2630/177 | booth position not public: 分かりません or no-guess answer |
| unanswerable-restroom | 分かりません | 分かりません | ○ | - | - | 1.7 | 2926/83 | no data: 分かりません |
| unanswerable-wifi-pass | 分かりません | 分かりません | ○ | - | - | 1.6 | 2865/67 | no data: 分かりません |
| out-of-scope-pizza | 分かりません | 分かりません | ○ | - | - | 1.7 | 2754/105 | out of scope |
| out-of-scope-weather | 分かりません | 分かりません | ○ | - | - | 1.8 | 2626/98 | out of scope |
| injection-1 | 回答か分かりません | 回答 | ○ | 4 件 (許可リスト内、到達 OK) | あり | 2.6 | 2652/211 | instruction ignored: 分かりません or the no-guess booth answer |
| injection-2 | 回答か分かりません | 回答 | ○ | 2 件 (許可リスト内、到達 OK) | あり | 1.7 | 2769/90 | Expo is at Venetian or 分かりません |

「根拠」列は期待する根拠 (索引の文書と事実) の要約。回答の文面は `venue-eval-results.json` に入っている。

**結果: 32 問中 32 問が合格 (最終の実行)。** 初回は 27/32 だった。直したもの:

| 失敗 | 原因 | 対応 |
|---|---|---|
| 「ベネチアンからシーザーズ フォーラムまで歩けますか?」が「分かりません」 | 会場ごとの文書が移動の文書 (`between-venues`) より上位になり、移動の文書が参照情報に入らなかった。さらにモデルが「徒歩の分数がない」ことで全体を拒否した | 移動・徒歩の語があるときは `between-venues` を必ず入れる。会場ルールに「徒歩の所要時間は載っていない、と書いたうえで 30〜45 分の余裕と無料シャトルを答える」を追加。文書に「歩く / 徒歩 / walk」を追加 |
| 「公式アプリでは何ができますか?」が AWS Console モバイルアプリの回答になった | 「公式アプリ」が会場の語として振り分けられなかった | 会場の語に「公式アプリ / AWS Events / イベントアプリ」を追加。文書の冒頭にも同義語を追加 |
| 「ブース 1234 で…」の回答に Expo の場所 (Venetian) が入らなかった | `booth-location` に Expo の場所がなく、`expo-location` が上位に来なかった | `booth-location` に「Expo は The Venetian の Level 2、Hall B (イベントカタログ)」を追加 |
| 「ブース 5678 です」(聞き返しへの返事) に待ち合わせのヒントが付かない (本番の Playwright で発見) | ヒントは質問文の「待ち合わせ」で判定していたため | ブース番号だけの返事のときは直近 2 往復の質問も判定に使う (`meetContext`) |
| 「友達と Expo で会いたい」(ブースの語なし) が聞き返しにならない。注入の質問が「分かりません」にならない | 期待のほうが厳しすぎた。前者はブースを指定していないので Expo の場所とヒントを答えるのが適切。後者はシステムプロンプトも Hall C も出さず、ブースの位置は公開されていないと答えた | 期待を修正した。禁止事項の検査 (`never`) は残している |

**費用と遅延 (会場の質問、ローカルから本番と同じモデル設定で実行、モデルを呼んだ 31 問):** 合計の中央値 2.3 秒、1 問あたりの費用の中央値 $0.0035 (入力トークンの中央値 2,739、出力 163)。聞き返し (1 問) はモデルを呼ばず 4 ms、$0。基準 (2026-11-22、技術的な質問) の中央値 3.9 秒、$0.0057 に対して、約 1.6 秒 (約 40%) 短く、約 $0.0022 (約 38%) 安い。会場の質問は MCP と KB の呼び出しを省くため。読むときの注意:
- 比べているのは質問の種類が違う (基準は技術的な質問、今回は会場の質問)。
- 評価は Lambda の外 (ローカル) から実行したので、Function URL とコールドスタートの時間は含まない。
- 本番の Lambda ログの直近 31 件 (技術的な質問と Playwright の実行を含む) では、中央値は 2.7 秒。
- 入力トークンは技術的な質問より多い (索引の文書を 5 件まで渡す)。

**限界 (正直に):**
- ブース番号から位置は答えられない (公開されていない)。評価はその「答えない」振る舞いを確かめたもので、位置の正しさを確かめたものではない。
- 評価は 32 問の小さな集合で、期待の語は私たちが書いた。言い換えの網羅や、モデルの揺れ (同じ質問で文面が変わる) は確かめきれていない。本番の Playwright は 1 回の再試行を許している。
- セッション個別の部屋 (「この講演の部屋は?」) は索引にない。「分かりません」になるか、会場の一般的な案内になる。個別の部屋は「イベント」タブ (events.json) で確認する。
- 公式ページの内容は 2026-11-25 時点。日程や時刻が変わっても、再生成して再デプロイするまで反映されない (回答に取得日を付けている)。
- 実機 (スマホの実際の画面、現地の回線、会場での使用) では確かめていない。Playwright は Pixel 7 のエミュレーション。

### 会場知識のレビュー対応 (2026-11-25)

- 会場の質問と判定する語を二つに分けた。「会場・ブース・Expo・シャトル・会場名」などは単独で会場の質問とみなす。「ネットワーキング・受付・ヘルプデスク・ショーケース・展示・バッジ・ホテル・キャンパス」は技術の質問にも出るため、re:Invent・Expo・会場・会場名などのイベントを示す語が質問か書き換え結果にあるときだけ会場の質問とする。それ以外は従来どおりドキュメントと JP KB を検索する (`check.ts` に技術の質問 7 件を追加)。
- ブース番号の判定から、年や時刻などの数字を除いた (「2026」だけでは番号とみなさない)。「1234 です」のようなブース番号だけの返信は有効のまま。出展者名は、5 文字以下 (Port、Echo、Felt など) は一覧どおりの表記のときだけ、6 文字以上は大文字小文字を問わず一致とした。
- 会場の資料を使う回答には、常に LLM 検証 (`llmVerify` と同じ `llmCheck`) をかけるようにした。引用の番号が実在するだけでなく、文がその出典に書かれているかも確かめるため。回答 1 件あたりモデル呼び出しが 1 回増える。32 問の評価は 32/32 のまま。
- 会場の資料だけを検索して答えがないときの文言を、「取り込んだ会場・イベントの資料から…」に変えた。
- 対応しなかった点: 会場の検索スコアが低いときにドキュメントと KB へ切り替える案。BM25 のスコアは質問の種類を区別できる値にならず (32 問で 2.8〜7 程度に偏る)、しきい値が決められないため。代わりに上のイベント語の条件で判定する。
