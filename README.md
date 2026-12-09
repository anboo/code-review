# code-review-page

A local code review page for AI agents. The agent opens it, you comment on lines like in GitLab, and the agent reads your comments and fixes the code.

No database, no build step, no cloud. Two files, one JSON per repository, one port on localhost.

**[Try the demo](https://anboodev.github.io/code-review-page/)** — the real page with baked-in data, comments work in memory.

![The review page in dark theme](docs/screenshot.png)

**[Watch the 45-second demo](media/demo.mp4)** — comment, mark viewed, switch theme, send the review.

## Why

An agent writes code and you cannot push it anywhere to leave a review: it is a worktree, an uncommitted mess, or a branch you are not allowed to publish. Reading a diff in a terminal gives you no way to say "not this line, this one".

So the agent calls one tool, a page opens, you click line numbers and type. Then you say "review done" and the agent reads a clean markdown list of your comments with `path:line` anchors and quoted code.

## Install

```sh
npx code-review-page install
```

It finds the clients you already have and adds the MCP server to each: **opencode**, **Claude Code**, **Claude Desktop**, **Cursor**, **Codex**, **Windsurf**, **Zed**. Files it cannot parse safely are left alone and it prints a snippet to paste.

```sh
npx code-review-page install --client cursor      # just one
npx code-review-page install --print              # show snippets, touch nothing
npx code-review-page install --dry-run            # show what would change
```

For anything else, add this to your MCP config and restart the client:

```json
{
  "mcpServers": {
    "review": {
      "command": "npx",
      "args": ["-y", "code-review-page"]
    }
  }
}
```

## The loop

1. The agent calls `open_review` — the page opens at `http://127.0.0.1:7331/?repo=<path>`.
2. You comment: click a line number, `Shift`+click for a range, `Ctrl`+`Enter` to save.
3. You say "review done" in the chat.
4. The agent calls `get_comments`, fixes the code and closes comments with `resolve_comments`.

The page re-reads the diff every 2.5 s, so it follows the agent while it works. A comment whose line changed is marked **outdated** instead of silently pointing at the wrong code.

## Reviewing a folder or whole files

`open_review({paths: ["src/lib", "README.md"]})` shows those files in full instead of a diff. Folders are walked recursively, `.gitignore` is respected, up to 200 files and 5 MB each. Line numbers are real file lines, so comments work the same in both modes.

Agents can post their own findings with `add_comments` — that is what "send a few agents to review this folder" looks like: subagents write findings, you triage them on the same page. Comments carry an author, `you` or `agent`.

## Tools

| Tool | What it does |
| --- | --- |
| `open_review` | Opens the page and returns the URL, the file list and the diff stat. Args: `repo`, `base`, `paths`, `context`. |
| `get_comments` | Markdown with every open comment: `path:line`, quoted code, text, id. |
| `add_comments` | Posts agent findings on the page. |
| `resolve_comments` | Resolves by id and reports per-id status plus what is still open. |
| `review_status` | Cheap poll: files, open comments with ids, round, mode. |

## What you get in the page

- unified diff with syntax highlighting, light and dark theme;
- comments on any line, ranges, on removed lines too;
- "viewed" per file, auto-reset when the file changes again, and a filter to hide viewed files;
- resolved comments hidden behind a counter, filter by path, collapse all;
- keyboard: `n`/`p` next/previous change, `f` next unviewed file, `v` mark the file at the top as viewed, `/` filter;
- "Send review" pins a round and reminds you what is left; "copy as markdown" for pasting elsewhere.

## Diff base

The first time a review opens, the merge-base with the main branch (`origin/main`, `main`, `master`, `develop`) is remembered, or `HEAD` if there is none. The diff is always that base against the working tree, so commits the agent makes along the way are included. Change it from the scope chip in the header or with `open_review({base: "origin/main"})`.

## State

`~/.local/state/code-viewer/<sha1 of the repo path>.json` on Linux and macOS, `%LOCALAPPDATA%\code-viewer\` on Windows — comments, viewed marks, base, round, mode. Nothing is written inside the repository.

| Variable | Meaning |
| --- | --- |
| `CODE_VIEWER_PORT` | port, default `7331` |
| `CODE_VIEWER_STATE` | state directory |
| `CODE_VIEWER_NO_OPEN` | never open the browser automatically |

Several sessions and agents can work on one repository: the state file is shared and writes are guarded by a lock file. Only one process can hold the port; the others retry with backoff and take over when it dies.

The page is bound to `127.0.0.1` and checks `Host`, `Origin` and `content-type`, so a foreign web page cannot read your repositories through DNS rebinding or post to it.

## Without an agent

```sh
npx code-review-page
# or
node server.mjs &
xdg-open "http://127.0.0.1:7331/?repo=$(pwd)"   # open / start "" <url> on macOS / Windows
```

## Limits

Unified diff only, no side-by-side. Comments are flat, no reply threads. Diffs over 3000 lines and binary files start collapsed. It is a personal review tool, not a GitLab replacement.

## Development

```sh
npm test                 # 16 regression checks: diff parsing, security, locking, paths
npm run demo             # rebuild docs/index.html from ui.html and demo/payload.json
```

`server.mjs` is the HTTP API and the MCP server; `ui.html` is the whole page. `vendor/` is highlight.js, downloaded once.

MIT.
