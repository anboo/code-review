# TASK-VIEWED-REALTIME-1 — a changed file loses its "viewed" mark, and the page updates live

| Field | Value |
|---|---|
| Module | Review page: viewed marks, live updates |
| Status | draft |
| Date | 2026-12-09 |
| Files | `server.mjs`, `ui.html`, `scripts/build-demo.mjs` (demo stub), `test/audit.test.mjs`, `README.md` (the 2.5 s sentence) |

## 1. Goal

Two things are wrong today:

1. **Viewed survives an edit.** `state.viewed[path]` keeps the hash of the content the user looked at,
   and the page only hides a file when `viewed[path] === file.fileHash`. The intent is right, but the
   check lives only in the UI and only runs on whatever payload the tab happens to hold. A tab that
   missed a reload keeps showing the file as viewed; the state file also keeps dead entries for files
   that were deleted, renamed or changed many times over.
2. **Updates are polled.** The page re-reads `/api/review` every 2.5 s (and not at all while the tab
   is hidden). The user marks a file viewed, the agent edits it, and for a noticeable moment the page
   still shows it as viewed.

After this task: a file that changes after being marked viewed is un-viewed immediately, in every
open tab, and the page follows the agent without polling.

## 2. Behavior

### 2.1 Viewed is bound to content, not to a click

A file is viewed iff the user marked it viewed **and** the file's current `fileHash` equals the hash
recorded at marking time. This rule already matches the UI comparison; it now becomes the server's
rule too, applied on every payload build:

- `reviewPayload()` receives `files` from `payloadFiles()` and returns `viewed` containing **only**
  entries whose `path` is still present in `files` and whose hash still matches.
- Entries with a different hash are dropped from the returned payload, so the page and `/api/review`
  agree. The stored entry may be dropped too — a file whose content is later reverted to exactly the
  same text is a corner case nobody wants; treat "changed at least once" as "not viewed".
- Entries for paths no longer in the diff (deleted, renamed, or the base/paths changed) are dropped.

Marking a file viewed keeps working as today: `POST /api/viewed {path, viewed, hash}` with the
`fileHash` from the payload the user is looking at. `hash` is required for `viewed: true`; reject a
missing hash with 400 instead of storing `undefined`.

Renamed files are un-viewed, even though the content may be identical: the path is the identity here,
and the diff shows it under a new name. Say so in the release note, do not try to follow renames.

### 2.2 Live updates over SSE

Replace the 2.5 s poll with a server-sent-events stream:

- `GET /api/events?repo=<path>` → `text/event-stream`, `retry: 2000`, a `: ping` comment every 15 s.
- Each event is `event: review` with `data:` = the same JSON as `/api/review`, i.e. the full payload.
  The payload is small (a review page, not a repo), so sending the whole thing keeps the client dumb:
  one code path for first load, push and reconnect.
- The server keeps a set of subscribers per repo. It recomputes `diffHash`/`round`/`comments`/
  `viewed` on its own tick (1 s, only while at least one subscriber exists and only for repos with
  subscribers) and pushes when the tuple changes. The client no longer needs to know what changed.
- The same state write path (`mutate`) and file reads make a change visible on the next tick: no
  inotify, no new dependency, no per-file watches.
- Client: if `EventSource` opens, disable the `/api/review` interval; on `error`, `EventSource`
  reconnects by itself, and on every `open` the page fetches one full payload (covers time offline).
  If `EventSource` is unavailable or the stream 404s (the demo stub), fall back to the existing 2.5 s
  poll unchanged.
- Do not push while the user is typing a comment: the client already shows the "code changed while you
  were typing" banner; SSE uses the same `signature()` comparison and the same `S.editing` gate.

### 2.3 What the user sees

- Zero flicker: if the active file changed, keep the scroll position of the active file when
  re-rendering (currently a full `render()` scrolls to the file head only for `?file=` links; verify
  the active file stays put on a live update).
- A short inline notice on a file that just lost its viewed mark: `changed, marked unviewed`, cleared
  when the user marks it viewed again or opens another file. Not a toast, not a modal.
- The "N of M viewed" counter and "Hide viewed" list update with the same push.
- If the user is editing, none of this re-renders under them; the banner appears and the payload is
  applied on refresh.

## 3. Edge cases

| Case | Expected |
|---|---|
| File edited and reverted between two ticks | Hash returns to the recorded value only if the stored entry was kept; we drop it, so it stays unviewed. Acceptable and documented. |
| `context` changed from the header | `fileHash` does not depend on hunk context (`server.mjs:227`), so viewed marks survive a context change. Keep it that way. |
| Whole-file mode | Hash is over file lines; edits un-view the file the same way. |
| Base change / `paths` change | Files that left the payload lose their viewed entries. |
| `reset` | Clears `viewed` as today. |
| Two tabs, two agents | Both tabs get the same push; the state file lock makes concurrent writes safe. |
| Tab hidden | `EventSource` still receives; when the tab becomes visible, fetch once to be sure (`visibilitychange`). |
| Server restart | Clients' streams error and reconnect; the first event is a full payload. |
| No subscribers | No tick, no git calls — idle cost must stay at zero. |

## 4. API summary

```
GET  /api/events?repo=<path>        SSE: event: review, data: <payload> (same shape as /api/review)
POST /api/viewed {path, viewed, hash}   hash required when viewed: true
GET  /api/review?repo=&context=     unchanged, viewed already filtered to current hashes
```

`viewed` in the JSON payload is the filtered map, never the raw state file.

## 5. Tests

Add to `test/audit.test.mjs` (same `ok(name, cond)` style, no new deps):

1. Mark a file viewed, edit the file, fetch `/api/review`: the path is not in `viewed`.
2. Mark viewed, edit an unrelated file: the mark stays.
3. Mark viewed, `git mv` the file: old path is gone from `viewed`, new path is not viewed.
4. `POST /api/viewed` with `viewed: true` and no `hash` → 400.
5. Open `/api/events`, edit a file, assert one `event: review` frame arrives within 3 s and its
   `viewed` excludes the edited file. Close the stream and assert the server's tick stops (no
   assertion possible directly — at least assert the process exits cleanly on close).

## 6. Out of scope

- Per-hunk viewed marks.
- Following renames.
- WebSockets, auth, multi-user presence.
- Persisting viewed across `round` submissions differently from today.
