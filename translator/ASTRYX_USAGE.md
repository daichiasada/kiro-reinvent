# Astryx usage

Version 0.7.17 (`@astryxdesign/core`, `@astryxdesign/theme-neutral`). Every component below was read with `npx astryx component <Name>` before use. This file lists what is actually used. It is updated by each feature.

## Components in use (after FEAT-001)

| Component | Where | Why |
|---|---|---|
| `Theme` | `src/main.tsx` | applies the `retranslate2` theme in dark mode |
| `BottomSheet` | `src/App.tsx` (その他 menu) | touch sheet for secondary navigation |
| `AlertDialog` | `src/App.tsx` (sign-out confirm) | confirmation for a destructive-ish action |
| `List`, `ListItem` | `src/App.tsx` (sheet rows) | rows with icon, label, description, selected state |
| `Divider` | `src/App.tsx` | separates account section |
| `Heading`, `Text` | `src/App.tsx`, `src/ui/AuthBrand.tsx` | typography from theme tokens |
| `Spinner` | `src/App.tsx` (lazy view fallback) | loading state |
| `Icon` | `src/ui/icons.tsx` | renders Lucide components with Astryx sizing and color |
| `Button`, `TextInput` | existing views | unchanged in FEAT-001; views are migrated in FEAT-002 and FEAT-003 |

Components that exist and were considered: AppShell, MobileNav, TabList/Tab, SegmentedControl, Card, Badge, Banner, Toast, Switch, Skeleton, EmptyState, IconButton, Section, Layout. They are for the views and are recorded when used.

## Custom implementations (exceptions)

| Where | What | Why it is custom |
|---|---|---|
| `src/App.tsx`, `.tabbar` in `styles.css` | bottom tab bar | Astryx has no bottom navigation. `TabList`/`Tab` place the icon beside the label and scroll when narrow, which does not fit five labelled items in 412px. `MobileNav` and `SideNav` are drawers. The bar uses native `<button>` elements, Astryx `Icon` and `Text`, and only theme tokens (no raw hex). The 56px height and 44px target are structural values. |
| `src/App.tsx` | wrapper `<div className="app">`, `<header>`, `<main>`, `<nav>` | `AppShell` is built for top/side navigation with a mobile drawer. It has no bottom-bar slot. The frame is a plain flex column with `100dvh`. |
| `styles.css` (Amplify block) | sign-in screen | Amplify's Authenticator is not an Astryx component. Its CSS variables are mapped to Astryx tokens. |
| `src/ui/AuthBrand.tsx` | wordmark SVG | brand mark, uses theme color variables |
| `styles.css` (view classes) | `.bubble`, `.ar-label`, `.mic`, venue labels, etc. | not yet migrated; FEAT-002 and FEAT-003 replace or justify each |

## Findings about Astryx

- `data-testid` on `ListItem` lands on the `<li>`, and the click handler is on an inner invisible button, so `getByTestId(...).click()` still works.
- `astryx doctor --built dist` passes (25 pass, 0 fail). Its "Source uses Astryx well" check is `info` only because it inspects source, not the bundle.
- Doctor fails a theme font family it cannot prove is loaded; the stack was cut to avoid that (see DESIGN_LANGUAGE.md).
- The theme editor's PNG output needs a writable `HOME` in this sandbox (`HOME=/projects/sandbox/.scratch/home`).
- Icons: `Icon` accepts any SVG component, and the neutral theme already depends on Lucide, so Lucide (`lucide-react`, ISC) became a direct dependency. Per-icon named imports keep unused icons out of the bundle.

## FEAT-002 additions (conversation, captions, camera, ask, memo)

| Component | Where | Why |
|---|---|---|
| `Button`, `IconButton`, `ToggleButton` | all five views | every action. Toggles (LIVE, AR, 履歴, 自動, 読み上げ) use `ToggleButton` with `isPressed`; icon-only controls carry `label` as the accessible name |
| `TextInput`, `TextArea` | composer, camera question, ask, memo title, entries, draft | `TextArea` needs `controlClassName="ta-auto"` because the theme's 48px control height clips multi-row fields |
| `Banner` (`collapsible={false}`) | errors in all five views | replaces red text lines |
| `Badge` | LIVE state, recording, report done, result count | status marks with an icon |
| `BottomSheet` | camera AI explanation, memo report | replaces the hand-made `.sheet` |
| `Card` | camera selected text, ask answer, memo entries and draft | self-contained items |
| `List`, `ListItem` | ask sources (`href`), memo report list | rows, external links |
| `useToast` | camera and memo save, share, copy | replaces `.toast` |
| `Spinner`, `Text`, `Heading` | status, copy, sheet titles | |

