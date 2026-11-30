# 「質問」タブの知識ベース (RAG) の出典と範囲

「質問」タブの根拠は 3 つある (3 つ目は末尾の「re:Invent 2026 の会場・イベント情報」)。全体の構成、計測、判断は [ASK_ARCHITECTURE.md](ASK_ARCHITECTURE.md) にある。

| 出典 | 中身 | 鮮度 | 画面の表示 |
|---|---|---|---|
| AWS Knowledge MCP Server (`https://knowledge-mcp.global.api.aws`、ツール `aws___search_documentation`) | docs.aws.amazon.com と aws.amazon.com (ブログ、FAQ、料金ページ) の英語ページ。AWS が運用する公開の MCP サーバーで、認証はない。送信元 IP ごとに 5 リクエスト/秒の制限がある | 質問のたびに検索するので最新 | AWS ドキュメント |
| Bedrock 知識ベース `SQZ9Y909RH` (この文書の残りの部分) | aws.amazon.com/jp の日本語ページ 161 件 | 取り込み日 (下記) の時点 | AWS 日本語サイト |

## 回答の根拠のルール (2026-11-22 から)

- 回答モデル (Claude Haiku 4.5) には、両方の出典から得た番号付きの文章だけを渡す。すべての文の末尾に [番号] を付けるよう指示する。
- Lambda は、番号のない文と、存在しない番号を引用する文を削除する。回答と出典リストには、引用された出典だけを残す。何も残らない場合や、モデルが「分かりません」で答えた場合は、「分かりません。…」を返し、出典は付けない。
- 出典は `https://docs.aws.amazon.com/` と `https://aws.amazon.com/` (/marketplace を除く) だけ。知識ベースの結果は `https://aws.amazon.com/jp/` だけ。それ以外の URL は捨てる。
- 根拠どうしで値が違う場合は新しい情報を優先し、違いがあることも引用付きで書くよう指示する。例: Lambda のタイムアウト上限は、日本語サイトの FAQ では 15 分、2026 年の発表ブログでは 30 分。
- 会話の記憶 (直前のターン) は質問の意図を理解するためだけに使い、根拠にはしない。

個人利用 (チーム内でログインして見る用途) のため、AWS 日本語サイトの一部を Amazon Bedrock の Web Crawler で取り込んだ。再配布や公開はしないこと。著作権は AWS に帰属する。

取り込み日: 2026-11-22 (リージョン us-west-2、知識ベース ID `SQZ9Y909RH`、データソース ID `DUFFX3AY25`)

## 取り込み結果

| 項目 | 値 |
|---|---|
| 取り込みジョブ | `BBKG2HOQG0` COMPLETE |
| スキャンしたページ | 212 |
| インデックスされたドキュメント | 161 |
| スキップ | 51 (robots.txt で禁止、除外パターン、取得できなかったページ) |
| 失敗 | 0 |
| 所要時間 | 約 12 分 |

## 取り込み範囲

起点 (seed) は次の 10 か所のみ。いずれも `https://aws.amazon.com/jp/` 配下で、「同じホストかつ最初の URL パス以下」(`PATH_SPECIFIC`) のリンクだけをたどる。

`/jp/events/`、`/jp/new/`、`/jp/about-aws/`、`/jp/ai/`、`/jp/bedrock/`、`/jp/sagemaker/`、`/jp/q/`、`/jp/ec2/`、`/jp/s3/`、`/jp/lambda/`

| 設定 | 値 | 理由 |
|---|---|---|
| crawlDepth | 3 | 製品トップから料金・機能ページまで届く深さ |
| maxLinksPerUrl | 40 | 1 ページから広がる数の上限 |
| maxCrawledUrlsPerMinute | 120 | サイトに負荷をかけない速度 |
| crawlAttachments | false | PDF などの添付は取り込まない |
| 除外パターン | `/jp/pm/`、`/blogs/`、`/case-studies/`、`/tag(s)/`、2024 年以前の What's New、確認ページ | robots.txt の Disallow と、質問の対象外の内容 |

マネージド型のコネクタには `maxPages` がない。ページ数の上限は「seed 10 か所 × パスの範囲 × 深さ 3 × 1 ページ 40 リンク」で決まる。実際は 212 ページで止まった。無制限の取り込みではない。

設定ファイルは `infra/scripts/web-datasource.json`、作成手順は `infra/scripts/create-kb.sh`。

## robots.txt と利用規約の確認 (2026-11-22)

