# Modern web guidance log

Tool: `npx modern-web-guidance@latest` (1.0.1). Each row is a real `search` query. The guide IDs come from the search output and the guides were fetched with `retrieve <id>`. "Adopted" means the code in the repo does it now. Later features append rows for their screens.

## FEAT-001: app shell, navigation, sign-in

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| Shell | dialog | `dialog`, `platform-controls-dismiss-dialog` | adopted via Astryx | `BottomSheet`, `AlertDialog` and `Dialog` use the native `<dialog>` element (found in their source); Esc and backdrop dismissal come from them. Not hand-written. |
| Shell | popover | `declarative-dialog-popover-control` | not adopted | Nothing in the shell needs an anchored popover; the secondary menu is a bottom sheet. |
| Shell | anchor positioning | `viewport-aware-dropdowns` | not adopted | No dropdown in the shell. Revisit for map and event filters. |
| Shell | bottom sheet | `navigation-drawer`, `form-factor-adaptation` | adopted via Astryx | The その他 menu is Astryx `BottomSheet`. The guide's drawer pattern is for side drawers, so only its dismissal expectations apply. |
| Tab bar | safe-area inset | `form-factor-adaptation` | adopted | `.tabbar` pads with `max(var(--spacing-1), env(safe-area-inset-bottom))`; `.page-title` pads the top with `env(safe-area-inset-top)`. The viewport meta already has `viewport-fit=cover`. |
| Tab bar | touch targets | `form-factor-adaptation`, `accessibility` | adopted | `--target: 44px`; bar items are 79x56px (measured at 412px, `qa/shell-after.mjs`). Amplify inputs and buttons are set to the same minimum. |
| Tab bar | (navigation) | `navbar` | partly adopted | Adopted: one `<nav>` landmark with `aria-label`, `aria-current="page"` for the current item. Not adopted: popover collapse and `is-wide` layout, because this is an app bar of fixed size, not a site header. |
| Tab bar | (tabs) | `tabs` | not adopted | The guide covers tab panels that scroll when they do not fit. The bar is app navigation with five fixed slots. |
| Shell | view transitions | `same-document-transitions` | kept | `document.startViewTransition` with `flushSync` already existed in `switchTab`. The bar has its own `view-transition-name` so only the view cross-fades. Skipped under reduced motion. |
| Shell | prefers-reduced-motion | `motion` | adopted | JS check before the transition, plus a global CSS media query that shortens animations and transitions. |
| Shell | dynamic viewport units dvh | `form-factor-adaptation` | kept | `.app` uses `height: 100dvh`. |
| Shell | focus-visible | `accessibility` | adopted | `.tabbar-item:focus-visible` outline uses the theme focus color; Astryx components carry their own focus ring. |
| Shell | text-wrap balance | `improve-text-layout-and-legibility` | adopted | `text-wrap: balance` on the page title and the sign-in brand block. Body copy is not balanced. |
| Theme | prefers-color-scheme | `dark-mode` | partly adopted | The app is dark only by design (outdoor and venue use, decided in the theme as `dark-only`). `color-scheme: dark` and `<meta name="color-scheme" content="dark">` are set so form controls and scrollbars match. No light mode and no toggle. |
| Theme | light-dark | `dark-mode` | not adopted by app code | Astryx emits `light-dark()` in its own tokens. App CSS reads tokens only. |
| Theme | color-mix | `color` | adopted | `--panel` and the accent tints in `styles.css` use `color-mix(in oklab, ...)` on tokens. |
| Theme | contrast | `color` | adopted | Contrast pairs are measured in `qa/contrast.mjs` and listed in DESIGN_LANGUAGE.md. |
| Sign-in | field-sizing | `form-fields-automatically-fit-contents` | not adopted | Sign-in fields are single-line and fixed height. Relevant for the memo and ask text areas (FEAT-003). |
| Sign-in | container queries | `size-aware-styling` | not adopted | The shell is one width class (phone). Revisit if a tablet layout is added. |
| Shell | :has() selector | `child-state-based-styling` | not adopted | No parent needs to react to a child state in the shell. |
| Shell | scroll-driven animations | `scrollability-affordance-hints` | not adopted | Possible for the horizontally scrolling chip rows; decided in FEAT-002/003 if used. |
| Shell | scroll snap | `carousel` | not adopted | Nothing in the shell scrolls in snapped steps. |

