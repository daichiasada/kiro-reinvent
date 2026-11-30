# History storage (会話 / カメラ / 質問)

All history stays on the phone. It is kept in the browser's IndexedDB database `retranslate` for the app origin (https://d2bf5zclm989ck.cloudfront.net). The app never uploads, syncs or backs up these stores. Signing out does not delete it; the データ管理 screen (その他 > データ管理) and the delete buttons in each history sheet do.

The user could not be asked while this was built, so the choices below are defaults. Each section lists the alternatives that were considered.

## Database layout (version 4)

| Version | Store | Key | Index | Contents |
|---|---|---|---|---|
| 1 | `reports`, `entries` | `id` | `entries.reportId` | メモ reports and their text/photo entries |
| 2 | `events`, `plans` | `id`, `eventId` | | user-added events, attend / skip / stamp state |
| 3 | `prefs` | `key` | | recommendation preferences |
| 4 | `convSessions` | `id` | `startedAt` | 会話 history |
| 4 | `camShots` | `id` | `at` | カメラ history |
| 4 | `askThreads` | `id` | `updatedAt` | 質問 history (filled by the 質問 tab) |
| 4 | `recoAi` | `key` | | cached Bedrock day plans (model output mapped to event ids, generation time, tokens, latency; at most 20, oldest removed; see RECOMMEND_SOURCES.md) |

`web/src/lib/db.ts` upgrades from any older version: each `if (oldVersion < n)` branch only adds stores, so data from v1 to v3 is kept. `qa/tests/ja.events.spec.ts` US24, US24b and US24c seed old databases (v1, v2, v3) and check that the data survives and the v4 stores and indexes exist. The record types and CRUD functions are in `web/src/lib/history.ts`.

The app calls `navigator.storage.persist()` when it opens the database, so Chrome is asked not to evict the data under storage pressure. If the browser does not grant it, Chrome may still clear the origin when the disk is nearly full; the データ管理 screen says so.

## 会話 (conversation)

- **What is stored**: one `ConvSession` per conversation: start and end time, optional title / partner name, the languages used, and the final utterances (`at`, `lang`, original text, translated text). If the translation of a final utterance fails, it is still stored with an empty translation (shown as 「(翻訳できませんでした)」), so a network error does not lose what was said. The live bubble follows the same rule: a translation of an earlier partial result is cleared, and the bubble shows 「(翻訳できませんでした)」 / 「(Translation failed)」 instead, so a truncated translation never looks complete.
- **When**: only final utterances (spoken or typed) are written. Partial results are never stored. A session starts with the first final utterance and ends when the 会話 tab is closed, after 10 minutes of silence, or when the user taps 新しい会話 in the history sheet.
- **Not stored**: audio. Reasons: (1) size, audio is about 1 MB per minute even compressed, while text is about 120 bytes per line; (2) privacy and consent, the partner is usually a stranger who has not agreed to be recorded, and recording another person's voice is restricted in some US states; (3) the text already supports re-reading, search and read-aloud (読み上げ uses Polly again from the stored text).
- **Limit**: the newest 300 sessions. When a new session would exceed that, the oldest sessions are deleted and a toast tells the user how many.
- **Measured size**: a 2-line session is 245 bytes (データ管理 screen, US41). A long 30-minute talk of about 200 lines is about 25 KB, so 300 sessions stay below about 8 MB even if all are long.

## カメラ (camera)

- **What is stored**: one `CamShot` per saved photo: the JPEG (long side at most 1280 px, the same frame that was sent to Rekognition, quality 0.85), a thumbnail JPEG (long side 240 px, quality 0.7), width and height, the detected text boxes (English text, Japanese translation, position as ratios of the image), the AI 解説 question and answer if any, and a venue name.
- **When**: only when the user presses the shutter (after text detection finishes) or runs AI 解説. AI 解説 after the shutter adds the explanation to the same shot instead of saving a second photo.
- **Not stored**: frames from the LIVE 翻訳 scan loop. It analyses about one frame per second; saving them would fill the phone with near-identical pictures nobody chose to keep, and could capture people and screens in the background without the user meaning to. `ja.history.spec.ts` US40 checks that LIVE scanning leaves `camShots` empty.
- **Venue**: stored only while location sharing (位置 tab) is on, and only as the venue name (for example "Venetian"), taken from the last check-in or the venue at the last shared position. Coordinates are never stored with the photo. With sharing off the field is empty.
- **Reopening a shot** shows the stored image with the AR labels drawn again from the stored boxes (shared `ArLabels` component), so no new Rekognition or Translate call is needed (US40 counts zero Rekognition requests after reload).
- **Limit**: the newest 100 shots or about 60 MB in total, whichever is reached first. The oldest shots are deleted after each save (the shot just saved is always kept) and a toast tells the user how many were removed.
- **Measured size**: the test menu video (`qa/media/menu.y4m`, 1280x720, 6 text lines) gives 45,103 bytes for the image and 4,786 bytes for the thumbnail, about 50 KB per shot including the boxes (US40 logs this as `[camShot size]`). A real phone photo of a detailed scene at 1280 px and quality 0.85 is usually 150 to 400 KB, so 100 shots is about 15 to 40 MB. The 60 MB cap only matters for unusually large images; the count limit normally applies first.

