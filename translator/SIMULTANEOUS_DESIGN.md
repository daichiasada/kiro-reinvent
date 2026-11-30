# 同時通訳 (英語 → 日本語の音声) 設計メモ

re:Voice の翻訳モードを、「文が終わってから訳す」方式から、「話している途中から、区切りごとに訳して読む」方式に変えた記録です。実装は `web/src/sim/`。

## 結論

- 実現できます。ただし完全な同時通訳ではなく、英語の区切り (約 3 語以上の節、または文) ごとに少し遅れて日本語が始まる「準同時」です。
- 目標は、文末から日本語の音声が始まるまで中央値 2 秒以内。実測は [qa/QA_REPORT.md](qa/QA_REPORT.md) の「同時通訳パイプラインの前後比較」。
- Android 実機と Bluetooth イヤホンでの遅れ、聞き取りやすさは測っていません。

## 構成

```
マイク (16kHz PCM, AudioWorklet)
  -> Transcribe Streaming (en-US, 部分結果の安定化 high)
  -> Segmenter   区切り (節・文・無音) を決める      [sim/segmenter.ts]
  -> Glossary    Transcribe の表記ゆれを直す          [sim/glossary.ts]
  -> Translator  Nova Micro (直前の訳を文脈に渡す)    [sim/llmTranslate.ts]
                 失敗・遅延時は Amazon Translate
  -> Pacer       速さ 110-140% を選び、遅れた句を捨てる [sim/pacer.ts]
  -> Polly (Kazuha, neural, PCM 16kHz, SSML) をストリーム受信
  -> PcmPlayer   Web Audio で途切れなく連続再生         [sim/pcmPlayer.ts]
```

`InterpretEngine` (`sim/engine.ts`) は DOM を使わず、通信は `deps` で注入します。そのためサーバー側へ移せます (案 B)。`sim/adapters.ts` が AWS への薄い接続、`voice/translateMode.ts` が re:Voice への組み込み、`lib/hooks.ts` の `useSimCaptions` が re:Translate の字幕への組み込みです。

## 区切りの規則 (速さの 3 モード)

| モード | 無音で区切る | 強制で区切る | 節 (カンマ・接続詞) | 翻訳 |
|---|---|---|---|---|
| 速さ優先 | 350 ms | 1.2 秒 | 2 語以上で区切る | Amazon Translate のみ (文脈なし) |
| バランス (初期) | 600 ms | 2.5 秒 | 3 語以上で区切る | Nova Micro。失敗時は Amazon Translate |
| 正確さ優先 | 900 ms | 12 秒 | 区切らない (文末と無音だけ) | Nova Micro。失敗時は Amazon Translate |

- 文末 (. ? !) は常に区切ります。カンマ・コロンと接続詞 (and, but, because, which, that など) の直前は、節が上の語数以上のときに区切ります。
- 部分結果が変わっても、すでに区切った部分は戻しません。確定結果が来たら、区切り済みの部分を除いた残りだけを訳します。
- 句の途中で切らない (FEAT-003): 無音や強制で切るとき、末尾が a、the、to、of、in、with、not、do、have、will、can など次の語を必要とする語なら、その手前まで戻して切る。「a single」のような冠詞 + 形容詞、数字と単位 (「10」+「minutes」) も同じ。変更前は「do not have to」だけを訳して意味が逆になった (根拠: `TRANSLATION_QUALITY.md`、`web/scripts/sim-check.mjs` に既知の悪い例)。
- 設定はスイッチ「通訳の速さ」で、`localStorage` の `voiceSpeed` に保存します。通訳中に切り替えても次の区切りから効きます。

## 読み上げの速さと捨てる規則

- 未再生の量 (秒) で話す速さを選びます。1 秒未満 110%、2 秒未満 120%、3 秒未満 130%、それ以上 140%。
- 先頭の句が、元の英語の区切りから 4 秒以上たっていたら捨てます (古い訳を読むより、いま話している内容に追いつくため)。捨てた数は計測値 `dropped` に残ります。
- 画面の日本語は捨てた句も含めて出します。

## 用語集

`sim/glossary.ts` に re:Invent、AgentCore、Bedrock、Kiro、Lambda、S3 など 20 語。聞き間違いの変種 (Kiro の "Quiro" など) は評価 (`TRANSLATION_QUALITY.md`) で見つかったものを追加した。

1. 英語側: Transcribe の表記ゆれ ("Agent Core"、"reinvent") を正式な綴りに直します。
2. 翻訳: LLM のプロンプトに「この語は訳さず英字のまま」と渡し、Amazon Translate 側は固有名詞を保護します。出力に `jaVariants` (再発明など) が出たら英字に戻します。
3. 読み上げ: Polly は英字の名前を誤読するので、SSML の `<sub alias>` でカタカナの読みに置き換えます。画面は英字のままです。

