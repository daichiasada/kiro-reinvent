# アプリ内の閲覧専用共有の設計判断

> **状態**: 実装は完了 (データ源、変更ガード、パスコードだけの入口、閲覧専用のタイムライン画面、旧 `/ref/` と旧スナップショット共有の廃止 (配信を止めるだけ)、文書)。本番にデプロイ済み。実在する共有でのブラウザの通し確認は、所有者の確認待ち。旧共有の保存データの削除は未実行で、別の明示的な確認を待つ。

## 目的

共有の相手が見るのは、作成者が普段操作しているタイムライン画面そのままの参照専用版にする。専用の画面を別に作らず、スナップショットの機能も持たない。一部の情報 (非表示にした項目、ごみ箱) だけを例外として出さない。画面を二重に作ると、UI の確認も二重になるため。パスコードだけで入る経路にし、サインインは求めない。

範囲は最小にする。足すのは「データ源の切り替え」と「変更を止めるガード」だけで、通常のサインイン済みアプリには何も変えない。

## 判断一覧

コードを読んで確かめた結果、D2、D3、D6、D7 は次の補正を入れた。ほかは元の決定のまま。

| # | 論点 | 決定 | 補足 |
|---|---|---|---|
| D1 | 入口 | ハッシュ経路 `/#/shared/<共有ID>`。`main.tsx` が `App` をマウントする前にハッシュを見て、合えば `SharedApp` をマウントする。Authenticator と Shell の副作用 (`resumeSharing`、`maybeAutoBackup`、`purgeExpired`) は走らない。経路が変わったら `location.reload()` で 2 つの世界を混ぜない | 現状の `main.tsx` は `loadConfig` -> `Amplify.configure` -> `<App/>`。`Amplify.configure` はネットワークを使わないので、共有の経路でも呼んでよい |
| D2 | 同じ部品 | 実物の `TimelineView` に `shared` を渡し、既存の `imported` (読み取り専用) モードを `readOnly = !!imported \|\| !!shared` に広げる。`!imported` の判定は `!readOnly` に置き換える | **補正**: `TimelineView` は `lib/aws` (`errorMessage`)、`lib/events`、`lib/timeline/actions` を静的に import している。そのため `SharedApp` 全体の import 先を禁止モジュールで縛ることはできない。縛るのは共有用に新しく書くファイル (`readonlySource.ts`、`sharedShim.ts`) だけにし、`TimelineView` 側は D7 の実行時ガードで守る |
| D3 | データ源 | `lib/shareSync/readonlySource.ts` (純粋な TS)。旧 `src/ref/data.ts` の `makeApi`、`ApiError`、`toTimelineItem` を移し、共有 ID の解析、`loadShared`、`makePhotoResolver` を足した。`src/ref/data.ts` は FEAT-004 で消すまで再 export する | `loadShared` は日を同時 4 件まで読む。`stale` なら manifest から読み直す (最大 2 回)。1 件失敗したら、ほかの要求が止まるのを待ってから失敗を返す (やり直しと重ならないように)。`TimelineData` 互換の殻 (blobs、entries などを空にしたもの) は画面を組み込むときに作る |
| D4 | 写真 | `PhotoSource` に `resolve?: () => Promise<string>` を足し、画面に近づいたときと開いたときだけ呼ぶ。内容ハッシュで重複を取り除く。署名付き URL -> fetch (`credentials: 'omit'`、`cache: 'no-store'`) -> blob -> object URL。`dispose()` で全部 revoke | `makePhotoResolver` は実装済み。`PhotoSource` の変更は次の作業 |
| D5 | 詳細の本文 | 共有専用の表示部品は持たない。会話の詳細は所有者と同じ `ConvBody`、字幕の詳細は同じ `OpDetail` (`CaptionsBody`) で出し、データだけを投影から渡す。`TimelineView` は共有でも `sharedShim` の `TimelineData` を `TimelineDetail` に渡す。出さないのは変更と端末依存の操作だけ (下の対応表)。`MakeSummary` (要約を作る) はマウントしない | 当初は `SharedExtras.tsx` に別の表示を書いていたが、所有者の画面と見た目が違った (会話が 1 つの文字のかたまりになった)。同じ部品に替えて `SharedExtras.tsx` を削除した |
| D6 | IndexedDB に触れない | 4 つの open 関数 (`lib/db.ts`、`lib/oplog/db.ts`、`lib/timeline/locLog.ts`、`lib/handson/db.ts`) の `indexedDB.open` の直前に `assertWritable()` を置いた | **補正**: 呼び出しは Promise の executor の中にあるので、投げると reject になり、その reject が `dbPromise` に残る。閲覧専用は 1 回きりのモードなので問題ない。同期の例外にはならず、呼び出し側の `await` が受ける |
| D7 | 変更ガード | `lib/readonly.ts` (`setReadOnlyMode`、`isReadOnlyMode`、`assertWritable`)。前記の 4 か所と、`lib/aws.ts` の `credentials()` と `myIdentityId()` に 1 行ずつ | **補正**: `ddb()`、`s3()` などのクライアントは遅延生成で、認証情報は `credentials()` を通る。入口はここ 1 つなので、クライアントごとには置かない。`lib/dedupe.ts`、`lib/rag.ts`、`orient/main.tsx` は `fetchAuthSession` を直接呼ぶが、閲覧専用の経路からは到達しない (`TimelineView` は import しない)。守りを増やさず、記録だけする |
| D8 | 除外 | 非表示とごみ箱だけ。`shareHidden` は無視する (保存データにある分は読み流す)。画面の「共有に出さない」とカテゴリ切り替えは後で消す | 投影は構築時に除外済み (`project.ts`) |
| D9 | 所有者の管理画面 | 今の位置のまま。`TimelineShare` は同期共有の管理だけにし、旧スナップショットの UI を消す。リンクは `${origin}/#/shared/<共有ID>` | 次以降の作業 |
| D10 | `/ref/` の廃止 | `src/ref`、`web/ref/index.html`、CloudFront の `/ref` の振る舞いを消す。送信済みの `/ref/#<uuid>` は `main.tsx` が `/#/shared/<uuid>` に付け替える (`legacyRefHash`) | 判断が要るのはここだけ。FEAT-004 |
| D11 | 旧スナップショットの終了 | 旧共有の Lambda はどの経路にも「この共有は終了しました」を返し、DynamoDB と S3 を読み書きしない。`ShareTable`、`ShareBucket` は残す。保存データの削除は別の確認つき手順 | FEAT-004 以降 |
| D12 | Service Worker | 存在しない (`serviceWorker` の登録はコードにない)。manifest だけ。`readonly-guard-check.mjs` が `serviceWorker.register` と `caches.open` が入らないことを見張る | 共有データは `/share-sync-api/*` (キャッシュなし) と署名付き URL だけから来る |
| D13 | CSP と CORS | 本体の `index.html` に CSP はないので `connect-src` の変更は要らない。同期用バケットの CORS は `https://*.cloudfront.net` の GET を許可済み。CSP を本体に足すときは `connect-src` に S3 の署名付き URL の配信元を足す | |
| D14 | AI と写真 | sharesync、mcp-share、`rts_` トークン、投影のスキーマ、公開の手順は変えない | `test:sharesync` 19、`test:mcpshare` 18 を保つ |