## 質問 (ask)

`askThreads` holds `AskThread {id, title, createdAt, updatedAt, turns}` where each turn has the question, the verified answer (only cited sentences), its cited sources (`n`, `url`, `title`, `origin` docs / jp-kb), the rewritten search query, and the answer status: `removed` (sentences dropped for lacking a valid citation), `grounded` and `failed` (sources that could not be searched). Threads saved before these fields existed resume without a removed count. The 質問 tab saves the thread after every finished turn (FEAT-003); failed turns are not saved. Resuming a thread sends its last 6 turns as memory with the next question; the server keeps nothing. Limit: newest 200 threads. Text only, so the size is small. See ASK_ARCHITECTURE.md.

## データ管理 screen

`web/src/views/DataView.tsx` shows, per kind (会話, カメラ, 質問, メモ), the count and an approximate size (Blob bytes plus the JSON length of the rest), and the whole origin's usage and quota from `navigator.storage.estimate()` (this total includes the app's cached files). 会話, カメラ and 質問 have 一括削除 with an AlertDialog confirmation. メモ has no bulk delete on purpose: memos are the user's own notes and reports, and the メモ screen already deletes them one by one, so a single tap here cannot wipe them by mistake.

## Alternatives considered

| Option | Why not the default |
|---|---|
| Sync history to the cloud (DynamoDB / S3 per Cognito identity) | Survives a phone change and could be shared with the team, but sends conversations with strangers and photos to a server, needs new IAM permissions and a retention policy. Could be added later as an opt-in export or backup. |
| Save conversation audio | See above: size, and the partner has not consented. If wanted, it should be an explicit per-conversation "record" switch with a visible indicator and a short default retention. |
| Save every LIVE frame, or one per minute | Large, mostly duplicates, and captures things the user did not choose. A "save this" action already exists (the shutter). |
| Store GPS coordinates with photos | More precise, but a location trail is sensitive; the venue name is enough to find a photo later. |
| Time-based retention (for example 30 days) | re:Invent is one week, and users may want to look back after the trip. Count and size limits keep storage bounded without deleting recent-but-old-enough items unexpectedly. |
| Larger camera limits (for example 500 shots) | Fits on most phones, but the browser quota and eviction rules differ per device; 100 shots (about 5 to 40 MB) is a safe default. The numbers are constants in `web/src/lib/history.ts` (`CAM_MAX_SHOTS`, `CAM_MAX_BYTES`, `CONV_MAX_SESSIONS`, `ASK_MAX_THREADS`). |
| Encrypt history at rest in the browser | The stored history is not kept on any server and the phone itself is protected by the OS lock; a key stored in the same browser would add little. |

## Storage policy summary (FEAT-005)

| Data | Where it is stored | What leaves the phone, and when | Limit / retention |
|---|---|---|---|
| 会話 (`convSessions`) | IndexedDB only | Nothing from the history. While talking, audio goes to Transcribe and text to Translate / Polly as before; none of it is kept on a server by the app | newest 300 sessions; a session ends after 10 min of silence or 新しい会話 |
| カメラ (`camShots`) | IndexedDB only | Nothing from the history. Rekognition / Translate see the frame when you press the shutter, Bedrock sees it when you press AI 解説 | newest 100 shots and 60 MB in total; the oldest are pruned with a toast |
| 質問 (`askThreads`) | IndexedDB only | Each new question plus the last 6 turns of the open thread is sent to the ask Lambda for that one answer (previous answers without their [n] markers). The Lambda logs metrics only (no question or answer text) and stores nothing | newest 200 threads |
| AI プラン (`recoAi`) | IndexedDB only | The plan request (prefs, interest text, 30 candidate titles, planned/skipped titles) goes to Bedrock when no cached plan matches | newest 20 plans |
| メモ, 予定, 好み | IndexedDB only | Unchanged by this task (memo reports go to Bedrock on レポート作成) | unchanged by this task |

Deleting: per item in each history sheet, per kind with 一括削除 on データ管理 (メモ one by one in メモ). Deletion cannot be undone. Signing out keeps the data; clearing the site's data in Chrome removes everything.

Not verified: behaviour at the 100-shot / 60 MB and 300-session limits on a real phone, and browser eviction under low storage. Only single items were measured (photo about 50 KB, two-line conversation 245 B). See qa/QA_REPORT.md.
