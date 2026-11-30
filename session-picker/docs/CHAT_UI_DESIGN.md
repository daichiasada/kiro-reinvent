# チャット UI 設計メモ (最終版)

要望: チャット欄を右側に置き、一般的なチャットベースのエージェントアプリに近い UI にする。AWS が管理する GitHub リポジトリ (Cloudscape) を参照する。

## 1. ベースライン (before)

`cd web && npm ci && npm run build` は成功 (0 vulnerabilities)。

| ファイル | raw | gzip |
|---|---|---|
| assets/index-*.js | 937.72 kB | 300.20 kB |
| assets/events-*.js | 872.19 kB | 123.98 kB |
| assets/titlesJa-*.js | 328.43 kB | 89.08 kB |
| assets/BottomSheet-*.js | 76.27 kB | 25.61 kB |
| assets/projection-*.js | 61.83 kB | 21.50 kB |
| assets/focusOutline.stylex-*.js | 46.60 kB | 14.92 kB |
| assets/SwipeActionsLayer-*.js | 20.54 kB | 8.17 kB |
| assets/index-*.css | 381.38 kB | 54.45 kB |

JS 合計 gzip は約 584 kB、CSS は 54 kB。画面は `qa/screenshots/chat-panel/before-{1024x600,1440x900}[-full].png` (dist を静的配信して取得)。現状はチャットが左カラム (Card) で、結果が右。1440x900 でもフォームを開くボタンまでで縦に埋まる。

## 2. Cloudscape 調査