## 所有者の画面と共有の画面の対応 (見た目を 1 つに保つ)

方針: 共有は「普段の画面を読み取り専用で出す」だけ。画面の部品は 1 つで、共有専用の表示は持たない。違うのは、データの出どころ (投影) と、変更や端末依存の操作を出さないことだけ。

| 所有者の画面の要素 | 共有 | 理由 |
|---|---|---|
| 日付タブ、種類の絞り込み、時刻の表示切替、一覧の各カード (セッション、写真、メモ、滞在、移動、会話、字幕、質問ほか) | 同じ部品で表示 | 閲覧のみ |
| 会話の詳細 (`ConvBody`: 発言ごとのカード、あなた/相手、言語、時刻、原文と訳、見出し「N から M 発話」、さらに表示) | 同じ部品で表示 | 投影の `conversations` を `ConvSession` にして渡す。相手の名前は投影にないので、相手の名前を登録していた会話でだけ、見出しの「相手: ...」と相手の行の名前が出ず「相手」になる |
| 字幕の詳細 (`CaptionsBody`: 時間、字幕の行数、撮影、要約、字幕の本文、写真つきの本文、撮影した写真の詳細へのボタン、開始時刻の注記) | 同じ部品で表示 | 投影の `captionText` と `summaries` を渡す。`getCaptionText` (端末内) は読まない |
| 一覧カードの字幕の抜粋と要約、会話の題名 (AI 要約)、「要約なし」 | 同じ部品で表示 | `sharedShim` が `excerpts`、`summaries`、`convs` を渡す |
| 「操作の記録を表示」の切り替え | 隠す | 端末の設定。共有では常に表示 (所有者の初期値と同じ)。操作の項目と「字幕・翻訳」の絞り込みも出る 。ただし共有に詳細がない操作 (音声、推薦、レポート、アナウンス、翻訳) は `sharedShim` で一覧から外し、字幕の記録だけ残す |
| 共有が大きさの上限で削られたときの注記 | 共有の画面だけに出す | 会話と字幕の詳細に「一部の本文を省略しています」(`tl-trunc-note`) を出す。`truncated` は `loadShared` が立てる |
| 報告書を作る、共有リンク、ここにいた、書き出し・共有 | 隠す | 変更または端末の機能 |
| 要約を作る (`MakeSummary`)、まとめて要約 (`SummaryBatch`) | 隠す | AI の呼び出しと保存 |
| 字幕の詳細のセッションの紐づけ (`RunSessionLink`)、字幕を開く | 隠す | 紐づけは保存の変更。字幕を開くは端末内の画面への移動 |
| 詳細の編集、時刻の修正、セッションへの付け外し、代表写真の変更、非表示、削除 | 隠す | 変更 |
| 詳細の地図で見る、自分の記録で見る | 隠す | 端末内の位置の記録を開く |
| 非表示の件数の表示 | 隠す | 非表示の項目は投影に含めない |
| 参加しましたか? (参加済み、見送り) | 隠す | 変更 |
| 位置が取れなかった時間 | 出ない | 端末内の位置の記録から作るため、投影にない |
| 字幕の「AR カメラ」「終わり方」の行 | 出ない | 投影に事実がないため。誤って「使わなかった」と出さないように行ごと外す |
| 操作の記録の詳細 (翻訳、音声、アナウンス、おすすめ、報告書) | 見出しだけ | 投影に操作の記録の本文はない。一覧にタイトルは出る |
| 字幕の本文がない (保存しない設定、または上限で落ちた) | 本文欄を出さない | 所有者の「本文は保存されていません」は端末の設定の説明なので、共有では出さない |

