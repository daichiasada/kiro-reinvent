# 会場・フロア図の出典

個人利用 (チーム内でログインして見る用途) のため、以下の公開 PDF から画像を作成して取り込んだ。いずれもログインなしで公開されているファイル。著作権は各社に帰属する。再配布や公開はしないこと。

取得日: 2026-11-22

| 会場 | 取り込んだ図 | 出典 (公式) |
|---|---|---|
| キャンパス全体 | 会場とホテルの配置図 | [AWS re:Invent 2026 Venues and Hotels](https://registration.awsevents.com/flow/awsevents/reinvent2026/venueshotel/page/venuehotel) の「Download」([PDF](https://static.rainfocus.com/awsevents/reinvent2026/static/staticfile/staticfile/CampusMap%20%281%29_1781251537990001Fr4N.pdf)) |
| The Venetian | Level 1〜5、Expo 入口と駐車場 | [The Venetian Expo General Contractor & Production Guide](https://www-cloud.venetianlasvegas.com/content/dam/vlv/meetings/downloadable-pdfs/general-contractor-guide.pdf) の 27〜31・34 ページ |
| MGM Grand | Conference Center Level 1〜3 | [MGM Grand Conference Center Facilities Guide](https://static.mgmresorts.com/content/dam/MGM/mgm-grand/meetings/facilities-guide/mgm-grand-meetings-conference-center-facilities-guide.pdf) の 4・7・9 ページ |
| MGM Grand | 館内マップ (カジノ階) | [MGM Grand Property Map](https://static.mgmresorts.com/content/dam/MGM/mgm-grand/property-maps/mgm-grand-property-map.pdf) |
| Wynn | Ballrooms・会議室 | [Wynn Capacity Chart](https://cdn.wynnresorts.com/image/upload/v1745933229/visitwynn_pdfs_files/Wynn_Capacity_Chart.pdf) の 2 ページ |
| Wynn | 館内マップ | [Wynn Property Map](https://cdn.wynnresorts.com/image/upload/visitwynn_pdfs_files/PropertyMap.pdf) |
| Encore | Ballrooms・会議室 (2 階) | [Encore Capacity Chart](https://cdn.wynnresorts.com/image/upload/v1745932355/visitwynn_pdfs_files/Encore_Capacity_Chart.pdf) の 2 ページ |

## 取り込めなかった会場

- **Caesars Forum / Caesars Palace:** 公式サイト (caesars.com) が自動アクセスを拒否する (403) ため、取得していない。アクセス制限は回避しない方針とした。手元のブラウザで公式のフロア図を開き、アプリの「＋ フロア図を追加」からスクリーンショットを追加して使う。

## 会場リストの更新

公式キャンパスマップに合わせて、会場は Encore、Wynn、The Venetian、Caesars Forum (会場のみ)、Caesars Palace、MGM Grand の 6 か所にした。Mandalay Bay は 2026 年の会場に含まれていないため、地図から外した。

## 再生成

`.scratch` で PDF を取得し、PyMuPDF でページを画像化・トリミングして S3 の `floormaps/<venue>/` に配置した (保存期限 30 日のライフサイクルあり)。