出典: [cloudscape-design/chat-components](https://github.com/cloudscape-design/chat-components)、[Generative AI chat パターン](https://cloudscape.design/patterns/genai/generative-AI-chat/)。

- パッケージ `@cloudscape-design/chat-components` 1.0.194、ライセンス Apache-2.0 (Copyright Amazon.com, Inc.)。peer: `@cloudscape-design/components ^3`, `react >=18.2`。部品は Avatar, ChatBubble, LoadingBar, SupportPromptGroup のみ。入力欄やスクロール領域は含まれない。
- 採用するパターン:
  - 側面パネル (狭い領域) では全メッセージを同じ側に揃え、アバターか名前で発言者を区別する。右カラムのパネルに該当する。
  - サポートプロンプト (現在のクイック返信チップ) を会話の続きとして出す。
  - 入力欄 (composer) を下に固定し、メッセージログだけをスクロールさせる。新着時、ユーザーが過去メッセージを読んでいる間は自動スクロールしない。
  - 読み込み中 (入力中表示) とエラー状態を明示する。
  - 応答ごとのコピー操作 (常時表示、hover 不要)。
  - `role="region"` + `aria-label`、新着メッセージを `aria-live` で通知。
  - プレースホルダは終止符なしで短く。
- 採用しない: 高評価/低評価フィードバック (送信先がなく、無認証・非保存の方針と合わない)、引用ポップオーバー/出典セクション (チャット応答に出典がない。結果カードの出典リンクは既存)、Cloudscape 文体規則の英語固有部分。

## 3. コンポーネント採用か Astryx 自作か

probe: `/projects/sandbox/.scratch/cloudscape-probe` (web/ の外。web/package.json は無変更)。Vite で、React のみの最小ページ (A) と、4 部品を描画するページ (B) を比較。

| | JS gzip | CSS gzip |
|---|---|---|
| A: React のみ | 68.58 kB | 0 |
| B: chat-components 4 部品 | 125.28 kB | 39.34 kB |
| 差分 | +56.7 kB | +39.3 kB |

差分合計は約 96 kB gzip (CSS 283 kB raw)。`@cloudscape-design/components` を peer として引き込むためで、現行 JS の約 16%。CSS は `awsui_*` のスコープ付きクラスで、グローバルなセレクタ衝突は実測していないが、トークン体系が Astryx と二重になる。さらに `web/scripts/layout-check.mjs` はトークンのみ・生 px 禁止を強制しており、外部 CSS はこの検査の対象外になる。

決定: **Astryx で自作する** (既定の閾値 約 30 kB gzip を大きく超えるため)。代替案: chat-components を採用 (見た目は AWS 標準になるが +96 kB と二重トークン)。ただし Cloudscape のパターンは上記のとおり踏襲する。コードの複製はしないため Apache-2.0 の NOTICE 義務は発生しない。将来採用する場合は LICENSE と NOTICE を同梱する。

## 4. ストリーミング

決定: **採用しない**。段階表示 (送信中 → 考え中) と入力中インジケータ、停止ボタン (既存 AbortController) で代替する。

理由 (AWS ドキュメントの知識に基づく机上評価。実機では未検証):
- Lambda のレスポンスストリーミングは Function URL の `RESPONSE_STREAM` と Lambda 側の streamifyResponse が必要で、現行の API Gateway 系/OAC 構成のハンドラ書き換えが要る。
- CloudFront OAC で Lambda Function URL を守る場合、POST ボディの `x-amz-content-sha256` 署名が必須で、これは現行の濫用対策で扱い済み。ストリーミング化で署名・サイズ・レート制限・日次上限の判定箇所がずれるリスクがある。
- 応答は Nova 2 Lite の短文で、体感差が小さい。API 契約 (`POST /api/chat`) は変えない方針。
- 代替案: 将来、応答が長くなる場合にだけ再検討。

## 5. 残課題

- 右カラム化に伴う `layout-check.mjs` の sticky/fixed・max-height+overflow 禁止の明示的な例外 (`/* allow-panel */` とセルフテスト) は FEAT-002 以降。
- 狭幅 (<1000px) はドロワー。

## 6. 実装メモ (FEAT-002)

- 右カラムのチャット欄 (`aside.chat-panel`、1200px 以上は 380-440px、1000-1200px は 352px、1000px 未満は右ドロワー)。幅はハンドル (ポインタと左右キー) で 380-640px に変更でき、sessionStorage に保存する。折りたたみ可。
- 5 節の方針を一部変更: 高評価/低評価は、この端末の画面内の状態だけに保持する形で採用した (保存も集計もしない。ツールチップと aria に明記)。
- `layout-check.mjs`: `.chat-panel` だけが `/* allow-panel */` で sticky/fixed を許可される。他の領域に付けても失敗する。セルフテストで両方を確認する。
- モデル応答はサーバーとクライアントの両方で改行と `<>` が除かれるため、リストとコードブロックの表示 (Body) は現行 API では発火しない。API 契約を変えていないので、そのまま残した。
- ドロワーは `inert` (背景) と Tab の循環で操作を閉じ込める。modern-web-guidance は `search "side drawer dialog focus trap inert"` と `retrieve navigation-drawer` を使用した。

## 7. 最終まとめ (FEAT-003)

### Cloudscape パターン: 採用したもの

| パターン | 実装 |
|---|---|
| 側面パネルで全メッセージを同じ側に揃え、名前とアイコンで発言者を区別 | `web/src/Chat.tsx` の `aside.chat-panel` |
| サポートプロンプト (会話の続きの候補) | クイック返信チップ (`quick-replies`)、空状態の提案 |
| 入力欄を下に固定し、ログだけをスクロール。読んでいる間は自動スクロールしない | `chat-log` と「最新へ」ボタン |
| 読み込み中とエラーの明示 | 段階表示 (送信中、考え中)、`chat-pending`、`chat-error`、再試行、429 の文言 |
| 応答ごとの操作 (常時表示) | コピー、再生成。停止ボタン (AbortController、入力を戻す) |
| `role="region"` + `aria-label`、新着の `aria-live` 通知 | チャット領域とログ |
| 短いプレースホルダ | 入力欄 |

### 採用しなかったもの

- 引用ポップオーバーと出典セクション: チャット応答に出典がない (結果カードの元リンクは既存)。
- `@cloudscape-design/chat-components` 本体: 下記のバンドル差分とトークンの二重化のため。
- ストリーミング: 4 節のとおり。API 契約を変えない。
- Cloudscape 文体規則の英語固有の部分。
- 高評価/低評価は 5 節で不採用としたが、FEAT-002 で端末内の状態だけ (送信も保存もしない) の形で採用した。

### コンポーネントか Astryx か

Astryx (既存の Card, Button, TextArea, トークン) と Lucide アイコンで自作した。`layout-check.mjs` のトークン検査がそのまま効き、`astryx doctor --built dist` は pass 26 / fail 0。

### バンドルサイズ (before は FEAT-001、after は FEAT-003 の最終ビルド)

| ファイル | before raw / gzip | after raw / gzip | 差分 gzip |
|---|---|---|---|
| assets/index-*.js | 937.72 / 300.20 kB | 950.03 / 304.41 kB | +4.21 kB |
| assets/index-*.css | 381.38 / 54.45 kB | 384.68 / 55.13 kB | +0.68 kB |
| その他の JS (events, titlesJa, BottomSheet ほか) | 変化なし | 変化なし | 0 |

右パネル化の増分は約 4.9 kB gzip。chat-components を採用した場合の見込み増分 (約 96 kB gzip) の約 5%。

### ライセンス

Cloudscape (`cloudscape-design/chat-components`, `cloudscape-design/components`) は Apache-2.0 (Copyright Amazon.com, Inc. or its affiliates)。本アプリはパッケージもコードも取り込んでおらず、公開されている設計パターン (文書) を参考にしただけなので、LICENSE と NOTICE の同梱義務はない。将来パッケージを採用する場合は LICENSE と NOTICE を同梱する。

### 質問順と表記 (FEAT-003)

- 質問順は「分野・サービス、目的 (基礎、ハンズオン、最新、深掘り)、形式 (ハンズオンか講義か)、参加日、避けたいもの」。プロンプト (`infra/lambda/chat.ts`) と簡易モードの固定質問 (`web/src/core/chat.ts` の `QUESTIONS`) を同じ順にした。
- Chalk Talk は「チョークトーク」。プロンプトに明記し、`fixGlossary` が reply、quickReplies、summary、簡易モードの返信で「チャルトトーク」「チャルクトーク」などを置き換える。誤記はモデル出力由来で、`web/src/data/titlesJa.json` には含まれない (`chat-check.mjs` で検査)。

### スクリーンショット索引 (`qa/screenshots/chat-panel/`)

| 画面 | before | after |
|---|---|---|
| 1440x900 | `before-1440x900.png`, `before-1440x900-full.png` | `after-1440x900.png`, `after-1440x900-full.png`, `after-1440x900-empty.png` |
| 1024x600 | `before-1024x600.png`, `before-1024x600-full.png` | `after-1024x600.png`, `after-1024x600-full.png`, `after-1024x600-empty.png` |
| 1920x1080, 1366x768, 1280x720, 1280x600 | なし | `after-<size>.png`, `-full`, `-empty` |
| 1000px 未満 (ドロワー) | なし | `after-900x700-{closed,open}.png`, `after-800x600-{closed,open}.png` |
| 状態 | なし | `after-chips.png` (条件チップ), `after-pending.png` (送信中), `after-429.png`, `after-20-turns.png` (長い会話) |