Custom exceptions that remain: the mic button (live level ring with `--level`), the camera shutter, AR labels placed by pixel math over the video, chat bubbles (flipped top half and `ChatLayout` do not fit), the caption overlay. All use theme tokens only. `src/views/talk.css` holds these styles; the matching old rules were removed from `styles.css`.

Findings: `data-testid` reaches the DOM on `Button`, `IconButton`, `ToggleButton` and `TextInput`. A `ToggleButton` inside a `<form>` is not a submit button. Emoji check: no emoji remain in the five views (the arrows in a placeholder and two comments are plain text).

## FEAT-003: 位置 and イベント

- Styles: `web/src/views/place.css` (tokens only). Map layer colors are read from `--color-accent` at runtime and converted to rgb through a canvas, because MapLibre cannot parse oklch.
- Used: SegmentedControl (map/floor, member/history, list/reco, sort), Switch (sharing, recommend options), Selector `presentation="adaptive"` (venue, level), TextInput, TextArea (`ta-auto`), ToggleButton (filters, chips), Button, IconButton, Badge, Banner (errors, conflicts, stamp prompt, privacy), Card (event rows, stamp book), Heading, Text, ProgressBar (stamps), List/ListItem (members), BottomSheet (check-in), useToast with undo (recommend).
- Custom: member `.dot` (Avatar cannot take a user-chosen color), building floor selector, floor-plan pins, native date/time/file inputs (TextInput has no such types), day tabs (`ui/DayTabs.tsx`).
- Icons added to the registry: arrowRight chevronUp chevronDown clock walk enter map medal pause settings trophy upload zoomIn zoomOut idea.
- History lines: `historyText()` in `lib/team.ts` strips a leading emoji or arrow from older strings; the icon comes from the entry kind.

## History and データ管理 (task bedrock-reco-history-grounded-ask, FEAT-002)

Read first: `npx astryx component BottomSheet`, `List`, `ListItem`, `AlertDialog`, `TextInput`, `Thumbnail`.

| Component | Where | Why |
|---|---|---|
| `BottomSheet` (`height="tall"`) | 会話の履歴, カメラの履歴 | list and detail inside one sheet; Esc, swipe and scrim close |
| `List`, `ListItem` | session list, shot list, conversation lines, データ管理 rows | dense rows; `ListItem` carries icon / thumbnail, title, meta line and the trailing action |
| `Thumbnail` | camera shot rows | the stored 240 px JPEG |
| `TextInput type="search"` with `hasClear` | conversation search | role `searchbox`, label 会話を検索 |
| `AlertDialog` | delete one conversation / shot, 一括削除 | destructive confirmation, cancel keeps the data |
| `Button`, `IconButton`, `Heading`, `Text`, `Spinner`, `Card`, `useToast` | actions, titles, loading, selected label card, save / prune notices | |

Hand-made parts, with reasons:

- `.shot-stage` (`CamHistory.tsx`, `talk.css`): the stored photo with AR labels on top. The labels are placed by pixel math over the image, the same as the live camera, so the old overlay code was moved into a shared `views/ArLabels.tsx` used by both. No Astryx component overlays positioned elements on an image. Tokens only (`--radius-element`, `--color-background-body`).
- `.data` (`DataView.tsx`): the scrolling column of the データ管理 view, matching the other views' scroll containers; spacing uses `--spacing-*` tokens.
- `.note-lock` / `.empty-note`: the privacy note and empty states reuse the existing `with-icon` / empty-note classes.
- No thumbnail grid was built: a `List` of rows with `Thumbnail` shows date, venue and the first translated line, which a grid of bare images cannot.
- Icon added to the registry: `database` (Lucide `Database`) for データ管理. `history`, `plus`, `trash`, `notebook`, `volume`, `edit` already existed.

## 質問: grounded answers and thread history (task bedrock-reco-history-grounded-ask, FEAT-003)

Read first: `npx astryx component Link`, `BottomSheet`, `List`.

| Component | Where | Why |
|---|---|---|
| `Link` (newly used) | inline citations [n] in the answer | real anchors to the cited page (`target="_blank"`, `rel="noopener noreferrer"`, `label` = 出典 n: title); not `Badge`, which is for counts only |
| `BottomSheet` (`height="tall"`), `List`, `ListItem` | 質問の履歴 (`AskHistory.tsx`) | same pattern as 会話の履歴; rows are clickable to resume |
| `Button`, `IconButton`, `AlertDialog`, `Text`, `Spinner`, `Card`, `useToast` | 新しい質問, 履歴, delete the open thread, step status, 検索: line, 出典つきの文だけを表示 | |

Hand-made parts, with reasons:

- `.ask-bar` (`talk.css`): a right-aligned row for 新しい質問 / delete / 履歴 above the scroll area, using `--spacing-*` tokens. There is no app header slot per view.
- `.ask-query`: the small 検索: line under the question bubble, aligned with it.
- Delete is in the toolbar for the open thread, not inside list rows: List's guidance says not to nest interactive elements inside an interactive item.
- No new icons: `history`, `plus`, `trash`, `check`, `info`, `external`, `send`, `chat`, `lock` already existed.

## Final count (FEAT-004, updated in FEAT-005 of task bedrock-reco-history-grounded-ask)

Counted from the imports in `web/src` (`grep` of `@astryxdesign/core/*`) and checked against `npx astryx component --list`, which lists 174 components.

- **Astryx components used: 23 of 174** (about 13%): AlertDialog, Badge, Banner, BottomSheet, Button, Card, Divider, Heading, Icon, IconButton, Link (質問 citations), List (with ListItem), ProgressBar, SegmentedControl (with SegmentedControlItem), Selector, Spinner, Switch, Text, TextArea, TextInput, Thumbnail (camera history rows), ToggleButton, Toast (through `useToast`). Re-counted on 2026-11-23 from the `@astryxdesign/core/*` imports in `web/src`. Items that ship in the same module as their parent (ListItem, SegmentedControlItem) are not counted separately. The `Theme` provider is also used but is counted as setup, not as a component.
- The other 151 are not used. Most of them (data tables, charts, calendars, file upload, side navigation, and so on) have no job in a single-screen phone app, and the few that look close did not fit; see below.
- **Custom parts: 16**, each kept for a reason:
  1. bottom tab bar (no bottom navigation in Astryx; `TabList` scrolls and puts the icon beside the label)
  2. app frame (`AppShell` has no bottom-bar slot)
  3. Amplify sign-in theming (Amplify is not Astryx; only variables are mapped to tokens)
  4. wordmark SVG
  5. mic button with a live level ring
  6. camera shutter button
  7. AR labels placed over the video by pixel math
  8. chat bubbles and the flipped top half (face-to-face mode)
  9. caption overlay
  10. member dot (Avatar cannot take a user-chosen color)
  11. building-shaped floor selector
  12. floor-plan pins and trail dots
  13. native date and time inputs (no Astryx date or time field)
  14. day tabs row (scroll snap row of Buttons; `Tabs` do not scroll-snap or center the selected day)
  15. stamp grid cells
  16. MapLibre venue labels and member markers (DOM markers on a canvas map)
- Hand-written CSS: `styles.css` (shell, sign-in), `views/talk.css`, `views/place.css`. They read theme tokens; no raw hex in the app CSS. The MapLibre paint colors are read from `--color-accent` at runtime.
- Theme: `retranslate2` (see DESIGN_LANGUAGE.md). Icons: Lucide through one registry (`src/ui/icons.tsx`), 64 glyphs, imported one by one.
- Doctor: `npx astryx doctor --built dist` gives 25 pass, 0 warn, 0 fail, 13 info.
- Things learned: Astryx widens a switch's hit area only into free space (a switch needs padding around it to reach 44px); `SegmentedControl` cannot be re-tapped once selected; a `Selector` sheet blocks input while it closes; `Banner` with `collapsible` hides its body until opened.

## おすすめ AI プラン (FEAT-004)

- Components read before use: `Card` (variant `purple` for the AI プラン card), `Badge` (`AI` purple with the sparkles icon, `ルール` neutral; status tags, not counts), `Banner` (one-time notice with `isDismissable`, fallback warning with a 再試行 `endContent`), `Switch` (「AI で 1 日のプランを作る」 in the preferences form, in a `.switch-row`), `Spinner`, `Button`, `Heading`, `Text`. No new Astryx component kinds.
- Hand-made CSS: `.reco-ai-head` (title and 作り直す on one wrapping row) and `.ev-actions.one` (the 第1候補と入れ替える button on its own row, because three buttons in one row truncated their labels at 412 px). Both use spacing tokens only.

## Final check (FEAT-005)

- Custom parts: still the 16 listed under Final count. The history, 質問 and AI プラン work added only small layout classes on top of Astryx components (`.shot-stage` with the shared `ArLabels` overlay, `.data`, `.ask-bar`, `.ask-query`, `.reco-ai-head`, `.ev-actions.one`), each described in its section above; all use tokens only.
- Doctor: `npx astryx doctor --built dist` 25 pass, 0 warn, 0 fail, 13 info (2026-11-23).
- Screenshot review fixed two items: the データ管理 note text, and the US33 check that the その他 sheet shows all five items once it has finished sliding in (qa/QA_REPORT.md, H1 and H2).