## Legacy scan

`npx modern-web-guidance@latest legacy-scan web/src` (this scans 38 deterministic guides, about 20% of the corpus) returned one finding: `lib/mic.ts:67` uses `new Promise` with an external resolver where `Promise.withResolvers()` exists. It is in audio capture code, which is outside the UI overhaul, so it was left alone. The build target supports it, so it can be changed later.

## FEAT-002: conversation, captions, camera, ask, memo

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| Camera, Memo | bottom sheet | `navigation-drawer`, `form-factor-adaptation` | adopted via Astryx | The AI explanation and the report are Astryx `BottomSheet` (native `<dialog>`, Esc, scrim and swipe dismissal). Closing aborts the running request. |
| Memo | field-sizing | `form-fields-automatically-fit-contents` | not adopted | Astryx `TextArea` takes `rows`. The theme's fixed 48px control height clipped it, so the app sets `height: auto` on the control (`.ta-auto`) and computes rows from text length. |
| Conversation | dvh and safe-area | `form-factor-adaptation` | kept | Views fill `.view` inside the `100dvh` shell. The tab bar handles the bottom safe area. |
| Conversation, Ask, Memo | text-wrap balance / pretty | `improve-text-layout-and-legibility` | adopted | `text-wrap: pretty` on bubbles, answers and notes, `balance` on headings and empty states. `overflow-wrap: anywhere` on every text container (checked at 412px with a 90-character unbroken string). |
| Conversation, Captions | scroll snap | `carousel` | not adopted | The phrase row and caption toolbar scroll freely, with no snapped items. |
| Captions, Camera | popover, anchor positioning | `declarative-dialog-popover-control` | not adopted | No anchored menus on these screens. |
| Camera | container queries | `size-aware-styling` | not adopted | One phone width class. |
| Memo | :has() selector | `child-state-based-styling` | not adopted | No parent restyles from a child state. Recording state is a class on the button. |
| All five | prefers-reduced-motion | `motion` | adopted | `talk.css` removes bubble, caption, AR label, scan and caret animations and the mic ring transition. Astryx components follow it themselves. |
| All five | touch targets | `accessibility` | adopted | Astryx controls are 48px, the mic is 68px, the shutter 60px. |

## FEAT-003: 位置 (map) and イベント (events, おすすめ)

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| Map | bottom sheet | `navigation-drawer`, `form-factor-adaptation` | adopted via Astryx | The check-in confirmation is Astryx `BottomSheet` (purpose `form`: Esc closes, scrim tap does not lose the typed note). |
| Map, Events | anchor positioning, popover | `viewport-aware-dropdowns`, `declarative-dialog-popover-control` | not adopted | Pin labels sit beside the pin with fixed offsets (flipped by CSS class near the right edge). Selectors use Astryx `presentation="adaptive"`, which handles placement. |
| Events | scroll snap | `carousel` | adopted | Day tabs and venue filters are `.scroll-row` with `scroll-snap-type: x proximity`; the selected day scrolls into view. |
| Events | container queries | `size-aware-styling` | adopted | `.ev-section` is a container; the three action buttons stack below 20rem. |
| Events | :has() selector | `child-state-based-styling` | not adopted | Status is a class on the card. |
| Events | scroll-driven animations | `scrollability-affordance-hints` | not adopted | No sticky header needs one. |
| Events | view transitions | `same-document-transitions` | not adopted | List/detail does not exist here. |
| Map, Events | prefers-reduced-motion | `motion` | adopted | Slide, blink, stamp pop and slab transitions are disabled in `place.css`. |

