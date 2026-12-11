# AI コストの見える化と通知 (Issue #43)

最終更新: 2026-12-11

## 結論

- re:Translate とセッションピッカーの AI 費用は、アプリの CDK スタックから独立した **`ReInventCostAlerts`** スタックで監視する。Web アプリ、S3、CloudFront、Lambda、Cognito、DynamoDB には触らない。
- 日次の AI 費用が **US$10** の 80% / 100% を超えたら通知する。既存の Cost Anomaly Detection モニターにも、影響額 US$1 以上かつ 30% 以上の低めの異常通知を足した。
- ピッカーの既存の月次予算 `ReInventPicker-monthly` は、これまで SNS トピックに購読者がなく通知が誰にも届かなかった。オーナーのメール購読を追加した。
- **通知は利用を止めない。** 予算も異常検知も、費用が確定してから知らせる仕組みであり、Bedrock などの呼び出しをブロックしない。データは最大 24 時間遅れることがある。

## 変更前の状態

| 項目 | 状態 |
|---|---|
| `ReInventPicker-monthly` | 月次 US$100、80% / 100% (実績) の通知はあった。SNS トピックの購読者は 0 で、配信経路がなかった。前段の CLI 作業で、80% / 100% の両方に直接の EMAIL 購読者を追加済みだった |
| `ReInventTranslator` | 予算・異常通知なし |
| `Default-Services-Monitor` / `Default-Services-Subscription` | 既存。異常の影響額 US$100 以上かつ 40% 以上でメールを配信。**変更していない** |

## 新しい `ReInventCostAlerts` スタック

CDK アプリは `infra/bin/cost-alerts.ts`、スタック定義は `infra/lib/cost-alerts-stack.ts`。通常の `infra/bin/app.ts` (`ReInventTranslator`) とは別のアプリなので、`cdk deploy` の対象を間違えない限り既存アプリは更新されない。

| リソース | 名前 | 内容 |
|---|---|---|
| SNS トピック | `AiCostAlerts` | `budgets.amazonaws.com` からの `sns:Publish` を、このアカウントを送信元とする場合だけ許可。メール購読を 1 件持つ |
| AWS Budgets | `ReInventApps-daily-ai` | DAILY / COST / US$10。Service フィルターは Amazon Bedrock, Amazon Transcribe, Amazon Translate, Amazon Polly, Amazon Rekognition。ACTUAL 80% / 100% を SNS トピックへ通知。直接のメール購読者は持たない |
| Cost Anomaly Detection 購読 | `ReInventApps-daily-ai-anomaly` | 既存の `Default-Services-Monitor` に追加。DAILY、影響額の絶対値 US$1 以上 AND 割合 30% 以上。メール配信。モニターと既存の `Default-Services-Subscription` は変更しない |

デプロイと確認:

```bash
cd infra
npx tsc --noEmit
npx cdk diff   --app "npx tsx bin/cost-alerts.ts" ReInventCostAlerts -c budgetEmail=<owner-email>
npx cdk deploy --app "npx tsx bin/cost-alerts.ts" ReInventCostAlerts -c budgetEmail=<owner-email>
```

`budgetEmail` を省くと、SNS のメール購読と異常通知の購読は作られない (再デプロイで指定を外すと消える)。予算だけを残したい場合は `-c budgetEmail=` を指定しない。

## スコープと限界

- **アカウント単位であり、2 アプリに按分できない。** Budgets の Service フィルターも、既存のサービス別異常モニターもアカウント全体を見ている。re:Translate とセッションピッカーのどちらが使ったか、さらに同アカウントの他の利用は分かれず、合算で判定される。タグや名前での按分はしていない。
- **請求データの遅延。** Budgets / Cost Explorer / 異常検知の元データは最大 24 時間遅れることがある。日次予算は「その日」の超過を当日中に必ず知らせるものではない。
- **異常検知の条件は AND。** 影響額 US$1 未満、または割合 30% 未満の異常はこの購読では通知しない。既存の高めの購読 (US$100 / 40%) は残っている。
- **コンソールだけの AI コストガバナンスは無料。** AWS は [AI cost governance](https://aws.amazon.com/aws-cost-management/ai-cost-governance/) と [What's New (2026/12)](https://aws.amazon.com/about-aws/whats-new/2026/12/ai-cost-governance/) で、ほぼリアルタイムの AI 支出と AI 予算を案内している。アカウント単位で Bedrock をブロックする機能もあるが、**このリポジトリでは有効にしていない** (既存の `dailyCap` や Lambda 同時実行など、アプリ側の制限とは別物)。

## 費用の見積もり

この監視自体の費用は **約 US$0.30〜1.00/月** と見積もる。Budgets の日次予算が課金対象になった場合の US$0.02/日 (約 US$0.60/月) を主な幅とし、SNS のメール配信、Cost Anomaly Detection、Cost Explorer API の呼び出しをごく少額と見た保守的な概算。無料枠や実際の呼び出し量で下がり得る。AWS の請求データでの実測はまだない。

## オーナーがやること

1. **SNS の確認メールを 2 通開く。** `AiCostAlerts` と `ReInventPicker-BudgetAlerts...` のメール購読は、2026-12-11 時点で `PendingConfirmation`。それぞれ AWS Notifications から届くメールの **Confirm subscription** を開くまで通知は届かない。異常通知 `ReInventApps-daily-ai-anomaly` のメール購読は `CONFIRMED` を確認済み。
2. **ピッカーの直接メール購読は残してある。** SNS の確認が終わる前に消すと配信が途切れるため、安全側で 80% / 100% の直接 EMAIL 購読も残した。SNS 確認後は、直接メールと SNS メールの両方が届く (二重)。SNS 経路に一本化する場合は、確認後に次を 80 / 100 の両方で実行する。
   ```bash
   aws budgets delete-subscriber --account-id <account-id> --budget-name ReInventPicker-monthly \
     --notification '{"NotificationType":"ACTUAL","ComparisonOperator":"GREATER_THAN","Threshold":80.0}' \
     --subscriber '{"SubscriptionType":"EMAIL","Address":"<owner-email>"}'
   ```
   (100.0 も同様。通知が 2 つとも残るよう、SNS 購読は削除しない。)
3. **翌日以降に確認。** Budgets の `ReInventApps-daily-ai` と Cost Anomaly Detection の購読が有効なこと、必要なら Cost Explorer の AI 関連費用を確認する。実際の通知メールが届くこと、請求データとの一致は未検証。
4. 必要なら、上記の AI cost governance をコンソールで有効化する。アカウント全体のブロックは影響が大きいので、既定では有効にしない。

## ロールバック

```bash
cd infra && npx cdk destroy --app "npx tsx bin/cost-alerts.ts" ReInventCostAlerts
```

これは新スタックの SNS トピック、日次予算、異常購読だけを削除する。`ReInventTranslator` / `ReInventPicker` は削除しない。ピッカーの SNS メール購読は CDK 管理外なので、必要なら `aws sns unsubscribe --subscription-arn <list-subscriptions-by-topic で得た ARN> --region us-west-2` で別に削除する。ピッカーの直接メール購読は前段の CLI 作業によるもので、CDK にも新スタックにも属さない。