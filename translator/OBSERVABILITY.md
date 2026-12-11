# CloudWatch Omni による可観測性 (Issue #44)

re:Translate と re:Invent セッションピッカーに、既存のログ・アラームを置き換えずに CloudWatch の SLO・ダッシュボード・アラームを追加した記録です。対象は re:Invent 2026 の CloudWatch Omni 発表 ([What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/cloudwatch-omni-agent-observability-v2/)) です。

実装は独立した CDK アプリ `infra/bin/observability.ts` とスタック `infra/lib/observability-stack.ts` (スタック ID `ReInventObservability`) です。`ReInventTranslator` / `ReInventPicker` / `ReInventCostAlerts` とそのリソースは変更していません。Lambda の関数名と SNS トピック ARN はアカウント固有なので、CDK コンテキストで渡し、ソースには書いていません。

## 採用したもの / しなかったもの

| 発表の機能 | 判断 | 理由 |
|---|---|---|
| SLO (Application Signals ServiceLevelObjective) | 採用 | Lambda Function URL の CloudWatch メトリクス (`UrlRequestCount` / `Url5xxCount`) の metric math で可用性を計算する period-based SLO にすれば、Application Signals の計装や OpenTelemetry を入れずに使える。自然に採用できる部分はこれ。 |
| agent experiments | 不採用 | エージェントの OpenTelemetry スパンが前提。この 2 アプリはブラウザまたは Lambda から Bedrock を直接呼んでおり、エージェントスパンは存在しない。計装のためだけにアーキテクチャを変えるのは不自然。 |
| agent cost (preview) | 不採用 | agent experiments と同じく、CloudWatch に届くエージェントの OTel スパンからモデル呼び出しを agent / model / session / 属性別に集計する機能。スパンが無いので費用は出ない。Bedrock の費用自体は Issue #43 の Budgets / 異常検知と、下のダッシュボードのトークン数で見えるようにした。 |

追加で、Lambda `Errors` のアラーム 3 件と CloudWatch ダッシュボード `ReInvent-Apps` を同じスタックに置いています。既存のアラームやロググループは置き換えていません。新しいロググループ、OTel 計装、有料の Application Signals 機能は使っていません。

## SLO の定義 (最終形)

2 件とも period-based SLI、目標 99%、ローリング 7 日、バーンレートの look-back は 60 分と 360 分です。

| SLO 名 | 対象 | SLI (5 分ごとの期間) | 目標 |
|---|---|---|---|
| `ReInventPicker-api-availability` | セッションピッカー Recommend の Function URL | `100 * (UrlRequestCount - Url5xxCount) / UrlRequestCount` が 99 以上なら良い期間 | 7 日間の良い期間が 99% 以上 |
| `ReInventTranslator-ask-availability` | re:Translate 質問 (AskFn) の Function URL | 同上 | 同上 |

- メトリクスは `AWS/Lambda`、`FunctionName` 次元のみ (`Resource` 次元は使わない)。
- 実装は `Sli.SliMetric.MetricDataQueries` だけを使い、`total` (UrlRequestCount, Sum)、`errors` (Url5xxCount, Sum)、`availability` (Expression, ReturnData) の 3 クエリです。式は `IF(total > 0, 100*(total-errors)/total, 100)` で、リクエストが無い期間は良い期間にしています。
- `Url5xxCount` が 1 度も出ていない関数でも、デプロイ前の `get-metric-data` で式が 100 を返すことを確認しました。存在しないメトリクス名を混ぜた確認でも同じ結果でした。
- 当初 `SliMetric` に `PeriodSeconds` と `Statistic` も入れていましたが、CloudFormation のリソースハンドラが「MetricDataQueries 以外の SliMetric のプロパティを入れてはいけない」と拒否しました。最終形は `MetricDataQueries` のみで、期間と統計は各 `MetricStat` (300 秒、Sum) に持たせています。
- フォールバックの request-based SLI (`TotalRequestCountMetric` = UrlRequestCount、`MonitoredRequestCountMetric` = Url5xxCount) と latency SLO は、この形で作成に成功したため使っていません。
- 5xx が 1 件も無い期間が続くあいだ、SLO の評価値は高く出ます。実際のエラーバジェット消費は、トラフィックと 5xx があって初めて意味を持ちます。

## ダッシュボード `ReInvent-Apps`

スタック内の `aws_cloudwatch.Dashboard` として JSON を持っています。ウィジェットは次のとおりです。

1. テキスト: 2 アプリの説明、SLO コンソールへのリンク、採用/不採用の要約、アラームの説明、SLO ウィジェットを載せない理由。
2. Bedrock `InputTokenCount` / `OutputTokenCount` (モデル別): `SEARCH('{AWS/Bedrock,ModelId} MetricName="..."', 'Sum', 300)`。
3. Bedrock `Invocations` (モデル別): 同じく SEARCH。
4. Lambda `Duration` p95 (4 関数): Recommend、AskFn、ShareSyncFn、ShareFn。
5. Lambda `Errors` Sum (同じ 4 関数)。