## History (会話 / カメラ履歴, データ管理), task bedrock-reco-history-grounded-ask FEAT-002

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| History sheets | bottom sheet | `dialog`, `form-factor-adaptation` | adopted via Astryx | 会話の履歴 and カメラの履歴 are Astryx `BottomSheet` (native `<dialog>`, Esc and swipe close). Delete confirmations are `AlertDialog`. |
| History sheets | bottom sheet | `stack-drill-down` | not adopted | List and detail switch inside the sheet with a back button. The guide syncs drill-down with browser history for full-screen views; inside a modal sheet the system back gesture should close the sheet, which Astryx already does. |
| 会話の履歴 | search input | `forms`, `ime-safe-enter-submit` | adopted | The search field filters on every change (Astryx `TextInput type="search"`), so there is no Enter handler that could fire during Japanese IME composition. |
| データ管理 | storage estimate | `privacy` | adopted | Data minimisation: text only for conversations, no LIVE frames, venue name instead of coordinates, everything on the device. `navigator.storage.estimate()` and `persist()` show and protect usage. See HISTORY_STORAGE.md. |
| カメラの履歴 | image resize | `performance` | adopted | Photos keep the 1280 px frame already sent to Rekognition; the list uses a 240 px thumbnail from `createImageBitmap` + canvas (`lib/image.ts`), so the list never decodes full images. |
| Storage | indexeddb | `js` | adopted | `toSorted()` for newest-first lists instead of copying and sorting. No IndexedDB-specific guide exists in the corpus. |

## FEAT-004: final tally and legacy scan

- Guides consulted (distinct IDs in the tables above): 19. Adopted in code, including through Astryx or partly: 13 (`dialog`, `platform-controls-dismiss-dialog`, `navigation-drawer`, `form-factor-adaptation`, `accessibility`, `navbar` (partly), `same-document-transitions`, `motion`, `improve-text-layout-and-legibility`, `dark-mode` (partly: dark only), `color`, `carousel` (scroll snap), `size-aware-styling` (container query)). Not adopted: 6 (`declarative-dialog-popover-control`, `viewport-aware-dropdowns`, `tabs`, `child-state-based-styling`, `scrollability-affordance-hints`, `form-fields-automatically-fit-contents`), each with its reason in the tables.
- The CLI has far more guides than this; the 19 are the ones that matched the screens in this app. `legacy-scan` covers 38 deterministic guides (about 20% of the corpus), so a clean scan does not prove the code is fully modern.
- `npx modern-web-guidance@latest legacy-scan web/src` after the overhaul: 1 finding, `lib/mic.ts:67`, `new Promise((r) => (wake = r))` where `Promise.withResolvers()` would do. Decision: not changed. The line is in the microphone capture loop, which the overhaul does not touch, and the guide's own "drop" rule applies when the change is unrelated to the task; it carries risk for no UI benefit. It is a safe follow-up.
- `qa/tests/ja.ui.spec.ts` (US37) checks that `color-scheme: dark`, `viewport-fit=cover`, the `100dvh` shell, the tab bar's `view-transition-name`, scroll snap on the day row, the `.ev-section` container, and `text-wrap` are live in the deployed app. US36 checks reduced motion.

## 質問 (grounded answers, history), task bedrock-reco-history-grounded-ask FEAT-003

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| 質問 | streaming fetch response readable stream text decoder | `js` | adopted | NDJSON is read with `fetch` + `body.pipeThrough(new TextDecoderStream()).getReader()` and an `AbortController` (`lib/rag.ts`). The Lambda uses `AbortSignal.timeout()` + `AbortSignal.any()` for the 8 s MCP / KB limits. No guide covers NDJSON itself. |
| 質問 | streaming fetch response | `out-of-order-html-streaming` | not adopted | That guide streams HTML into the document; here JSON events update React state. |
| 質問 | live region streaming chat answer accessibility aria-busy | `accessibility` | adopted | The step text is in a `role="status"` row; the answer card has `aria-busy` while the draft streams, so the verified answer is what gets read. Citations are real links with an accessible name (出典 n: title). |
| 質問の履歴 | (same as 会話の履歴) | `dialog`, `form-factor-adaptation` | adopted via Astryx | `BottomSheet` list; delete confirmation is `AlertDialog`. |

`legacy-scan src` after this feature: 1 finding, the pre-existing `lib/mic.ts:67` (unchanged).


## おすすめ AI プラン, task bedrock-reco-history-grounded-ask FEAT-004

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| おすすめ | loading state spinner aria-busy async content | `spinner` | adopted via Astryx | The AI プラン card shows the Astryx `Spinner` with visible text while Bedrock works and sets `aria-busy` on the section; the method line is a `role="status"` row, so the change to 「生成 hh:mm」 is announced. |
| おすすめ | (same) | `language-model` | not adopted | The on-device Prompt API is not available on the target (Android Chrome) and could not see the 2,800-event catalog; the plan uses Bedrock with a forced tool call. |
| おすすめ | (same) | `performance` | adopted | `recoAi.ts` (SDK call + cache) is imported lazily; the plan is cached in IndexedDB and requests are debounced 400 ms and aborted (`AbortController`) when the inputs change. |

