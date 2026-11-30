# 元リンク (公式カタログへのリンク) の調査と方針

調査日: 2026-11-23。スクリプト: `web/scripts/probe-catalog-links.mjs` (ヘッドレス Chromium、1.5 秒間隔、ログイン・認証・ボット対策の回避なし、カタログ トップ 1 回、JSON 1 ページ、リンク候補 4 回と追加確認 3 回のみ)。生ログは `.scratch/probe/probe.json` とスクリーンショット。

## 結果

(a) 公開 JSON (`POST https://catalog.awsevents.com/api/sessions`) の項目には `sessionID` (例 `1790358226847001iyKh`)、`externalID`、`code` (例 `AIM301-R1`)、`es_metadata_id` があるが、URL を表すフィールド (url, link, slug 等) はない。`sessionID` を使った個別ページの公開 URL は確認できなかった。
(b) 個別表示の候補 `#/session/<sessionID>` は一覧のままで該当セッションは出ない (タイトル不一致)。コード検索の `?search=<コード>` は、検索欄に値が入りその語で絞り込まれる (`?search=AIM301` で検索欄 `AIM301`、結果にコードが出る。`?search=AIM301-R1` は 1 件、小文字 `aim301` も可)。`#/search/`、`?q=`、`?search.sessiontype=&search=` は絞り込まれない。

## 採用方式

個別 URL (不可) > **コード検索ディープリンク (採用)** > コピー ボタン + トップ (不要になったため未実装)。

`https://registration.awsevents.com/flow/awsevents/reinvent2026/eventcatalog/page/eventcatalog?search=<code>`

- `web/src/core/link.ts` の `sourceLink(event|code)` (純関数、コード形式を検証、不正なら null)。
- 画面: `Results.tsx` の各候補に「公式カタログで見る」 (Lucide ExternalLink、`target="_blank" rel="noopener noreferrer"`)。
- ICS: `URL:` と `DESCRIPTION` に追加。CSV は列 `title,start,end,venue,room` のまま (re:Translate の取り込みを壊さないため)。
- events.json の再取得は不要 (code から導出できる)。API (Lambda) も変更なし: コードはすでに応答にあり、純関数でクライアント導出できるため。

## 制約

- カタログの URL 形式はサイト側の変更で変わりうる。変わった場合は `probe-catalog-links.mjs` を再実行する。
- 繰り返し枠 (`-R1`, `-R2`) は完全一致コードで 1 件に絞れる。検索は部分一致のため、短いコードは複数件になりうる。
- 検索結果はカタログの公開状況による (未公開のセッションは出ない)。