### 見つけた違い (今回の修正)

意図した違い: 上の表で「隠す」「出ない」としたもの。

意図しない違い (修正済み):

1. 会話の詳細が、発言ごとのカードではなく 1 つの文字のかたまり (`<details>`) だった。
2. 字幕の詳細が、要約、行数、写真つきの本文を出さず、別の `<details>` だった。
3. 操作の項目 (字幕、翻訳、音声、アナウンス、おすすめ、報告書) と「字幕・翻訳」の絞り込みが共有では出なかった (`showOps` の初期値が共有だけ false)。所有者の初期値は出す。
4. 会話カードの題名が要約の題名として扱われず、「要約なし」の行もなかった (`convs` が空だったため)。

### 投影のスキーマ

変更なし (`SHARE_SYNC_VERSION` は 1 のまま、項目も増やしていない)。共有の画面側で、すでに入っている `conversations`、`captionText`、`summaries` を所有者の部品に渡す形に変えただけ。すでに同期した共有は、再同期なしでそのまま新しい見た目になる。デプロイ (web の配信) だけ要る。

## 触れたメインアプリのファイル (フェーズ 1-2)

| ファイル | 変更 |
|---|---|
| `web/src/lib/readonly.ts` | 新規。旗とガード (import なし) |
| `web/src/lib/db.ts` | `indexedDB.open` の前に `assertWritable('db')` |
| `web/src/lib/oplog/db.ts` | 同上 (`'oplog/db'`) |
| `web/src/lib/timeline/locLog.ts` | 同上 (`'timeline/locLog'`) |
| `web/src/lib/handson/db.ts` | 同上 (`'handson/db'`) |
| `web/src/lib/aws.ts` | `credentials()` と `myIdentityId()` の先頭に `assertWritable` |
| `web/src/lib/shareSync/readonlySource.ts` | 新規。データ源 |
| `web/src/ref/data.ts` | API の部分を `readonlySource.ts` から再 export (フェーズ 4 で `src/ref/` ごと削除) |
| `web/scripts/readonly-source-check.mjs` | `ref-viewer-check.mjs` を置き換え |
| `web/scripts/readonly-guard-check.mjs` | 新規。ガードの検査 |
| `web/package.json` | `build` の検査列と `check:*` を更新 |