`legacy-scan src` after this feature: 1 finding, the pre-existing `lib/mic.ts:67` (unchanged).

## Final check (task bedrock-reco-history-grounded-ask FEAT-005)

- `npx modern-web-guidance@latest legacy-scan src` (from `web/`) on 2026-11-23: 1 finding, the pre-existing `lib/mic.ts:67` (`Promise.withResolvers()`), unchanged for the reason above. No new findings from the history, 質問 or AI プラン code.
- No new guides were needed for the two FEAT-005 fixes (a text change and a test assertion).

## re:Voice (task revoice-handsfree FEAT-003)

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| re:Voice status | aria-live status | `accessibility` (8. Live Regions) | adopted | One `role="status"` / `aria-live="polite"` line (`voice-state`) carries every state change (待機中 / 聞き取り中 / 考え中 / 話し中 / 確認待ち / エラー). Errors also show an Astryx `Banner`. Partial transcripts are in a separate, non-live line so they do not flood the screen reader. |
| re:Voice headset buttons | media session | none (only `security`, `privacy` matched) | primary sources | Media Session handling follows the Chromium / AOSP sources cited in VOICE_DESIGN.md. |
| re:Voice screen on | wake lock | none (only `accessibility` matched) | existing hook | `useWakeLock` (re-acquired on `visibilitychange`) from `lib/hooks.ts`, same as the main app. |
| re:Voice mic and camera | getUserMedia microphone permission | `security`, `privacy` | adopted | The mic opens only after a tap or a headset press and closes after each utterance; the camera opens for one frame and stops immediately. Permission errors get a Japanese message. |
| re:Voice mic pulse | reduced motion | `motion` | adopted | The pulse animation is opted in with `@media (prefers-reduced-motion: no-preference)` nested in the rule; reduced motion shows a static ring. The pulse runs only while listening, which the user stops with the same button. |