## イヤホンの判断

翻訳モードは、日本語を読み上げている間、マイクを止めます (スピーカーの声を英語として拾い直さないため)。ただしこの間の英語は聞き逃します。イヤホンなら拾い直しは起きないので、止めなくてよいです。

| 案 | 内容 | 判断 |
|---|---|---|
| A. 自動判定 | `enumerateDevices` で出力先を調べる | 採用せず。Android Chrome では出力デバイスの一覧が不完全で、権限がないとラベルが空、Bluetooth の切り替えで `devicechange` も来ないため当てにならない |
| B. 手動スイッチ (採用) | 「イヤホン使用中」。初期オフ、オンで保存 | オフなら読み上げ中は聞き取りを止める (安全側)。オンなら聞き取りを続ける |
| C. 常に聞き取り続ける | 常にエコー対策だけに頼る | 採用せず。スピーカーだと自分の訳を訳し続ける恐れがある |

なお、返事の英文を自分で読んだときの判定 (`isOwnReplyEcho`) は変わらず働きます。

## 費用 (us-west-2)

| 項目 | 1 時間あたり |
|---|---|
| Transcribe Streaming (24 USD / 1,000 分 相当の 1.44 USD/時間) | 約 $1.44 |
| Polly neural (日本語の約 2 万字/時間として) | 約 $0.30 |
| Bedrock Nova Micro (1 セグメント約 300 トークン) | 1 セント未満 |
| 合計 | 約 $1.8/時間 (1 ドル 155 円で約 280 円) |

2 時間で約 $3.6 (約 560 円)。速さ優先は Nova Micro を使わないので、合計は少し下がります。

## 案 B: サーバー側パイプライン (未実装)

ブラウザは動かすたびに 3 サービスと別々に通信します (Transcribe、Bedrock、Polly)。端末の通信が不安定だと遅れが増えます。案 B は、`InterpretEngine` をそのまま Lambda または Fargate に置き、ブラウザとは WebSocket 1 本で、上りは PCM、下りは日本語 PCM と字幕にする方式です。

- 利点: 端末から外への通信が 1 本になる。AWS 内の通信は低遅延。API キーに相当するものを端末に置かない (今は Cognito の権限をブラウザに出している)。
- 欠点: 常時接続のサーバーの費用と運用、WebSocket の再接続、API Gateway WebSocket の 10 分接続時間制限 (再接続設計が必要)。
- 移すときに必要な作業: `deps.synth` と `deps.translator` をサーバー側の実装に差し替え、`player` を WebSocket 送信に差し替えるだけ。区切りと速さの規則は共通です。
- 今回は、まずブラウザ直結で遅れを測ってから判断するため実装していません。

## 調査メモ (採用しなかったもの)

- Chrome のオンデバイス音声認識 (`SpeechRecognition` の `processLocally`) と Translator API (オンデバイス翻訳): 実装していません。Android の Chrome で使えるか、英語と日本語のモデルが入るか、実機で確かめられていません。使えれば通信ゼロで遅れが最小になる可能性があるので、実機確認の候補です。
- Nova Sonic: 日本語に対応していません。
- Polly の双方向ストリーミング: generative 音声だけで、日本語の generative 音声がありません。区切りごとの `SynthesizeSpeech` (PCM) にしました。
- Transcribe の翻訳つき同時認識はありません。

## 実機 (Android + イヤホン) で確かめること

- [ ] 英語の講演を聞かせ、文末から日本語が始まるまでの遅れが体感で 2 秒前後か。
- [ ] 長い発話で遅れが積み上がらないか。積み上がったとき、速さが上がって句が捨てられ、追いつくか。
- [ ] 110-140% の速さで聞き取れるか。句の間が途切れて不自然でないか。
- [ ] 速さ優先とバランスと正確さ優先で、聞きやすさと誤訳がどう違うか。
- [ ] 固有名詞 (re:Invent、AgentCore、Bedrock、Kiro) の読みが通じるか。
- [ ] イヤホンスイッチオフで、有線・Bluetooth とも、日本語の読み上げ中のマイクが止まり、日本語を英語として拾わないか。
- [ ] イヤホンスイッチオンで、Bluetooth (通話モード HFP に切り替わる) でも、読み上げ中に英語を拾い続けるか。音質が通話品質に落ちて聞きにくくないか。
- [ ] スピーカーのまま (イヤホンなし) でスイッチをオンにすると、どれほど自分の訳を拾うか。
- [ ] 画面を消す、別アプリに切り替えると止まるか。電池の減り方。
- [ ] 回線が悪いとき (会場の Wi-Fi、モバイル) の遅れ。Nova Micro が失敗して Amazon Translate に切り替わる様子。
- [ ] Chrome のオンデバイス `SpeechRecognition` と Translator API が使える端末か。