## re:Voice (task revoice-handsfree FEAT-003)

`npx astryx build "voice assistant screen with big mic button, status, history list"` found no matching template (closest `table-grouped`, `detail-page`, `ai-chat-landing`). The screen keeps the `ai-chat-landing` frame (`Layout` with `contentWidth`, `padding`, a `LayoutContent role="main"` and a centered `VStack`), with a `LayoutHeader` added for the title and the link back to re:Translate.

| Component | Where | Why |
|---|---|---|
| `Layout`, `LayoutHeader`, `LayoutContent` | `src/voice/VoiceApp.tsx` | page frame from the template (first use in the project) |
| `VStack`, `HStack`, `Stack` | re:Voice | all layout, no raw `<div>` |
| `Text` (`role="status"`) | state line `voice-state` | live region for state changes |
| `Switch` | イヤホンのボタンを使う | a setting that applies at once |
| `List`, `ListItem` | history (`voice-log`), translated lines, help examples | rows |
| `Card` | translation mode, the user's reply (`variant="muted"`), floor map, camera | self-contained results |
| `Button`, `IconButton`, `Link` | actions, help, close, link to the main app and the 位置 / 会話 tabs | |
| `Banner`, `Spinner`, `BottomSheet`, `Heading` | errors, waiting for the reading / explanation, help sheet, titles | |

Hand-made parts, in `src/voice/voice.css` (tokens only): the large round mic button (`.voice-mic`, a native `<button>` with `aria-label` and `aria-pressed`, 11rem circle, pulse ring by `data-state`). Astryx `Button` and `ChatDictationButton` have no large circular size, and the dictation button is tied to the browser SpeechRecognition API, not to Transcribe. The floor map `<img>`, the camera `<video>` and the captured photo use `.voice-media` / `.voice-thumb` because Astryx has no plain responsive image or live video component (`Thumbnail` is a fixed small size, `Lightbox` is a fullscreen overlay). Icon added to `src/ui/icons.tsx`: `headphones` (Lucide `Headphones`); the other icons the step listed were already registered (`mic`, `micOff`, `volume`, `map`, `translate`, `notebook`, `users`, `camera`, `check`, `close`).

### 同時通訳 (翻訳モードと字幕タブ) の追加分

- 翻訳モードの「イヤホン使用中」は Astryx `Switch` (`labelIcon` は Lucide の `headphones`、`description` に今の動作を書く)。手作りの部品は追加していない。
- 字幕タブは既存の `.sub-line` / `.ja` / `.en` のままで、日本語は同時通訳エンジン (Nova Micro、失敗時は Amazon Translate) の出力に置き換えた。遅延表示は付けていない (指標は `onMetric` に出るだけ)。

### タイムライン (TimelineView)

- Astryx 部品: `Button`, `ToggleButton` (種類の絞り込み、時刻の表示切替), `Banner`, `BottomSheet` (詳細、書き出し), `AlertDialog` (削除、位置記録の説明), `Switch` (位置の記録), `Selector`, `TextInput`, `TextArea`, `Heading`, `Text`, `Badge` (推定、予定の状態), `Spinner`, `IconButton`.
- `npx astryx search timeline` は縦型の時系列そのものを出さない (`detail-page` の活動タイムラインは注文詳細用)。そこで、時刻の列、レール、カード (`.tl-row` の 3 列グリッド) だけを `src/views/timeline.css` で作った。色・余白・角丸はトークンのみ。カードは押せる行なので `<button class="tl-card">` (44px 以上)、行は `<ol>/<li>`。
- `SegmentedControl` は 412px で高さ 28px になりタップ領域の基準 (40px) を満たさないため、時刻の切替は `ToggleButton` 2 つにした。
- 一覧は密なデータなので Card で囲まず、日ごとの行 (時刻 / レール / カード) とした。Badge は状態 (推定、予定、参加未確認) のみ。

### 報告書を作る (TimelineReport、FEAT-003)

- Astryx 部品: `BottomSheet`, `Banner` (送る内容の説明、検証の警告、エラー), `Button`, `ToggleButton` (対象の日、編集/プレビュー、「内容を確認した」), `TextArea` (下書きの編集), `Heading`, `Text`, `Spinner`。新しい独自 UI はない。
- プレビューは既存の `.md` スタイルと `markdownToHtml` (エスケープしてから変換) を `dangerouslySetInnerHTML` で表示する (メモ画面と同じ)。確認のチェックには `Checkbox` が見つからなかったため、`ToggleButton` の押下状態を使った。
- セッションの詳細の AI 要約は `Button` と `Text` だけ。

