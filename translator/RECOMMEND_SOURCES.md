# おすすめ (Session recommendations): method and sources

## Decision

A hybrid scorer that runs on the device narrows each day to the top 30 candidates; Bedrock (Nova 2 Lite) then writes the day plan (on by default since FEAT-004, see "Bedrock day plan" below). The opt-in "AI で理由を整える" re-rank described in the FEAT-002 sections was removed.

score = track/level/type/keyword rules
      + cosine similarity between the interest text and the precomputed title embedding
      + learning from 参加する / 見送る history (tracks, levels, keywords, neighbours of chosen sessions)
      + optional memo-derived terms (extracted on the device, used for local keyword scoring only; never sent)

- The interest query is embedded at runtime with one `InvokeModel` call to Titan Text Embeddings v2 (256 dims, normalized) and cached on the device. If the call fails (offline or denied), the scorer falls back to rules and keywords only.
- Nova 2 Lite (`us.amazon.nova-2-lite-v1:0`) re-ranks and writes reasons for the top ~30 candidates, only when the user taps the opt-in button.
- Day plans are built with weighted interval scheduling (dynamic programming) over the top 150 candidates (all repeats of a session stay in the pool, the DP picks the repeat that fits, and a chain never holds the same session code twice): maximise total score minus a cost per pick and a penalty per venue change, subject to no overlap and at least 30 minutes between different venues (marked ギリギリ under 45 minutes). The 30 minutes is one fixed value for every venue pair and ignores distance; the screen says so. A session can be offered on more than one day if it repeats. Each pick gets a 第2候補 that overlaps it and still fits the rest of the plan.

## Comparison

| Method | Cost | Latency | Offline | Accuracy |
|---|---|---|---|---|
| Rules and keywords only | 0 | under 10 ms | yes | Medium. Misses paraphrases (EN titles vs JA interests) unless the synonym table covers them. |
| Precomputed embeddings + 1 query embedding (default) | About $0.00002 per query | 100 to 300 ms for the query, then under 20 ms to score 2,816 events | Yes after the first query is cached; rules fallback otherwise | Good. Cross-language and paraphrase matches. |
| Nova 2 Lite re-rank of top 30 (FEAT-002 opt-in, removed in FEAT-004) | Roughly $0.001 per run (about 3k input and 1k output tokens) | 3 to 8 s | No | Best for ordering and for natural-language reasons; can drift or hallucinate, so it only reorders ids it was given. |
| LLM over all 2,816 titles per request | About 70k input tokens per run | 10 s or more | No | Not chosen: slow, costly, hits context limits. |

## Measured data (this repo)

- Titan Text Embeddings v2 (`amazon.titan-embed-text-v2:0`) is invocable from this account in us-west-2 (verified with the AWS CLI and the SDK).
- `web/scripts/build-event-vectors.mjs` embedded 2,816 events (1,991 distinct texts, since repeats share a title) with text `title | English track name | label`.
- Input tokens: 42,426. At $0.02 per 1M tokens that is about $0.0009 in total. Regenerate whenever `events.json` changes.
- Artifacts: `web/src/data/eventVectors.bin` (2,816 x 256 int8, 720,896 bytes) and `eventVectors.json` (model, dims, count, ids order, generatedAt, token count). `node web/scripts/build-event-vectors.mjs --check` verifies count, dims and id order against `events.json`.
- Sanity check: the nearest neighbours of "Adding agentic AI to your legacy app without a rewrite" are other legacy-modernization and agentic sessions.

## Metadata derived from the session code

`web/src/lib/recoMeta.ts`, verified by `node web/scripts/check-reco-meta.mjs` (0 events with an unknown prefix; 11 agenda items without a code are "その他").

- Track: code prefix (32 prefixes, for example AIM, SEC, DAT, ANT, COP, SVS, CMP, STG, NET, CON, MAM, DVT, ARC, IND).
- Level: first digit of the number (1xx to 5xx). IND and AIM have some 4-digit numbers such as IND3360; the first digit still gives the level.
- Suffix `-S` = sponsored. `-R`, `-R1`... = repeat. `-SC1`.. = additional schedule slot. `repeatOf` is the base code.
- `label` and `type` (Breakout session, Chalk talk, Workshop, ...) come straight from `events.json`.
- A JA/EN synonym table maps interest terms (エージェント/agent, 生成AI/Bedrock, セキュリティ, コンテナ/EKS, サーバーレス/Lambda, データ, コスト/FinOps and others) to keyword groups.