## 触れたメインアプリのファイル (フェーズ 3)

| ファイル | 変更 |
|---|---|
| `web/src/main.tsx` | `#/shared/<uuid>` なら `setReadOnlyMode()` の後に `SharedApp` だけを動的 import (Amplify、設定、`App.tsx` は経路に入れない)。`/ref/#<uuid>` は付け替え。共有に入る、出る、別の共有に移るときは `location.reload()`。通常の `App` も動的 import に変更 |
| `web/src/views/SharedApp.tsx` | 新規。パスコード画面、`loadShared`、ReadOnly の帯、`<TimelineView shared>` |
| `web/src/views/sharedShim.ts` | 新規。共有の投影を `TimelineData` の形にする (記録は空) |
| `web/src/views/TimelineView.tsx` | 任意の `shared` prop。`!imported` の判定を `readOnly` に置き換え。共有では `loadTimeline`、`takeTimelineRequest`、書き出し、非表示の表示切替を使わない |
| `web/src/views/TimelineDetail.tsx` | `shared` prop。共有でも `ConvBody` と `OpDetail` を使う (字幕の本文と要約は `sharedCaption` で渡す)。`shareHidden` の注記とボタン (共有に出す/出さない) を削除 (D8) |
| `web/src/views/TimelineParts.tsx` | `PhotoSource.resolve`。`Photo` は近くに来たとき、`ZoomPhoto` は拡大するときに取得。Blob の経路は変えていない |
| `web/src/lib/shareSync/readonlySource.ts` | `SharedTimeline` 型を追加 |
| `web/scripts/readonly-guard-check.mjs` | 共有の入口が `App.tsx` に届かないこと、変更用の操作 (`data-testid`) が読み取り専用の条件の下にあることの検査を追加 |
| `qa/tests/ja.readonlyapp.spec.ts` | 新規。未実行 (サンドボックスに Playwright がない) |

import 時の副作用の確認: `SharedApp` から届く 98 ファイルの最上位に、IndexedDB を開く、localStorage に書く、ネットワークや Cognito を呼ぶ処理はない (関数の中にだけある)。

通常のアプリでは旗が立たないので、ガードは何もしない。フェーズが進むたびにこの表を更新する。

## 触れたファイル (フェーズ 4: `/ref/` と旧スナップショット共有の廃止。配信を止めるだけ)
保存データ (`ShareTable` の行、`ShareBucket` のオブジェクト) と、データを持つ CDK リソース (`ShareTable`、`ShareBucket`、`BackupBucket`、`ShareSyncTable`、`ShareSyncBucket`) は消していない。`removalPolicy` は変えていない (`RETAIN`)。

