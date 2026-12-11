# 写真の向きを直す一時ツール (re:Orient, `/orient/`)

メモの写真には、横向きのまま保存されたものがあります。このツールは、端末にある写真の向きを AI (Bedrock) に調べさせ、結果をサムネイルで並べ、間違いは手で直してから、選んだ写真だけを回します。一時的なツールです。役目が済んだら「撤去の手順」で消します。

## 目的と、別アプリにした理由

- 正本は端末の IndexedDB (`retranslate`) です。クラウドのバックアップからの復元は、足りない行を足すだけで上書きしません。そのため S3 のバックアップを直しても端末の写真は直らず、端末の中で直す必要があります。
- 別のオリジン (別ドメインや別の配信元) は、端末の IndexedDB を読めません。同じ CloudFront の `/orient/` に置くと、`/voice/` と同じように IndexedDB `retranslate` と Cognito のセッションを共有できます。
- translate アプリ本体に、一時的な機能を入れたくないためです。メインの画面 (`App.tsx` と各 view)、`db.ts` のスキーマ、IndexedDB のストアは変えていません。

## 認証機能を作っていない点

- ログイン画面 (Authenticator) はありません。メインのアプリでサインインしたときのセッションをそのまま使います。
- サインインしていないときは、「先にメインのアプリでサインインしてください」という表示だけを出し、Bedrock は呼びません。認証なしで Bedrock を呼べる状態にはなりません。
- IAM は変えていません。Cognito のブラウザ用ロールには、音声用モデル (Claude Haiku 4.5) への `bedrock:InvokeModel` が `BedrockVoiceIntent` ですでに許可されています。

## 読むデータ

- IndexedDB `retranslate` の `entries` ストアのうち、写真のあるエントリ (`kind` が `photo` で `photo` を持つもの) だけです。
- ごみ箱 (`trash`) と `camShots` は読みません。
- AI には、長辺 768px、JPEG 品質 0.7 に縮小した 1 枚ずつの写真を送ります (EXIF の向きは縮小時に反映されます)。写真の元データ、位置情報は送りません。写真のバイト列やモデルの返答はログに出しません。

## モデルとプロンプト

- モデルは Claude Haiku 4.5 です (設定の `voiceModelId`、未設定なら `us.anthropic.claude-haiku-4-5-20251001-v1:0`)。Converse API、`temperature` 0、`maxTokens` 60 です。
- 出力は JSON だけ `{"rotate_cw": 0|90|180|270|null, "confidence": 0〜1}` です。「時計回りに何度回すと正立するか」を答えさせ、自信がなければ `null` にさせます。文字の多いスライドは読む向きと見出しが上にあるか、人は頭が上か、で判断させます。
- 既定を Nova 2 Lite にしなかった理由: この用途での精度を測っていないためです。文字の多いスライドの向きは文字の読み方向で決まるので、手元で測れる前提のない Nova 2 Lite を既定にしませんでした。Nova 2 Lite も IAM では許可済みなので、後で差し替える場合も IAM の変更は要りません。
- 信頼度が 0.6 未満、または `null` は「自信なし」とし、初期の選択は「回さない」にします。生の信頼度は画面に出します。

## 費用と上限

- 同時実行は 3 件 (`MAX_PARALLEL`)、1 回の「向きを調べる」で調べるのは未判定の写真を最大 200 枚 (`MAX_PER_RUN`)、続きは「続きを調べる」で調べます。調整可能なエラー (スロットリング、一時的なサービス障害) だけ最大 2 回 (`MAX_RETRIES`) 再試行します。
- 費用の見積もり (実測ではありません): 1 枚あたり入力 1,000 トークン前後 (画像約 600 + プロンプト)、出力 20 トークン前後とすると、Haiku 4.5 で 1 枚 約 US$0.001、1,000 枚で約 US$1 です。単価は変わるので、実行前に現在の Bedrock の料金表で確かめてください。この数字は本番で測っていません。

## 途中から再開できる仕組み

- 判定結果は localStorage のキー `orientScanV1` に、`id -> {rev, turn, confidence}` で保存します。再読み込みや次の実行では、`rev` が変わっていない判定済みの写真を飛ばします。
- 写真が回されて `rev` が変わると、その判定は古いものとして扱います。端末にない `id` の記録は掃除します。

## 適用の動作