## Data sources

- `web/src/data/events.json`: the bundled public catalog described in `EVENT_SOURCES.md`.
- Titan Text Embeddings v2 via Amazon Bedrock for embeddings.
- Nova 2 Lite via Amazon Bedrock for the opt-in re-rank.

## Decision: do not fetch session descriptions

Titles, track, level and type are enough for ranking, and the embedding of the title plus track gave sensible neighbours. Fetching about 2,800 description pages would add scraping load on the catalog site, raise terms-of-use and copyright questions, grow the bundle, and add speaker names (personal data) that the feature does not need. No strong reason to change this was found. Revisit only if user testing shows ranking quality problems that titles cannot fix.

## Implementation (FEAT-002)

- `web/src/lib/reco.ts`: preferences (IndexedDB store `prefs`, DB version 3), pure scorer, feasibility (`hop`), `planDay`, `alternativesFor`, reason codes and their hedged Japanese texts, local memo term extraction.
- Weights: selected track +3, role track +1.5, keyword group +1.6 each (max 2), literal keyword +1 to +1.6 (idf weighted), embedding up to +3 (cosine 0.2 to 0.55 mapped to 0..1), level in range +0.8 (one step out -0.3, more -1.2), type match +1 (mismatch -0.5), venue preference +0.6, history track affinity ±0.5 per event (capped ±3), history title similarity (idf weighted) up to +2.25, sponsored -1.5 when 「スポンサーセッションを下げる」 is on, same venue as the previous plan +0.5. Candidates below 1.5 are dropped.
- Excluded: planned, attended and skipped events, other slots of a planned session code (repeats, `-R*`, `-SC*`), events overlapping or unreachable from planned events, expo and items longer than 4 hours, user-added events.
- `web/src/lib/recoEmbed.ts`: lazy import of `eventVectors.json` and `.bin`, one Titan v2 `InvokeModel` per changed interest text (hash cached in prefs). Sent text: English track names and the free keywords the user typed. Memo-derived terms are never part of it (`interestText` does not accept them); the form shows the terms in use and states that they are not sent. Only the query vector is written back to the prefs record (read-modify-write), so saving preferences during the call is not overwritten. Any failure gives rules only and the notice 「オフライン用の簡易おすすめ」.
- `web/src/lib/recoAi.ts`: opt-in Nova 2 Lite ConverseStream with the top 30 candidates (title, label, time, venue) and the interest summary. The prompt forbids describing session content; the response is JSON (order + 1-line reasons) and only ids that were sent are used. Failures keep the local result.
- IAM: `BedrockEmbedInterests` allows `bedrock:InvokeModel` on `foundation-model/amazon.titan-embed-text-v2:0` for the authenticated role only. Nova re-rank uses the existing `BedrockExplainImage` statement.
- `web/scripts/reco-check.mjs` (`node web/scripts/reco-check.mjs [--embed]`) runs five personas and asserts reachability, exclusion of planned and skipped events, non-empty reasons and that expected tracks dominate (at least 60 percent of the top 5 per day).

## Keyword matching

Typed keywords match a session title on word boundaries. Latin words need 3 or more characters (shorter ones such as AI or ML act only through the keyword groups); Japanese words need 2 or more. The literal-keyword contribution to a score is capped at 3 points.

## Bedrock day plan (FEAT-004)

### Flow