- [aws.amazon.com/robots.txt](https://aws.amazon.com/robots.txt) は、`/jp/` 配下では `/jp/pm/` だけを禁止している。そのほかに blogs、case-studies、古い What's New、tag を禁止している。サイトマップは `https://aws.amazon.com/sitemaps/index/`。
- Bedrock の Web Crawler は robots.txt に従う (RFC 9309)。クローラーの設定や認証、bot 対策の回避は行っていない。
- [AWS Site Terms](https://aws.amazon.com/terms/) には「data mining, robots, or similar data gathering and extraction tools」を使ったコンテンツの利用をライセンスに含めない、という記述がある。そのため、判断は次のとおりにした。AWS 公式のマネージドサービス (Web Crawler) が robots.txt に従って小範囲だけを取得する。結果はログインしたチーム内の個人利用にとどめ、回答には出典 URL を付けて元ページへ誘導する。規約上のリスクが残るため、利用範囲を広げる前に再確認すること。
- Bedrock Web Crawler のドキュメント: [Web Crawler (マネージド型)](https://docs.aws.amazon.com/bedrock/latest/userguide/kb-managed-ds-webcrawler.html)、[Web Crawler (従来型)](https://docs.aws.amazon.com/bedrock/latest/userguide/webcrawl-data-source-connector.html)。従来型の知識ベースでは、2026-09-30 以降は Web Crawler コネクタを新規作成できない。

## 構成の選択

| 案 | 判断 |
|---|---|
| (a) マネージド型の知識ベース + Web Crawler | **採用**。ベクトルストアを自分で運用せず、OpenSearch Serverless のような常時課金がない。埋め込みと再ランキングはサービス側のモデル。 |
| (b) S3 Vectors + 自前で取得した Markdown を S3 に置く | 不採用。(a) が使えたため。自前の取得処理とメンテナンスが増える。 |
| (c) OpenSearch Serverless (従来型 Web Crawler) | 不採用。最小構成でも常時課金が大きい。 |

CloudFormation / CDK ではマネージド型の Web Crawler を作れないため、知識ベースは `create-kb.sh` で作る。ID は `infra/cdk.json` の context (`knowledgeBaseId`、`knowledgeBaseCrawledAt`) で CDK に渡す。

検索は `Retrieve` (managedSearchConfiguration、再ランキング MANAGED、4 件) で行う。2026-11-22 (task bedrock-reco-history-grounded-ask FEAT-003) から、呼び出し元はブラウザではなく ask Lambda (`infra/lambda/ask/`) になった。`bedrock:Retrieve` は Lambda のロールにだけ、知識ベース 1 件の ARN で許可している。ブラウザのロールからは削除した。

## 判断メモ

- 検索スコアは、無関係な質問 (ピザ屋) でも関連する質問と同程度になり、しきい値で区別できなかった。そのため「分かりません」の判定はモデルに任せ、プロンプトで先頭の語を指定した。回答が「分かりません」で始まる場合は出典リンクを出さない。
- イベント情報は `/jp/events/` 配下の取り込みが少なく、re:Invent の日程などの質問には答えられないことが多い。会場の日程は別機能 (イベント) で扱う。
- 最初の知識ベースを、環境変数 `AWS_REGION=us-east-1` の影響で us-east-1 に誤って作ったため削除し、us-west-2 に作り直した。スクリプトは `KB_REGION` (既定 us-west-2) を使うよう修正済み。

## コストの特徴

マネージド型のため常時課金のベクトルストアはない。主な費用は取り込み時のインデックス作成 (212 ページ程度) と、質問ごとの検索およびモデルの呼び出し (1 問約 $0.006。ASK_ARCHITECTURE.md)。同期は手動 (スケジュールなし) なので、再取り込みしない限り追加費用は出ない。止める場合は README の手順で知識ベースと IAM ロールを削除する。

## 再取り込み

```bash
aws bedrock-agent start-ingestion-job --region us-west-2 --knowledge-base-id SQZ9Y909RH --data-source-id DUFFX3AY25
```

取り込み後、`infra/cdk.json` の `knowledgeBaseCrawledAt` を更新して `cdk deploy` する。

## re:Invent 2026 の会場・イベント情報 (2026-11-25 から)

Lambda に同梱した小さな索引 (29 文書、`infra/lambda/ask/venue-index.json`)。画面の表示は「re:Invent 会場情報」で、出典の題名に取得日 (2026-11-25) を付ける。索引の選択理由は [ASK_ARCHITECTURE.md](ASK_ARCHITECTURE.md) の 7 章。

### 取得した公式ページ (2026-11-25、ログインなし)

| 出典 | 使った事実 |
|---|---|
| [Know before you go](https://aws.amazon.com/events/reinvent/know-before-you-go/) | 会場間 30〜45 分、バッジ受け取り、シャトルとモノレール、Content Hub、持ち物 |
| [Agenda](https://aws.amazon.com/events/reinvent/agenda/) | 日別のバッジ受け取り、ヘルプデスク、シャトル、Expo、Customer Showcase、レセプションの時間と場所 |
| [Keynotes](https://aws.amazon.com/events/reinvent/sessions/keynotes/) | 基調講演 5 本の日時 |
| [Expo](https://aws.amazon.com/events/reinvent/experiences/expo/) | Expo の開場日、ゾーン、出展者数 |
| [Customer Showcase](https://aws.amazon.com/events/reinvent/customer-showcase/) | Showcase の内容 |
| [Mobile app](https://aws.amazon.com/events/reinvent/mobile-app/) | 公式アプリの屋内マップ、道案内、シャトル時刻、AI アシスタント |
| [FAQs](https://aws.amazon.com/events/reinvent/faqs/) | シャトルの条件、食事、問い合わせ先 |
| [Venues & hotels](https://registration.awsevents.com/flow/awsevents/reinvent2026/venueshotel/page/venuehotel) | 会場 6 か所、プログラム専用会場、宿泊専用ホテルにシャトルがないこと |
| [Event catalog](https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog) | 部屋 (階、ホール) は同梱の `events.json` (EVENT_SOURCES.md) から生成 |
| [Sponsors](https://registration.awsevents.com/flow/awsevents/reinvent2026/sponsorcatalog/page/sponsors) | 出展企業の名前 (434 社、「Show more」を 1 回押して表示)。ブース番号はない |

robots.txt: `aws.amazon.com` は `/events/reinvent/` を禁止していない。`registration.awsevents.com` は robots.txt を提供していない (JSON のエラーを返す)。1.5 秒以上の間隔で、公開ページをブラウザで開いてテキストを読んだだけ (ログイン、認証や bot 対策の回避なし)。文は自分の言葉で要約し、原文は転載していない。個人利用の範囲、規約上のリスクは上の「robots.txt と利用規約の確認」と同じ。

### ブース番号と位置の対応は公開されているか: いいえ (2026-11-25 時点)

- スポンサー一覧 (434 社) に載るのは企業名、階級、紹介文だけ。ブース番号は 1 件もない (「booth」を含むのは Ring の紹介文 1 件のみ)。
- Expo、会場、アジェンダ、FAQ、アプリのページにも、ブース番号とホール内の位置の対応表や配置図はない。
- キャンパスマップの PDF (会場とホテルの配置) は会場単位で、Expo 内の配置図ではない。
- したがってアプリは個々のブースの場所を答えない。Expo は The Venetian の Level 2 / Hall B (イベントカタログ)、ゾーン名、公式アプリのマップを案内する。公式アプリの中にブースの地図があるかは、ログインが必要なため確認していない。

### 取り込めなかった / 使わなかったもの

- 公式アプリの内容 (ログインが必要)。
- 会場の PDF (Venetian、Wynn、Encore のキャパシティ表、キャンパスマップ) は画像中心のため、文書にはしていない。部屋の情報は `events.json` を使った。
- Caesars Forum と Caesars Palace の公式フロア図 (FLOORMAP_SOURCES.md のとおり取得を拒否される)。
- 個別セッションの説明と講演者、出展者ごとの紹介文 (索引には出展者名だけを入れ、ブース確認の判定に使う)。

### 再生成

```bash
cd infra
node scripts/venue-pack/build.mjs [--sponsors <スポンサーページのテキスト>] [--retrieved YYYY-MM-DD]
cd ../web && npm run build && cd ../infra && npx cdk deploy --require-approval never
```

文書 (`infra/knowledge/venue/docs/*.md`、front matter: title、url、retrieved、venue、kind)、`infra/lambda/ask/venue-index.json`、`web/src/data/venueSources.json` が作られる。文は `build.mjs` に直接書いてあるので、日程が変わったらそこを直してから再生成する。

### 評価と限界 (2026-11-25、FEAT-002)

32 問の評価 (`infra/scripts/ask-bench/venue-eval.ts`、結果の表と直した失敗は [ASK_ARCHITECTURE.md](ASK_ARCHITECTURE.md) の「評価」) で、会場の回答の出典 URL はすべて許可リスト内で、HTTP で開けることを確かめた。限界:

- ブース番号から位置は答えない (公開されていない)。答えなければならない質問への評価は「決めつけない」ことの確認で、位置の正しさの確認ではない。
- 個別のセッションの部屋は索引にない (「イベント」タブで確認する)。
- 内容は 2026-11-25 時点の公式ページの要約。日程の変更は再生成と再デプロイまで反映されない。
- 公式アプリの中の情報 (ブースの地図があるか) は、ログインが必要で確認していない。
- 実機では確かめていない。
