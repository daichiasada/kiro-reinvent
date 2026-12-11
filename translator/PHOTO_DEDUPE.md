# 重複した写真の整理 (Issue #39 第 2〜3 部)

## 方針
- 写真を勝手に消さない。Lambda は調べて報告を書くだけで、消すのは端末で、持ち主が選んだ写真だけ。
- 消すと言っても、まず 7 日のごみ箱に移す。

## 流れ
1. 取り込み、回転、トリミングのときに、端末が写真の `hash` (`sha256`、`dhash` 16 桁、`v`) を作る (`web/src/lib/photoHash.ts`)。古い写真はデータ管理から作る。
2. 「今すぐバックアップ」で、`hash` が data.json に入る。
3. 「重複した写真を探す」で DedupeFn (Function URL、AWS_IAM) を呼ぶ。Lambda は `backup/<identityId>/data.json` を読み、`backup/<identityId>/dedupe/report.json` だけを書く (`infra/lambda/dedupe/`)。
4. 端末が報告を読み、`DedupePanel` に出す。選んだ写真は `trash.ts` が 1 つのトランザクションでごみ箱へ移す。

## 検出 (`group.ts`)
- 完全に同じ: `sha256` が同じ。残す候補は最も古い写真。
- よく似た: `dhash` のハミング距離が 4 以下 (5 分割の鳩の巣バケットと union-find)。残す候補は最も大きいファイル。
- 字幕の近い写真: 60 秒以内で、見た目が近い字幕つきの写真。候補として出すだけで、初期は未選択。
- 照合データのない写真は数だけ報告する。

限界: JPEG 品質 40 以下のような強い再エンコードは距離が 4 を超えることがあり、見逃す。見逃しは削除されないだけ。

## 呼び出し元の特定
Function URL では Cognito の identity id が `requestContext` に入らない (`cognitoIdentity` が空、セッション名は固定)。そこで、クライアントが ID トークンを `x-id-token` で送り、Lambda が cognito-identity の `GetId` で identity id を得る。S3 のキーはこの id だけから作る (形式 `us-west-2:<uuid>` を検証)。トークンはログに出さない。IAM は `backup/*/data.json` の読み取り、`backup/*/dedupe/report.json` の書き込み、バックアップがないときに 404 を返すための `s3:ListBucket` だけ。Delete は持たない。

## ごみ箱
- データベースは v5 (`trash` ストアが増えるだけ)。行は `entries` の行に `deletedAt`、`purgeAt` (7 日後)、`deletedV` が付いたもの。
- 移す規則 (`trashPlan.ts`): 報告のあとで変わった写真 (大きさまたは SHA-256 が違う) は移さない。同じ組の最後の 1 枚は移さない (組が重なっていても全体で判定)。報告に無い id は移さない。
- 戻す: 同じ id、時刻、メモ、字幕、撮影時刻と位置、照合データ、rev、写真と元の写真のバイトのまま戻る。同じ id の行が entries にあれば上書きせず、ごみ箱に残す。メモが消えていたら、同じ id で作り直す。
- 完全に消えるのは、持ち主が「今すぐ完全に削除」を確認したときか、アプリを開いたときの自動削除。自動削除は、(1) 端末の時計が `purgeAt` を過ぎ、(2) 観測した時計で 7 日進み (1 回の起動で最大 2 日)、(3) その行が最後に成功したバックアップに入っている、の 3 つが揃ったときだけ。
- バックアップ: 行は `main.trash`、写真は `blobs/trash/<id>/`。Lambda と MCP は `main.entries` だけを読む。

## 確認
US320〜US326 ([qa/USER_STORIES.md](qa/USER_STORIES.md))。US326 はモックなしで本物の Lambda と S3 を通す。未確認は [qa/QA_REPORT.md](qa/QA_REPORT.md) の Issue #39 第 3 部。

## 共有との関係
閲覧専用の共有 (`/#/shared/<id>`) からは、重複整理 (`lib/dedupe.ts`、`DedupePanel`) に届かない。閲覧専用の旗が立つと、IndexedDB と Cognito の認証情報の入口がガードで止まるので、共有の閲覧者が Lambda を呼ぶことも写真をごみ箱へ移すこともない ([READONLY_APP_SHARE.md](READONLY_APP_SHARE.md) D6、D7)。