`legacy-scan src` after this feature: 1 finding, the pre-existing `lib/mic.ts:67`. A new deferred-promise pattern in `voice/listen.ts` was reported by the scan and rewritten as a plain `new Promise` executor (the project's TypeScript lib does not include `Promise.withResolvers`).

## re:Voice final check (task revoice-handsfree FEAT-004)

- `npx modern-web-guidance@latest legacy-scan src` (from `web/`) on 2026-11-23, after the FEAT-004 fixes: 1 finding, the pre-existing `lib/mic.ts:67`, unchanged. No findings in `src/voice/`.
- The `accessibility` (8. Live Regions) decision from FEAT-003 was checked on production in Playwright: `voice-state` keeps `role="status"` in every state, and the line under the button now matches the state (聞き取り中: 日本語で話してください, 確認待ち: 「はい」か「いいえ」で答えてください), so the visible hint no longer contradicts the announced state. US67 in `qa/USER_STORIES.md`.
- No new guides were needed for the FEAT-004 fixes (controller state handling, the katakana prompt, a spoken-text tweak and the hint text).

## 同時通訳の統合 (task simul-interpret-pipeline FEAT-003)

- Web Audio: `PcmPlayer` の AudioContext は `latencyHint: 'interactive'`。`resume()` は翻訳モードの開始 (マイクボタンまたはヘッドセットボタンの操作の流れ) で呼ぶ。Chrome は一度ユーザー操作があれば再生を許可する。
- AudioWorklet: マイク入力は既存の `/pcm-worklet.js` をそのまま使う (変更なし)。
- Wake Lock: 既存の `useWakeLock` を翻訳モードと字幕タブで使う (変更なし)。
- イヤホン検出: `enumerateDevices()` の `audiooutput` は Android Chrome では一覧が不完全で、ラベルは権限がないと空、Bluetooth 切り替えで `devicechange` も来ないことがある。判定が外れると自分の声を拾うか聞き取りを止めるため、検出は使わず、既定は読み上げ中に聞き取りを止め、利用者が「イヤホン使用中」を選べるようにした。
- `legacy-scan src`: 新しい指摘は `sim/glossary.ts:46` (Set の展開なので配列用のメソッドに置き換えられない) と既存の `lib/mic.ts:67`。

## タイムライン (FEAT-002)

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| タイムライン | content-visibility long list | `defer-rendering-heavy-content` | adopted | `.tl-row` uses `content-visibility: auto` with `contain-intrinsic-size: auto 6rem`. Together with a 60-row page ("さらに表示"), hundreds of items stay cheap to lay out. |
| タイムライン | content-visibility long list | `performance` | adopted | Thumbnails are `loading="lazy"` and `decoding="async"`; object URLs are revoked when a row unmounts. |
| タイムライン | timeline vertical list | `css-layout` | adopted | Grid with three columns (time, rail, card). The rail line is a `::before` on the rail cell. |
| タイムライン | timeline vertical list | `scrollytelling` | not adopted | No scroll-linked effect is needed to read a list. |
| タイムライン | timeline vertical list | `toolbar`, `tabs` | not adopted | Day switcher reuses the existing `DayTabs` (role=tablist) and filters use Astryx `ToggleButton`. |
| HTML 書き出し | print stylesheet | `accessibility` | adopted | Semantic `h1/h2/h3`, `ol`, `table` with `th`, image `alt`. `@media print` shows link URLs and avoids page breaks inside rows. |

`legacy-scan src/views/timeline.css`: 0 findings from 38 qualified guides.

## 会話のひとり操作画面 (task-solo-conv-quality-announce FEAT-002)

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| 相手に見せる | fullscreen dialog back button close | `platform-controls-dismiss-dialog` | adopted | The card is an Astryx `Dialog` (`variant="fullscreen"`), a modal `<dialog>`, so Escape and the Android back gesture (close request) close it without a `history.pushState` hack. A visible 閉じる button is always there. Back gesture is not verified on a real device. |
| 相手に見せる | fullscreen dialog back button close | `dialog` | adopted | Focus moves into the dialog and returns on close (Astryx). The Fullscreen API was not used: the dialog already covers the viewport and needs no permission prompt. |
| 会話 | fullscreen dialog back button close | `light-dismiss-a-dialog` | not adopted | A stray tap while showing the phone to someone should not close the card. |

## アナウンス待ち受け (task-solo-conv-quality-announce FEAT-004)

`npx modern-web-guidance@latest search "audio worklet"` / `"wake lock"` / `"vibration"` を実行した。3 つとも専用のガイドは見つからず、近いものを参照した。

| Screen | Search phrase | Guide ID | Decision | Reason |
|---|---|---|---|---|
| 字幕 / 待ち受け | audio worklet | `custom-ml-model-inference` | not adopted (記録のみ) | 端末内で小さな音声モデルを動かす案 (Silero VAD + ONNX Runtime Web) に当たる。追加の読み込みが数 MB になり、合成の雑踏では音量と帯域の検出器で足りたので見送り。ANNOUNCE_DESIGN.md に比較を記録。 |
| 字幕 / 待ち受け | audio worklet | `privacy` | adopted | データを最小にする: 待ち受け中の音声は端末内の 3 秒のリングバッファだけに置き、検出したときだけ送る。音声は保存しない。 |
| 字幕 / 待ち受け | audio worklet | `performance` | adopted | 既存の `/pcm-worklet.js` はそのまま (100 ms の塊)。特徴の計算は 100 ms ごとに 1024 点 FFT 2 回だけ。画面の更新は 250 ms に 1 回に間引く。 |
| 字幕 / 待ち受け | wake lock | (該当なし) | adopted (既存) | 既存の `useWakeLock` (Screen Wake Lock API、`visibilitychange` で取り直し) を待ち受け中に使う。画面オフ・バックグラウンドでマイクが止まる可能性は API では防げないので、画面に注意を出す。 |
| 字幕 / 待ち受け | vibration | `form-factor-adaptation` | adopted | 設定の切り替え (SegmentedControl) は 2.75rem 以上、スイッチは余白つきの行で 44px の押せる場所を確保。振動は `navigator.vibrate?.()` を try で囲み、無い端末 (iOS Safari など) では何もしない。 |