- 「選んだ N 枚に適用…」を押して確認したときだけ変更します。自動では何も変えません。
- 1 枚ずつ、メモの「まとめて直す」と同じ `rotateCaptionPhoto` で回します (`photoOriginal` は初回の 1 回だけ残す、`rev` を増やす、JPEG を同じ方法で再エンコード)。回転や JPEG の処理をこのツールで書き直してはいません。
- 判定した時の `rev` と、適用する直前の `rev` が違う写真 (読み込み後に、メインのアプリや別のタブで変わったもの) は回さず、「回転できませんでした」に数えます。適用の流れは `orientLogic.ts` の `applyRotations` にあり、`scripts/orient-check.mjs` で試験しています。
- 共有同期とバックアップは `rev` の変化で変更を拾います。
- 「まとめて元に戻す」は、この画面を開いている間だけ使えます (`undoRotation` を逆順に実行)。画面を閉じたあとや、適用後に写真が変わっていた場合は、メインのアプリの写真ごとの「元に戻す」を使います。

## 共有同期のハッシュキャッシュの修正 (このツールの撤去後も残す)

共有同期の写真ハッシュのキャッシュキーは `id:バイト数` でした。回転は `rev` を増やしますが、バイト数が同じになることがあり (元に戻した場合も)、古いハッシュを使い回すおそれがありました。キーを `id:r<rev>:バイト数` にしました (`src/lib/shareSync/hashKey.ts`)。`id` に `:` が含まれる (`entry:<id>`、`cam:<id>`) ため、掃除では `keyItemId` で `id` を取り出します。旧形式のキーは無視され、1 回だけ再計算されます。これは正しさの修正なので、ツールを撤去しても残します。

## 確かめていないこと

- Playwright の画面試験は、この環境では動かせないため実行していません。画面 (サムネイル、手動修正、適用、元に戻す) は実機で確かめていません。
- AWS が使えないため、Bedrock の呼び出しは実行していません。実際の写真での向きの判定の精度は測っていません。
- デプロイ後の CloudFront の書き換え (`/orient` から `/orient/`、`/orient/<任意>` から `/orient/index.html`) は、関数のコードと CDK の組み立てを単体の確認 (`infra` の `npm run check`) で見ただけです。実際の配信は確かめていません。
- 自動で通るもの: `web` の `npm run build` (`scripts/orient-check.mjs` を含む)、`infra` の `npm run check` (`scripts/orient-check.ts` を含む)。

## 使い方

1. メインのアプリでサインインします。
2. デプロイ後に `https://<CloudFront のドメイン>/orient/` を開きます。
3. 範囲を選びます (初期は「縦長のみ」、横向きで保存された写真を探す用途。「すべての写真」も選べます)。
4. 「向きを調べる」を押します。進み具合が出ます。止めるときは停止ボタンです。
5. サムネイルに、現在の写真と、直したあとの見た目、AI の判定 (右に 90 度、問題なし、自信なし) と信頼度が出ます。間違いは「左に回す」「回さない」「右に回す」で直します。
6. 「要修正」「自信なし」「問題なし」「すべて」で絞り込み、適用する写真にチェックを入れます。
7. 「選んだ N 枚に適用…」を押して確認します。元の写真は残ります。

## 撤去の手順

1. `translator/web/orient/` と `translator/web/src/orient/` を削除します。
2. `translator/web/vite.config.ts` の `rollupOptions.input` から `orient` を、`translator/web/package.json` から `check:orient` と `build` の連鎖にある `node scripts/orient-check.mjs` を削除し、`translator/web/scripts/orient-check.mjs` を削除します。
3. `translator/infra/lib/orient-rewrite.ts` を削除し、`translator-stack.ts` の import、`OrientRewrite` 関数、`'/orient'` と `'/orient/*'` の 2 つのビヘイビアを削除します。
4. `translator/infra/scripts/orient-check.ts` を削除し、`translator/infra/package.json` の `check` から `&& tsx scripts/orient-check.ts` を削除します。
5. この文書と `translator/README.md` のリンクの行を削除します。
6. 再デプロイします (`/orient/` の配信が止まります)。
7. 端末の localStorage のキー `orientScanV1` は、利用者が削除できます (残っていても害はありません)。
8. `src/lib/shareSync/hashKey.ts` と `publishAws.ts` の `rev` を含むキーは、正しさの修正なので残します。