| ファイル | 変更 |
|---|---|
| `web/src/ref/`、`web/ref/index.html`、`web/src/share/`、`web/share/index.html` | 削除。`vite.config.ts` の `ref`、`share` の入口も削除 |
| `web/src/views/shared.css` | `src/share/share.css` から、パスコード入力画面の 2 クラスだけを残して移した |
| `web/src/lib/share.ts`、`shareMarkdown.ts`、`shareRef.ts` | 削除。パスコードの関数と上限だけを `lib/shareSync/passcode.ts` に移した |
| `web/src/lib/timeline/load.ts`、`export.ts`、`types.ts` | `sharePhotos`、`toShareItems` を削除。`Override.shareHidden` は型だけ残し、`@deprecated` で無視と明記 (保存済みデータの型のため) |
| `web/src/views/TimelineShare.tsx` | 同期共有の管理シートだけに書き直し (旧一覧、プレビュー、カテゴリは削除)。`TimelineView.tsx` の呼び出しを props 2 つに |
| `web/src/views/TimelineSyncShare.tsx` | 旧共有の「発行し直し」(`prefillTitle`) と見出しの「(新)」を削除 |
| `web/src/lib/shareSync/shares.ts` | 共有 URL を `${origin}/#/shared/<id>` に |
| `web/src/views/timeline.css` | 旧プレビュー用のスタイルを削除 |
| `web/scripts/share-check.mjs` | 削除 (`build` と `check:share` から外した)。パスコードと題名の長さの確認は `sharesync-shares-check.mjs` に移した |
| `web/scripts/sharesync-shares-check.mjs` | `src/ref` の import 検査を削除 (閲覧側の規則は `readonly-guard-check.mjs`)。`--dist` は `dist/ref`、`dist/share` が無いことの確認に変更 |
| `web/scripts/backup-check.mjs`、`exif-check.mjs` | 削除したファイルを見ていた箇所を `shareSync/project.ts` などに付け替え |
| `infra/lambda/share/index.ts` | 全経路 (`/share-api/<id>`、`/md`、`/llms.txt`、`/index.md`) が HTTP 200 で「この共有は終了しました」だけを返す。DynamoDB、S3、環境変数に触れない。`ShareFn` の IAM 権限と環境変数はそのまま (保存データの削除手順で絞れる) |
| `infra/lib/translator-stack.ts` | `RefRewrite`、`ShareRewrite` と `/ref`、`/ref/*` の振る舞いを削除。`/share/`、`/ref/` は既定の振る舞いに落ち、403/404 は `/index.html` になる。`/share-api/*`、`/share-sync-api/*` は残す |
| `infra/test/ref-test.mjs` | 削除 (使い捨てスタック向けの旧確認)。`test/share-test-stack.ts` は残し、旧 Lambda を載せるだけ |
| `infra/test/share-ended-local.mjs`、`package.json` (`test:share`) | 新規。旧 Lambda の全経路と、AWS SDK を import しないことの確認 |
| `infra/scripts/orient-check.ts` | `/share`、`/ref` の書き換えが残っている確認を、消えている確認に変更 |
| `qa/tests/` | `ja.share`、`ja.reference`、`ja.llmstxt40`、`ja.aimd` を削除。`ja.photometa39` の US319 と `ja.timelinethumbs` の US218 を削除。`ja.sharesync` を `/#/shared/<id>` に付け替え。すべて未実行 |

`cdk synth` を `main` と比べた結果: 消えたのは `ShareRewrite`、`RefRewrite` (CloudFront Function) だけ。変わったのは `Distribution` (振る舞いと関数の関連付け) と `ShareFn` (コードの hash)。データを持つリソースの `DeletionPolicy` は変わらない。

## 触れたメインアプリのファイルの最終一覧

通常のサインイン済みアプリで挙動が変わりうる (または変わらないことを確かめるべき) ファイルは次のとおり。`main.tsx` と `TimelineView` 系以外は、旗が立つまで何もしないガード 1 行か、型の整理だけ。

| 区分 | ファイル |
|---|---|
| 入口 | `web/src/main.tsx` (共有ハッシュの分岐、`/ref/` の付け替え、`App` の動的 import) |
| 共有専用 (新規) | `web/src/views/SharedApp.tsx`、`sharedShim.ts`、`shared.css`、`web/src/lib/readonly.ts`、`lib/shareSync/readonlySource.ts`、`lib/shareSync/passcode.ts` |
| 通常画面と共用 | `web/src/views/TimelineView.tsx`、`TimelineDetail.tsx`、`TimelineParts.tsx` (`shared` / `resolve` の追加、`!imported` を `!readOnly` に)、`TimelineShare.tsx` (同期共有の管理だけに)、`TimelineSyncShare.tsx`、`views/timeline.css` |
| ガード 1 行 | `web/src/lib/db.ts`、`lib/oplog/db.ts`、`lib/timeline/locLog.ts`、`lib/handson/db.ts`、`lib/aws.ts` |
| 整理 (型と関数) | `web/src/lib/timeline/load.ts`、`export.ts`、`types.ts` (`sharePhotos`、`toShareItems` を削除、`Override.shareHidden` は型だけ残す)、`lib/shareSync/shares.ts` (共有 URL) |
| 削除 | `web/src/ref/`、`web/ref/`、`web/src/share/`、`web/share/`、`lib/share.ts`、`shareMarkdown.ts`、`shareRef.ts` |
| インフラ | `infra/lambda/share/index.ts` (終了の応答だけ)、`infra/lib/translator-stack.ts` (`RefRewrite`、`ShareRewrite`、`/ref` の振る舞いを削除) |
| 検査 | `web/scripts/readonly-source-check.mjs`、`readonly-guard-check.mjs`、`sharesync-shares-check.mjs`、`infra/test/share-ended-local.mjs` ほか (上の表) |

