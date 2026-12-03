# JSON / HTML export format (picker state v2, v1 still readable)

## JSON file (primary)

The always visible "JSON で保存" button (header, next to the import button) writes `reinvent2026-picker.json`: the state object below, pretty printed, `application/json`. It works before any result (`result: null`; conditions and chat only). A notice under the button says the file contains the chat. Importing aborts a pending chat request so a late reply cannot overwrite the imported state. Import ("取り込んで再開 (JSON / HTML)", or drop) accepts `.json` and the legacy HTML export. A file whose text starts with `{` is passed to `parseState` directly; anything else is read as HTML. The JSON limit is `MAX_STATE_BYTES` (512 KB), checked on `File.size` before reading; HTML keeps 1.5 MB. The schema is version 2 (see "Versioning and compatibility policy"). Nothing from the file is inserted into the DOM.

## HTML file (secondary, print friendly)

The rest of this document describes the HTML file.

The "HTML で保存" button writes one self-contained HTML file. A person can read and print it. The app can import it to restore the conditions and the result ("HTML を取り込んで再開"). Code: `web/src/core/state.ts` (schema, `parseState`, `rebuildDays`; pure TypeScript, shared with the Lambda in phase 2), `web/src/exportHtml.ts` (`toHtml`), `web/src/importHtml.ts` (import), `web/src/catalog.ts` (bundled catalog, lazy chunk). Checks: `web/scripts/state-check.mjs` (every build), `qa/tests/htmlio.spec.ts`.

## File layout

- `<!doctype html><html lang="ja">`, UTF-8, light colors, `@media print`, no external resource of any kind (no link, img, script src, @import, font). Works offline from `file://`.
- Meta CSP: `default-src 'none'; style-src 'unsafe-inline'`. There is no script-src, so nothing executes even if a script element is added.
- Visible body: conditions, then per day and time slot the first and second candidate with Japanese title, English title, reason, time, venue and room, level, format, session code, and the source link (the full catalog search URL as link text, `target=_blank rel="noopener noreferrer"`, see `docs/SOURCE_LINKS.md`).
- Machine readable state: exactly one `<script type="application/json" id="picker-state">`. The JSON has every `<` written as `\u003c` (and U+2028/2029 escaped), so it cannot contain `</script>` or `<!--`. All other text is HTML escaped (`& < > " '`).

## State schema (version 2)

```
{
  "schema": "reinvent-picker-state",
  "version": 2,
  "createdAt": "2026-11-24T02:10:58.969Z",
  "dataset": { "eventsHash": "<16 hex>", "count": 2816 },
  "input": PickerInput,            // exactly what is sent to /api/recommend; validated by validateInput. experience and goal are lists (empty = no preference)
  "form":  { "keywords", "role": [], "years": [], "certs": [], "services": [] },   // side panel values that input.keywords is composed from
  "chat":  { "turns": [{ "role": "user" | "assistant", "text" }], "summary": "", "turnCount": 0 },  // phase 2: recent turns (max 6 written by the app), summary of older talk, user messages sent. turnCount is optional (missing = number of user turns)
  "result": null | {
    "summary": "", "mode": "ai" | "fallback", "inputHash": "<16 hex or empty>",
    "days": [{ "date": "2026-12-01", "items": [{ "code", "id", "rank": 1 | 2, "reason", "source": "ai" | "rule" }] }]
  }
}
```

- `dataset.eventsHash` is the first 16 hex of SHA-256 over the catalog event ids joined by `\n` (`web/src/catalog.ts`).
- The result keeps only ids, ranks and reasons. Titles, times, rooms, level, format and track are rebuilt on import from the bundled catalog and `titlesJa.json`. A rank 2 item follows its rank 1 item (same slot). Ids not in the catalog are ignored and reported.
- Event ids look like `CODE@2026-12-01T09:00` (a few have only a date).

## Limits and validation (import)

Import never inserts the file into the page. The HTML is parsed with `DOMParser` (inert: no scripts, no loads), only the text of `script#picker-state` (type `application/json`, exactly one) is read, then `parseState` validates it. Strict allowlists, unknown fields dropped, no prototype keys copied (only own, named properties are read).

| Item | Limit |
| --- | --- |
| File size (checked on `File.size` first) | 1.5 MB for the HTML, 512 KB for the JSON |
| `input` | `validateInput` (`core/schema.ts`): types, enums, lengths, day/venue/track allowlists |
| days / items per day | at most 6 / 40; `date` must be a conference day |
| `id`, `code` | patterns `^[A-Za-z0-9._-]{1,40}@\d{4}-\d\d-\d\d(T\d\d:\d\d)?$`, `^[A-Za-z0-9-]{0,40}$` |
| `reason` / `summary` | sanitized (tags, control chars removed), 300 / 400 chars |
| chat turns / text / summary | 40 / 2000 / 2000 chars, role allowlist |
| form labels | 60 chars, at most 8 per list; the UI keeps only known roles, years, certs, services |

Errors (shown in a Banner, nothing restored): not JSON, wrong `schema`, `version` not an integer >= 1, invalid `input`, invalid result structure, too large, state element missing or duplicated.

## Versioning and compatibility policy

- `version` is an integer. Current: 2.
- Additive changes (new optional fields) keep the version. Readers ignore unknown fields.
- Any change that alters the meaning of an existing field bumps the version; the new reader keeps reading all older versions.
- Version 2 (Issue 24, optional multi-select) changes two things. `input.experience` and `input.goal` are lists (empty means no preference), and `form.role` and `form.years` are lists of labels. `input.days` may be empty (read as all six conference days).
- Compatibility rule: the reader accepts both shapes forever. `validateInput` reads a scalar `experience` or `goal` as a one element list, a missing one as the legacy default (`saa`, `handson`), and `form.role` or `form.years` given as a string as a one element list (an empty string is an empty list). The writer always writes version 2. Version 1 JSON and HTML files, and the sessionStorage memory written by older builds (`reinvent-picker:session:v1`, same two differences in `input` and `extras`), load unchanged. `web/scripts/fixtures/` holds a v1 state, a v1 HTML export, a v1 session memory and a legacy chat patch that `state-check.mjs` and `chat-check.mjs` read on every build.
- Hash rule: `normalizeInput` writes `experience` and `goal` as a plain string when exactly one value is selected, so `inputHash` (share links `#r=<16 hex>` and the server cache keys) of every input made before version 2 is unchanged. `core-check.mjs` compares nine legacy inputs with hard-coded hashes and with their candidate and rule plan ids.
- A file with `version` greater than the reader's is not rejected: the fields known to v1 are restored and a warning is shown ("新しい版で保存されたファイルです"). A file with a different `dataset.eventsHash` is restored with a warning, and sessions missing from the bundled catalog are skipped and counted.
- Phase 2 (chat and session memory) fills `chat` without a version change. `turnCount` was added as an optional field. The visible HTML shows the summary and the turns as plain text, and the app warns before saving that the chat is included.