SLO / エラーバジェットのウィジェットは載せていません。`aws cloudwatch list-metrics --namespace AWS/ApplicationSignals` で SLO に対応する安定した CloudWatch メトリクスが無いことを確認したためです。SLO の状態は SLO コンソールで見ます。

## アラーム

| アラーム名 | 条件 | 欠損データ | 通知先 |
|---|---|---|---|
| `ReInventPicker-Recommend-Errors` | picker Recommend の `Errors` Sum > 0 (5 分、1 期間) | not breaching | 既存 SNS トピック `AiCostAlerts` |
| `ReInventTranslator-Ask-Errors` | 質問 AskFn の `Errors` Sum > 0 (5 分、1 期間) | not breaching | 同上 |
| `ReInventTranslator-ShareSync-Errors` | ShareSyncFn の `Errors` Sum > 0 (5 分、1 期間) | not breaching | 同上 |

SNS トピックは ARN で import しているだけで、トピックや購読は変更していません。メールの届く先は Issue #43 の購読設定に依存します。

## 費用

- アラーム 3 件: 標準アラーム 1 件あたり月 US$0.10 として約 US$0.30/月。
- ダッシュボード 1 枚: CloudWatch ダッシュボードの無料枠内を想定。
- SLO 2 件: Application Signals / CloudWatch の SLO とメトリクス取得の課金が関係します。**料金ページの単価は確認していません。** SLO の評価に伴う CloudWatch メトリクス利用で、小さな追加課金が発生する可能性があります。2 件・5 分粒度のメトリクスクエリなので大きな金額にはならない想定ですが、実測はしていません。
- OTel 計装、新しいロググループ、エージェント機能は使っていないため、その分の費用はありません。

## コンソール

- [Application Signals SLO コンソール (us-west-2)](https://us-west-2.console.aws.amazon.com/cloudwatch/home?region=us-west-2#application-signals:service-level-objectives)
- [CloudWatch コンソール (us-west-2)](https://us-west-2.console.aws.amazon.com/cloudwatch/home?region=us-west-2) — ダッシュボード `ReInvent-Apps` とアラームはここから開けます。Omni の Web UI への入口も CloudWatch コンソール側です。
- [CloudWatch Omni What's New](https://aws.amazon.com/about-aws/whats-new/2026/12/cloudwatch-omni-agent-observability-v2/) — agent cost / agent experiments の前提 (CloudWatch に届く OTel エージェントスパン) の公式説明。agent cost の設定画面そのものの正確なコンソール URL は未確認です。

## 24 時間の注意について

Issue #43 の「請求データは最大 24 時間遅れる」という注意は、Budgets / Cost Explorer / 異常検知についてのものです。今回の SLO・アラーム・ダッシュボードは CloudWatch の運用メトリクスを使うため、その 24 時間の注意は当てはまりません。ただし、デプロイ直後や低トラフィック時はデータ点が少なく、アラームが `INSUFFICIENT_DATA` になったり、SLO の評価に十分な期間が無かったりします。

## 検証と限界

AWS CLI で次を確認しました (詳細は `qa/QA_REPORT.md` の Issue #44)。

- `application-signals list-service-level-objectives`: 2 件が存在。
- `application-signals get-service-level-objective`: 目標 99、ローリング 7 日、バーンレート 60 / 360、metric math の式を確認。
- `cloudwatch describe-alarms`: 3 件、閾値 0、5 分、欠損 notBreaching、SNS アクションを確認。
- `cloudwatch get-dashboard`: `ReInvent-Apps` の本文と 5 ウィジェットを確認。
- `cloudformation describe-stacks`: 既存 3 スタックは今回のデプロイで更新されていない。

確かめていないこと:

- **アラームメールの実配信。** アラームを発火させる障害を意図的に起こしていないため、SNS 経由のメールは試していません。SNS 購読の確認も Issue #43 のオーナー操作に依存します。
- **トラフィック後の SLO データ。** デプロイ直後でリクエストがほぼ無いため、実際の attainment / エラーバジェット消費は未検証です。
- **実ブラウザのダッシュボード表示。** Playwright は使わず、AWS CLI とテンプレートの確認だけです。コンソールでの見え方、グラフの表示崩れは未確認です。
- **料金の実測。** 上記の費用は概算で、料金ページと請求データでは確認していません。

## オーナー操作

- Issue #43 の SNS メール購読が未確認なら確認する (アラームのメールもこの購読を使います)。
- 数日使ったあと、CloudWatch コンソールで `ReInvent-Apps` と 2 つの SLO を開き、データが想定どおりか見る。
- Lambda の関数名が変わるデプロイ (Function URL の作り直しなど) があったら、`aws lambda list-functions --region us-west-2` で名前を引き直し、`-c pickerFn=...` などのコンテキストを渡して `ReInventObservability` を再デプロイする。ソースに名前を書き込まないこと。
- 監視を止める場合は `npx cdk destroy --app "npx tsx bin/observability.ts" ReInventObservability` (コンテキスト必須) でこのスタックだけを削除できます。アプリのスタックには影響しません。