## リスク

- **(a) 所有者のデータに触れる**: 4 つの IndexedDB の入口と AWS の認証情報の入口にガードを置いた。共有用の新しいファイルは、禁止モジュールを import しないことを検査で見張る。
- **(b) 通常アプリの退行**: ガードは旗が立つまで何もしない。`readonly-guard-check.mjs` が「旗の前は投げない」を検査する。
- **(c) 画面の二重管理**: 専用 UI を作らず、実物の `TimelineView` を使う (D2)。
- **(d) 写真の数**: 画面に近づいたときだけ要求する (D4)。
- **(e) 古いリンク**: `/ref/#<uuid>` を付け替える (D10)。
- **(f) 同期の途中で内容が変わる**: `stale` なら manifest から読み直す。2 回で止める。

## デプロイしないと確かめられないこと

> デプロイは済んだが、以下は実在する共有でまだ確かめていない。最初の通し確認は所有者の確認待ち。

- CloudFront の経路 (`/#/shared/<id>` が本体の `index.html` を返すこと、`/ref/` が本体に落ちること)。
- 実ブラウザで、Cognito のサインイン画面が出ないこと。
- 実ブラウザで、IndexedDB が開かれないこと (開発者ツールの Application で確認)。
- 署名付き写真 URL の取得と CORS。
- Service Worker は存在しないので、確かめる対象がない。
- 実ブラウザでの Playwright の確認 (`qa/tests/ja.readonlyapp.spec.ts`、`ja.sharesync.spec.ts` は書いただけで未実行)。
- デプロイ済みの `ShareFn` が全経路で「この共有は終了しました」を返すこと。
- `/ref/#<uuid>` の付け替えが実ブラウザで働くこと (`/ref/` が本体の `index.html` に落ちる前提)。
- 共有ページが PC 幅の `.app` / `.view` の中で崩れないこと、`hashchange` での再読み込み。
- 取り消した共有で取り消しの文言が出ること。
- AI 用 URL (`llms.txt`) と MCP の `get_photo` がデプロイ後も動くこと (コードは変えていないが、CloudFront 経由では未確認)。

## 検証 (ここで実施したこと)

- `web` の `npm run build` (tsc、全 check、vite build、dist の検査)。
- `readonly-source-check.mjs`: ヘッダー、パスコードが URL に入らないこと、ハッシュ解析、`loadShared` (順序、同時数、stale、truncated)、写真の取得の重複排除と revoke。
- `readonly-guard-check.mjs`: 旗、import 先、各入口のガード、Service Worker と Cache API。`readonlySource.ts` に `../db` や `aws-amplify/auth` の import を足すと失敗することを確認し、元に戻した。
- `infra`: `check`、`test:mcp` 16、`test:sharesync` 19、`test:mcpshare` 18。

## デプロイの手順

`deploy.sh` は web をビルドしてから `cdk deploy` を 1 回実行する。web は `DeploySite` (`BucketDeployment`) がインフラと同じ `cdk deploy` で配るので、インフラと web を別の順で出すことはできない。この変更では `ShareFn` のコード、CloudFront の振る舞い (`/ref`、`/ref/*` の削除) と関数 (`RefRewrite`、`ShareRewrite` の削除)、web が変わる。データを持つリソースは変わらない。

