# 翻訳の正確さの評価 (FEAT-003、2026-11-30)

re:Translate の会話、字幕 (captions)、re:Voice の翻訳モードについて、先に正確さを測り、数字が支える改善だけを入れた記録です。

## 先に読むこと (限界)

- 参照訳 (正解) は、専門の翻訳者ではなく、このアプリを作ったエージェント (Kiro) が書きました。1 文につき 1 つの許容訳で、審査役には「別の言い回しも同じように正しい」と伝えています。
- 音声は Amazon Polly の合成音声 (英語 Joanna、日本語 Kazuha) です。人の声、会場の騒音、早口、訛り、Bluetooth の音声は含みません。音声認識の誤りは、この評価より実際のほうが多いはずです。
- 評価は 41 件 (英→日 29、日→英 12) と少数です。平均点の 0.1〜0.2 の差は、審査役のばらつき (同じ入力を 2 回採点して Amazon Translate が 4.07 と 4.20) の範囲です。0.4 以上の差と「意味が逆」の件数だけを根拠にしました。
- 実機の Android、実際のイヤホン、実際の会場は確かめていません。

## 方法

`qa/eval/run-eval.mjs` (再実行方法は下記)。

1. 評価セット `qa/eval/translation-set.json`: 41 件。分類は booth 7、keynote 7 (長い発話)、casual 6、registration 5、restaurant 5、hotel 4、announcement 4 (例: 「The keynote will begin in 10 minutes. Please take your seats.」)、taxi 3。AWS の固有名詞 (AgentCore、Kiro、Bedrock、re:Invent、Lambda、S3、SageMaker、DynamoDB など) を `mustKeep` として持つ。同じ場面の発話は順に訳すので、文脈付きの候補は前の発話を見られる。
2. 音声: Polly (16 kHz PCM) を実時間の速度で Transcribe Streaming (us-west-2) に流す。設定はアプリと同じ (英語: en-US、部分結果の安定化 high。日本語: ja-JP。自動: IdentifyMultipleLanguages ja-JP,en-US)。
3. 音声認識の誤り率: 英語は WER (単語)、日本語は CER (文字)。
4. 翻訳は「音声認識の結果 (asr)」と「正しい原文 (clean)」の両方を訳す。clean の点は翻訳だけの誤り、asr と clean の差は音声認識の誤りの影響。
5. 採点: Claude Haiku 4.5 (temperature 0) が意味を 1〜5 点で採点し、意味が逆かどうかを真偽で答える。固有名詞は正規表現で確認 (LLM に任せない)。LLM を使わない指標として chrF (文字 n-gram) も出す。審査役のプロンプトは `results-*.json` の `judge.system` に全文を保存。
6. 遅延と費用: 最初の出力までと全体の時間 (中央値)。費用は 1 時間の音声あたりの米ドル (トークン数 × 単価、Amazon Translate は 100 万文字 $15)。単価は [VOICE_DESIGN.md](VOICE_DESIGN.md) の費用の節 ([Bedrock pricing](https://aws.amazon.com/bedrock/pricing/) と AWS Price List API) による。

再実行 (キャッシュは `/projects/sandbox/.scratch/eval-cache`。変えた入力だけ AWS を呼ぶ):

```
AWS_REGION=us-west-2 node qa/eval/run-eval.mjs --out qa/eval/results-after.json
# --vocab <英語>,<日本語> (Transcribe のカスタム語彙) / --terminology <名前> (Amazon Translate) / --only conv|caption / --fresh
```

### 審査役の既知の偏りと手作業の確認

- 偏り: 同じ系統のモデル (Claude) が Claude の訳を採点するので、Claude の訳に甘くなりうる。長い訳を好む傾向もありうる (プロンプトで「長さや説明を評価しない」と指示)。点は「会話の言い回しの自然さ」より「意味が合うか」に寄る。
- 手作業の確認: `results-after.json` の音声認識の結果の採点から 14 件を無作為に選び (乱数 7)、エージェントが原文と訳を見て自分で採点した。完全一致 9 件、±1 点以内 14 件。「意味が逆」の判定は 14 件とも一致。不一致の例: `en-food-3` の「split the check」を「小切手を分ける」と訳した Amazon Translate に審査役は 3 点 (私は 2 点)、`en-casual-2` は審査役 3 点 (私は 4 点)。人間の専門家による確認ではありません。

## 会話 (最終文) の結果

「前」= 変更前の Amazon Translate のみ (`lib/translate.ts`、translate="no" 保護あり)。「後」= 展開済みの Claude Haiku 4.5 + 直近 3 発話の文脈、失敗か 2.5 秒超過で Amazon Translate (`web/src/sim/convTranslate.ts`、`translateUtterance`)。入力は音声認識の結果、41 件 (英→日 29、日→英 12)。

| 指標 | 前 (Amazon Translate) | 後 (Haiku 4.5 + 文脈 + 予備) |
|---|---|---|
| 音声認識の誤り率 (en-US WER / ja-JP CER) | 0.036 / 0.031 | 同じ (音声認識は変えていない) |
| 自動判定時 (WER / CER、言語判定) | 0.076 / 0.031、英語 27/29、日本語 12/12 | 同じ |
| 意味の平均点 (asr、5 点満点) | 4.07 (同じ入力の再採点では 4.20) | 4.73 |
| 4 点以上 | 32/41 | 39/41 |
| 意味が逆 | 1 | 0 |
| 固有名詞の保持 | 32/37 | 36/37 |
| chrF | 0.548 | 0.564 |
| 原文が正しい場合の点 (clean) | 4.51 | 4.88 |
| 最初の出力 / 全体 (中央値) | 126 ms / 138 ms | 729 ms / 824 ms |
| 1 時間あたりの費用 | $0.79 | $0.63 |
| 予備への切り替え | - | 1/41 |

### 候補の比較 (会話、asr 41 件)

| 候補 | 点 | 4 点以上 | 逆 | 固有名詞 | 全体 (中央値) | 費用/時間 |
|---|---|---|---|---|---|---|
| Amazon Translate | 4.07 | 32 | 1 | 32/37 | 138 ms | $0.79 |
| Amazon Translate + カスタム用語集 | 4.07 | 32 | 1 | 32/37 | 192 ms | $0.79 |
| Nova Micro + 文脈 | 4.32 | 35 | 0 | 34/37 | 537 ms | $0.014 |
| Nova 2 Lite + 文脈 | 4.61 | 39 | 0 | 34/37 | 756 ms | $0.16 |
| Claude Haiku 4.5 + 文脈 | 4.66 | 38 | 0 | 36/37 | 845 ms | $0.64 |

(Nova 2 Lite は点が Haiku とほぼ同じで 4 倍安い。採用しなかった理由は下の「判断」。)

## 字幕と翻訳モード (英→日、asr 29 件)

字幕と re:Voice の翻訳モードは同じ通訳エンジン (`web/src/sim/`) を使うので、同じ結果が両方に当てはまります。re:Voice の翻訳モードを別の評価セットでは測っていません。区切りは実際の `Segmenter` (バランス) を使い、音声認識の部分結果から句を切って訳します。

| 指標 | 前 (Nova Micro、変更前) | 後 (Nova Micro、変更後) |
|---|---|---|
| 音声認識の誤り率 (en-US WER) | 0.036 | 0.036 (同じ) |
| 意味の平均点 (asr) | 3.72 | 3.93 |
| 4 点以上 | 18/29 | 21/29 |
| 意味が逆 | 0 | 0 |
| 固有名詞の保持 (訳文) | 25/27 | 26/27 |
| 固有名詞の認識 (用語集で表記を直したあと) | 11/13 | 13/13 |
| 原文が正しい場合の点 (clean) | 4.48 | 4.48 |
| 最初の出力 / 全体 (中央値) | 449 ms / 1089 ms | 460 ms / 1091 ms |
| 1 時間あたりの費用 | $0.022 | $0.022 |

clean の点 4.48 と asr の点 3.93 の差が、音声認識の誤りと句の切れ目の影響です。原文が正しければ Nova Micro は十分に訳せます。点を下げる主な原因は、句が途中で切れることでした。

| 候補 (字幕、asr 29 件、変更後) | 点 | 4 点以上 | 逆 | 全体 (中央値) | 費用/時間 |
|---|---|---|---|---|---|
| Nova Micro (採用) | 3.93 | 21 | 0 | 1091 ms | $0.022 |
| Nova 2 Lite | 4.00 | 24 | 0 | 1398 ms | $0.24 |
| Claude Haiku 4.5 | 4.17 | 24 | 0 | 1402 ms | $0.93 |
| 速さ優先 (Amazon Translate の句訳) | 1.97 | 1 | 0 | 286 ms | $0.87 |

## 音声認識側: カスタム語彙 (Custom Vocabulary)

結論: ブラウザからのストリーミングでも使えます。測った効果は小さく、今回は採用していません。

ドキュメントの根拠:
- ストリーミングの WebSocket でも、カスタム語彙は `vocabulary-name` パラメータで指定できる。署名付き URL の例が [Using a custom vocabulary](https://docs.aws.amazon.com/transcribe/latest/dg/custom-vocabulary-using.html) にある (us-west-2、`language-code=en-US`)。ブログ [Transcribe speech to text in real time using Amazon Transcribe with WebSocket](https://aws.amazon.com/blogs/machine-learning/transcribe-speech-to-text-in-real-time-using-amazon-transcribe-with-websocket/) も `vocabulary-name` は任意で、IAM は `transcribe:StartStreamTranscriptionWebSocket` と書いている。
- 言語の自動識別 (`IdentifyLanguage`、`IdentifyMultipleLanguages`) を使うときは `VocabularyName` ではなく、言語ごとの `VocabularyNames` を使う。語彙の言語と識別された言語が違うと、その語彙は適用されない ([StartStreamTranscription のリクエスト](https://docs.aws.amazon.com/sdk-for-ruby/v3/api/Aws/TranscribeStreamingService/Types/StartStreamTranscriptionRequest.html) の `vocabulary_name` の説明)。
- 作り方: `CreateVocabulary` と、Phrase / SoundsLike / IPA / DisplayAs の 4 列の表。Phrase に空白は使えずハイフンでつなぐ ([Creating a custom vocabulary using a table](https://docs.aws.amazon.com/transcribe/latest/dg/custom-vocabulary-create-table.html))。語彙の作成はブラウザの権限には入れない (CLI か CDK)。
- 今回の実測 (us-west-2、`qa-eval-en-v1` に 13 語、`qa-eval-ja-v1` に 7 語 (エージェントコア→AgentCore などのカタカナ表記)、`IdentifyMultipleLanguages` では `VocabularyNames` を使用):

| 設定 | 語彙なし | 語彙あり |
|---|---|---|
| en-US WER | 0.036 | 0.026 |
| en-US 固有名詞 (表記補正前 / 補正後) | 10/13、11/13 | 11/13、12/13 |
| ja-JP CER | 0.031 | 0.016 |
| 自動 (en WER / ja CER) | 0.076 / 0.031 | 0.061 / 0.016 |

採用しなかった理由: (1) 英語は、用語集 (`glossary.ts`) の表記補正だけで固有名詞が 13/13 になり、語彙の追加分は残らない。(2) 日本語の CER の差 (0.031→0.016) は 12 件の合成音声の差で、1〜2 文字の違い。人の声や騒音で効くかは確かめられていない。(3) 採用すると、CDK の語彙リソース、ブラウザ権限、`config.ts` の設定項目が増える。数字が小さいので、増やさない判断にした。人の声で日本語の固有名詞の誤認識が目立つなら、再検討する価値がある。評価用の語彙 2 つと用語集 `qa-eval-terms` は削除した (評価を再現するときは `--vocab` で作り直す)。語彙フィルターは使っていない。

## 判断と理由

| 面 | 判断 | 理由 |
|---|---|---|
| 会話の最終文 | Claude Haiku 4.5 + 直近 3 発話の文脈、失敗か 2.5 秒超過で Amazon Translate | 意味の点 4.07→4.73、意味が逆 1→0、固有名詞 32→36/37。遅延は +約 0.7 秒だが、最終文のあとに 1 回で、部分結果は Amazon Translate のまま速い。費用は 1 時間 $0.79→$0.63 |
| 会話: Nova 2 Lite | 採用せず | 点は 4.61 で Haiku と 0.05 差 (審査役のばらつき内)、4 倍安く 0.1 秒速い。固有名詞は 34/37 で Haiku の 36/37 に劣る。名前を取り違えると会場で困るので Haiku を選んだ。費用が問題になれば `convModelId` を差し替えるだけで切り替えられる |
| 会話: Amazon Translate + 用語集 | 採用せず | 点は変わらず (4.07)、遅延が増える |
| 区切り (`segmenter.ts`) | 「not、do not have to、to、of、a、the、with a single」などの直後で切らない | 変更前は「do not have to」だけを訳して意味が逆になる、「a に接続します」「シングルで」のような句が出た。点は 3.72→3.93。`sim-check.mjs` に既知の悪い例を追加 |
| 用語集 (`glossary.ts`) | 聞き間違いの変種を追加 (Quiro など) | 固有名詞の認識 11/13→13/13 |
| 字幕・翻訳モードの訳 | Nova Micro のまま | Haiku は 4.17 で +0.24 だが、費用が 40 倍 ($0.93/時間)、全体の遅延が +0.3 秒。差は審査役のばらつきの範囲。Nova 2 Lite は +0.07 |
| 速さ優先モード | 変えない | 点 1.97。句の途中で Amazon Translate に渡すため意味が崩れる。速さ優先を選んだときの特性として残す (正確さを求める場合は「バランス」か「正確さ優先」) |
| Transcribe のカスタム語彙 | 採用せず | 上の節 |

採用しなかった代案: 会話の部分結果も LLM で訳す (最初の出力が 0.1 秒から 0.6 秒に遅くなる)、字幕に Haiku を使う、カスタム語彙、文単位ではなく句単位の LLM 訳。

## 遅延 (FEAT-001 の基準との比較)

`qa/latency-baseline-tr.json` (変更前) と `qa/latency-after-tr-final.json` (展開済みの本番、各 3 回)。ヘッドレス Chrome と Web Audio の疑似マイクでの値で、実機やイヤホンの遅延ではありません。

| 指標 (ms) | 基準 中央値 / 最悪 | 変更後 中央値 / 最悪 |
|---|---|---|
| 話し始めから最初の日本語音声 | 2876 / 2915 | 2453 / 2490 |
| 最初の文の終わりから最初の音声 | 1701 / 1740 | 1278 / 1315 |
| 文の終わりから日本語音声までの遅れ | 1952 / 9147 | 1995 / 8794 |
| 遅れの増え方 (前半→後半) | 825 / 3603 | 1265 / 1306 |
| 話し終えてから最後の音声が終わるまで | 2839 / 5433 | 3160 / 3541 |

最初の音声と最悪値は良くなり、中央値で悪くなったのは「最後の音声が終わるまで」(+321 ms) と「遅れの増え方」(+440 ms) です。基準は 3 回の 1 組で、後も 3 回なので、この差がばらつきを超えるかは確かめていません。考えられる原因は、句の途中で切らなくなり、1 つの句が長くなって読み上げが後ろにずれることです (仮説であり、切り分けてはいません)。最悪値はどちらも改善しているので、この変更は受け入れました。同じ 3 回で、固有名詞の保持は基準と同じ 2/6 でした (これは Polly の音声を Transcribe が聞き取った結果で、評価セットの結果とは別の指標です)。
会話の最終文の遅延は上の `latency.measure` では測っていません (翻訳モードの測定のため)。会話は表の「会話の結果」の遅延を参照してください。

## 変えたもの

- `web/src/sim/convTranslate.ts` (新規、純粋なロジック)、`web/src/lib/translate.ts` の `translateUtterance`、`web/src/lib/hooks.ts` (最終文だけ LLM、部分結果は Amazon Translate)、`web/scripts/conv-check.mjs`。
- `web/src/sim/segmenter.ts` (途中で切らない規則)、`web/src/sim/glossary.ts` (聞き間違いの変種)、`web/scripts/sim-check.mjs`。
- `infra/lib/translator-stack.ts` の `BedrockConvTranslate` (推論プロファイルと基盤モデルの ARN に限定)、`convModelId` の設定項目。

## 確かめていないこと

- 実機、人の声、会場の騒音、イヤホン、バッテリー。
- 専門の翻訳者による参照訳と採点。
- 字幕の長い連続発話 (数十分) での遅延の蓄積。
- 翻訳モードを字幕とは別に測ること (同じエンジンなので、字幕の結果で代用した)。
