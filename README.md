# kiro-reinvent

re:Invent 2026 向けに作った 2 つのアプリ (AWS、us-west-2)。

- `translator/` re:Translate: 翻訳・字幕・カメラ AR・位置共有・イベント・質問などのスマホ PWA (re:Voice は `/voice/`)
- `session-picker/` セッションピッカー: 認証なしの PC 向けセッション選びサイト

それぞれの README と設計文書を参照してください。デプロイは各 `infra/` の CDK で行います。

## main 更新の通知

main に push されると、GitHub Actions (`.github/workflows/notify-main-push.yml`) が「📬 main更新通知」イシューに `@daichiasada` 宛てのコメントを追加します。GitHub の通知機能でメールが届きます。追加のシークレットは不要です。

このイシューは閉じないでください。閉じた場合は、次の push で新しいイシューが作られます。