```bash
cd translator
./deploy.sh        # web の build -> cdk deploy (これまでと同じ)
```

デプロイ前に `cd infra && npx cdk diff -c region=us-west-2` を見て、`ShareTable`、`ShareBucket`、`BackupBucket`、`ShareSyncTable`、`ShareSyncBucket`、`McpTokenTable` に `[-]` や `[~]` (置き換え) が出ていないことを確かめる。出ていれば止める。

### デプロイ後の手で行う確認

1. 同期共有を 1 件作り (または既存のものを使い)、プライベートウィンドウで `https://<AppUrl>/#/shared/<共有ID>` を開く。パスコード入力が出て、サインイン画面は出ない。入力するとタイムラインが出る。
2. 所有者がサインインしているブラウザで同じリンクを開く。パスコードの画面になり、サインイン後の端末内データ (メモ、写真、タイムライン) が変わっていない。普通の `/` に戻ると、いつもの画面で動く。
3. 古い `https://<AppUrl>/ref/#<共有ID>` が `/#/shared/<共有ID>` に付け替わる。
4. 古い `https://<AppUrl>/share/#<id>` は本体のサインイン画面に着く (付け替えはない)。`https://<AppUrl>/share-api/<id>` と `/share-api/<id>/md`、`/llms.txt`、`/index.md` は HTTP 200 で「この共有は終了しました」を返す。
5. AI 用 URL (`/share-sync-api/ai/<token>/llms.txt`) と MCP の `get_photo` が動く。
6. 取り消した共有を開くと、取り消しの文言が出る。
7. 開発者ツールの Application で、共有ページを開いたシークレットウィンドウに IndexedDB の `retranslate` などが作られていない。

### ロールバック

web とインフラを前のコミットに戻して再デプロイする (`git revert` した上で `./deploy.sh`)。この変更ではデータを削除していないので、戻したあとは旧 `/ref/`、旧 `ShareFn` がそのまま使える。ただし、下の削除手順を実行したあとは旧共有のデータは戻らない (バックアップを取った場合を除く)。

## 退役とデータ削除の手順 (別途、明示的な確認のあとで実行)

> **ここに書いたコマンドは、どれも実行していない。** この変更の作業では、削除、`aws` の実行、デプロイ、push を行っていない。以下は、所有者が内容を確認し、実行してよいと明示的に伝えたあとにだけ実行する手順の記録である。取り消しはできない操作を含む。

### 資源名の調べ方

CDK は物理名を指定していないので、テーブルとバケットの実名は CloudFormation が生成する。`outputs.json` に載っているのは `UserPoolId`、`AppUrl`、各 Function URL、`Region` だけで、`ShareTable` と `ShareBucket` の名前はない。スタック名は `ReInventTranslator`、リージョンは `us-west-2`。論理 ID は `ShareTable` (合成後は `ShareTable67235220`)、`ShareBucket` (`ShareBucket665AA2C6`)。

```bash
export AWS_REGION=us-west-2
aws cloudformation describe-stack-resources --stack-name ReInventTranslator \
  --query "StackResources[?starts_with(LogicalResourceId,'ShareTable')||starts_with(LogicalResourceId,'ShareBucket')||starts_with(LogicalResourceId,'ShareFn')].[LogicalResourceId,ResourceType,PhysicalResourceId]" --output table
SHARE_TABLE=<ShareTable の PhysicalResourceId>
SHARE_BUCKET=<ShareBucket の PhysicalResourceId>
```

`ShareSyncTable`、`ShareSyncBucket`、`BackupBucket`、`McpTokenTable` は同期共有、バックアップ、旧 MCP が使っている。**ここでは一切触れない。** 名前を取り違えないよう、`SHARE_TABLE` と `SHARE_BUCKET` を設定する前に表の論理 ID をもう一度見る。

### 1. 棚卸し (読むだけ)

```bash
aws dynamodb scan --table-name "$SHARE_TABLE" --select COUNT
aws s3 ls "s3://$SHARE_BUCKET/share/" --recursive --summarize
```

`ShareTable` の主キーは `pk` (所有者の identityId) と `sk`、`byShareId` の GSI。

### 2. 退避 (任意。削除の前に取る)