1. `planDay` (rules + Titan embedding + history) still builds the rule plan for the day.
2. `topCandidates` (`web/src/lib/reco.ts`) takes the same candidate pool (planned, attended and skipped events, repeats of planned sessions, and anything that overlaps or cannot be reached from a plan are already excluded), keeps one slot per session code, and returns the 30 best.
3. `buildPlanInput` / `planPrompt` (`web/src/lib/recoPlan.ts`, pure) builds the request: the profile (roles, selected tracks, the interest text from track names and typed keywords, level range, formats, venue preference, sponsored preference), titles of planned/attended and skipped catalog events (20 each at most), the day's plans as time + venue (+ title for catalog events; user-added events are sent as 「(自分で追加した予定)」), and the 30 candidates as `c0..c29 | time | venue | code | track | format | level | title`. Memo text and memo-derived terms are never part of it (reco-check and US30 check this).
4. `generatePlan` (`web/src/lib/recoAi.ts`) calls Bedrock Converse from the browser with the Cognito credentials and a single tool `day_plan` forced with `toolChoice: { tool: { name } }`. Output: `{ summary, picks: [{ id, reason, alts: [{ id, reason }] }] }`.
5. `parsePlan` maps short ids to event ids (unknown ids reported), caps reasons at 60 characters and the summary at 160, and accepts arrays that arrive as JSON strings.
6. `validatePlan` runs on every render against the current plans, so even a cached or just-outdated plan is safe to show:
   - drops ids outside the candidate set, duplicates (same event or same session code), picks that clash with or are unreachable from the user's plans, picks overlapping an earlier accepted pick, and picks whose venue hop to any accepted pick fails `hop()` (30 minutes between different venues);
   - picks dropped only for overlap are offered as alternatives of the pick they overlap (they are still the model's choice);
   - free time is refilled from the rule plan (badge 「ルール」);
   - an alternative must be a candidate, overlap its pick and be feasible with every other pick and plan, so 「第1候補と入れ替える」 always yields a valid plan; a pick without a valid AI alternative gets the best rule candidate.
   - picks the user already acted on that day (参加する / 見送る, `PlanInput.decided`) are left out without counting as dropped: an accepted pick shows as a fixed plan and a skipped one is replaced by the refill;
   - picks that were valid candidates when the plan was made but are not in the current top 30 any more (re-scoring after 参加する, or planned on another day) are `stale`: left out and refilled, but not counted as the model's mistakes. 「条件に合わない AI の候補 n 件を除外」 counts only model mistakes (ids outside the list it was given, duplicates, overlaps, unreachable hops, plan conflicts); stale picks are shown separately as 「この日の上位の候補から外れた AI の候補 n 件を省略」;
   - `planState()` decides what the screen shows: `ok` (at least one AI pick), `used-up` (no AI pick left only because the user decided on them or they went stale) or `invalid` (nothing the model returned can be shown). `used-up` is neither a failure nor a reason to call Bedrock: the cached plan stays, the AI プラン card says 「AI が選んだ候補は、すべて「参加する」か「見送る」を選び終えました…」 (or that they left the top candidates) and the rule plan fills the day. Only 作り直す makes a new plan. The warning 「AI を使えませんでした」 appears only for a failed call or `invalid` output (review v2; before, a used-up plan was regenerated on every open and day switch, and a full day then showed the warning).
7. The parsed output is cached in IndexedDB (store `recoAi`, DB v4, at most 20 entries, oldest removed) under `planKey` = hash of prompt version, model id, day, interest text and preferences. Plan statuses and the candidate ids are deliberately not part of the key (changed in review v1): before, every 参加する / 見送る on the day changed the key, so accepting one AI pick called Converse again and could reshuffle the rest of the day. Now the cached plan stays and is re-validated (step 6). A revisited day with the same key is shown at once with 「(キャッシュ)」 and the generation time. A new call happens only on 作り直す or when the profile or the model changes (not when the AI picks are used up). Swaps are written back to the cached entry. The model's summary text is kept as written, so after many changes it can mention a session that is no longer in the plan; 作り直す refreshes it.
8. When the profile changes, the previous plan stays visible (re-validated) while a new one is generated; requests are debounced 400 ms and aborted when the inputs change again.

### Model choice (measured 2026-11-22, `web/scripts/reco-plan-bench.mjs`, persona セキュリティ/IAM, 12/1 to 12/3, one planned session on 12/2)

| Model | Calls | Picks kept after validation | Mean latency (client, us-east sandbox to us-west-2) | Mean tokens in / out | Cost per call |
|---|---|---|---|---|---|
| Nova 2 Lite `us.amazon.nova-2-lite-v1:0` (first prompt) | 3 | 12 / 21 (all drops were overlaps) | 3.5 s | 2,718 / 553 | about $0.0024 |
| Nova 2 Lite (final prompt: put overlapping options into alts, check end <= next start) | 6 | 25 / 30 | 2.6 s (1.7 to 3.8 s) | 2,771 / 408 | about $0.0020 |
| Claude Haiku 4.5 `us.anthropic.claude-haiku-4-5-20251001-v1:0` (3 runs of 3 days) | 9 | 22 / 26 in the 6 calls that parsed; in 3 of 9 calls `picks` came back as a JSON string with invalid JSON (for example a missing comma), giving 0 picks | 4.3 to 5.7 s | 3,300 to 3,380 / 790 to 860 | about $0.0081 |

Chosen: Nova 2 Lite (the app's `cfg.modelId`). It was faster, about 4 times cheaper, its tool output always parsed, and the remaining overlaps are removed or turned into alternatives by the validation. Haiku's reasons were a little more specific, but not enough to justify the cost, the latency and a new IAM grant. No IAM change was needed: the authenticated role's existing `BedrockExplainImage` statement already allows `bedrock:InvokeModel` (which covers Converse) on that inference profile and its foundation model. Prices: Nova 2 Lite $0.00033 input / $0.00275 output per 1K tokens (AWS Price List API, us-west-2, as recorded in ASK_ARCHITECTURE.md); Haiku 4.5 $0.0011 / $0.0055 per 1K (US profile list price, not checked with the Price List API).

Production check: the Playwright runs against the deployed app (US26 to US30, US47 to US50) made real calls from the browser, and all of them settled within the test's wait. The screens passed the overlap, hop and catalog checks. Per-call latency and token counts in production were not logged separately (the app records `latencyMs` and `usage` in each cached entry, but nothing reads them yet), so the numbers above are the bench numbers.

### Cost estimate

- Per call: about 2,800 input + 400 output tokens = about $0.002.
- Conference week, one user: 5 days x (1 first plan + about 10 regenerations after 条件変更 / 作り直す) = about 55 calls = about $0.11, an upper estimate (since review v1, 参加する / 見送る no longer regenerate). Ten users: about $1.1. Cached days cost nothing.
- The README section コスト試算 combines this with the 質問 cost. Production per-call latency and tokens were not measured; the numbers above come from the bench.

### Why this design

- Top 30 candidates: a day has about 600 sessions (70k+ tokens for the whole catalog, slow and costly). The on-device scorer already encodes the user's tracks, keywords, levels, history and feasibility, so 30 keeps the prompt near 2.8k tokens while leaving the model real choices across the day.
- Forced tool call: the output has a schema, there is no free text to parse, and the model cannot answer outside the tool. Ids are short (`c0`) so the model cannot invent event ids; anything unknown is dropped.
- Validation in code: LLMs do not reliably respect time arithmetic (the first prompt lost about 40 percent of picks to overlaps). Every hard constraint (catalog membership, duplicates, overlaps, 30-minute venue hops, existing plans) is checked by the same functions the rule planner uses, and reco-check has a crafted bad output (unknown id, duplicate, overlap, impossible hop, clash with a plan) that must be removed.
- Cache: the plan depends on the day and the profile, so repeat visits are instant and free, and the plan stays stable while the user accepts or skips its picks.
- Default on: the user asked for Bedrock recommendations. The preference is a new field (`aiPlan`, default on) rather than the old opt-in flag (`useAi`, default off), so existing users get the new default until they turn it off; the data sent is listed next to the switch, in the データの扱い notice and once as a dismissable banner.
- Fallback: offline, a Bedrock error or a plan with no valid AI pick shows the rule + embedding plan with 「AI を使えませんでした。端末内のおすすめを表示します」 and a 再試行 button. With AI off, the screen says 「AI プランはオフです」.
- Not done: server-side generation (would need a Lambda and gives no benefit for one Converse call that the browser role can already make); streaming (the tool input is needed as a whole before validation).