```bash
aws s3 sync "s3://$SHARE_BUCKET/" ./share-bucket-backup/
aws dynamodb scan --table-name "$SHARE_TABLE" > share-table-backup.json
```

退避したファイルにはパスコードのハッシュとソルト、共有された記録の中身が入る。保管場所に注意し、不要になったら消す。

### 3. 削除 (取り消しはできない)

```bash
# 旧共有のスナップショット (share/ の下だけ)
aws s3 rm "s3://$SHARE_BUCKET/share/" --recursive

# 旧共有の行。1 件ずつ (キーは棚卸しで確かめた値を使う)
aws dynamodb delete-item --table-name "$SHARE_TABLE" \
  --key '{"pk":{"S":"<pk>"},"sk":{"S":"<sk>"}}'

# 全件を消すとき: 主キーだけを取り出し、25 件ずつ batch-write-item に渡す
aws dynamodb scan --table-name "$SHARE_TABLE" --projection-expression "pk, sk" --output json \
  | jq -c '.Items[] | {DeleteRequest:{Key:.}}' \
  | split -l 25 - delete-batch-
for f in delete-batch-*; do
  jq -s --arg t "$SHARE_TABLE" '{($t): .}' "$f" > "$f.json"
  aws dynamodb batch-write-item --request-items "file://$f.json"   # UnprocessedItems が返ったら同じファイルをやり直す
done
```

`ShareBucket` はバージョニングを有効にしていない。`s3 rm` のあとは戻せない。

### 4. 資源を CDK から外す (3 のあとで、外すと決めたときだけ)

`translator-stack.ts` の現在の設定は、`ShareTable` が `removalPolicy: RemovalPolicy.RETAIN`、`ShareBucket` が `removalPolicy: RemovalPolicy.RETAIN` (合成後の `DeletionPolicy` も `Retain`)。つまり、`ShareTable`、`ShareBucket`、`ShareFn` をスタックのコードから消して `cdk deploy` しても、テーブルとバケットは AWS に残り、スタックの管理から外れるだけで、データは消えない (課金も続く)。消すのは、次のどちらか。

- 3 でデータを空にしたあと、AWS コンソールか `aws dynamodb delete-table --table-name "$SHARE_TABLE"`、`aws s3 rb "s3://$SHARE_BUCKET"` で手で消す。
- 先に `removalPolicy` を `DESTROY` (バケットは `autoDeleteObjects` も) に変えてデプロイし、そのあとコードから消す。2 段のデプロイが要る。

`ShareFn` (Lambda、`ShareFnLogs`、Function URL) は `RETAIN` ではないので、コードから消せばスタックが削除する。CloudFront の `/share-api/*` の振る舞いと、その原点も同時に外す。外すと `/share-api/<id>` は本体の `index.html` に落ち、「この共有は終了しました」ではなくなる。

外したあとに落とせる IAM の文 (`translator-stack.ts`):

- ブラウザ用ロールの `ShareOwnRows` (`dynamodb:PutItem`、`UpdateItem`、`DeleteItem`、`Query` を `ShareTable` に) と `ShareOwnObjects` (`s3:PutObject`、`DeleteObject` を `share/*` に)。この変更のあと、web はこれらを使わない。
- `ShareFn` の `ShareReadByShareId`、`ShareCountViews`、`ShareReadObjects`、および `SHARE_TABLE`、`SHARE_BUCKET` の環境変数。`ShareFn` は今は DynamoDB にも S3 にも触れないので、`ShareFn` を残す間も先にこの 3 文と環境変数だけ落とせる。

どの手順も、実行する前にもう一度所有者の確認を取る。

## 実機で確認できていないこと (一覧)

- 「デプロイしないと確かめられないこと」の全項目 (CloudFront の経路、実ブラウザでのサインイン画面の不出現と IndexedDB の不使用、署名付き写真 URL と CORS、`/ref/` の付け替え、取り消しの文言、AI 用 URL と MCP)。
- Playwright の仕様 (`ja.readonlyapp`、`ja.sharesync` ほか) は未実行。
- `cdk deploy` と `cdk diff` は未実行。
- 削除の手順の全コマンド。
