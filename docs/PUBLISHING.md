# Publishing

Everything below is a checklist for the first release. Nothing here runs by itself.

## 0. Before anything

The GitHub username in the README demo link and `LICENSE` is a guess (`anboodev`). Fix both, then add the repository to `package.json`:

```json
"repository": { "type": "git", "url": "git+https://github.com/<you>/code-review-page.git" },
"homepage": "https://<you>.github.io/code-review-page/",
"bugs": { "url": "https://github.com/<you>/code-review-page/issues" }
```

The package name `code-review-page` was free on npm at the time of writing. Check again:

```sh
npm view code-review-page version
```

If it is taken, rename it in `package.json` and in `bin/cli.mjs` snippets (they use `npx -y code-review-page`).

## 1. Check the tarball

```sh
npm pack --dry-run
```

`files` in `package.json` limits the tarball to `server.mjs`, `ui.html`, `vendor/`, `bin/`, README and LICENSE. `docs/`, `demo/`, `scripts/` and `test/` stay out.

Install the packed tarball somewhere clean and start it once:

```sh
npm pack
mkdir /tmp/cvpkg && cd /tmp/cvpkg && npm init -y && npm i /path/to/code-review-page-1.0.0.tgz
npx code-review-page install --dry-run
```

## 2. npm

```sh
npm login
npm publish --access public
```

Then:

```sh
npx -y code-review-page@1.0.0 install --print
```

Bump with `npm version patch|minor|major` and publish again.

## 3. GitHub Pages demo

The demo is a static page in `docs/`, built by `npm run demo` from the real `ui.html` plus `demo/payload.json`, with the network replaced by an in-memory stub.

1. Push the repository.
2. Settings → Pages → Source: *Deploy from a branch* → branch `main`, folder `/docs` → Save.
3. `docs/.nojekyll` is already there, so files starting with `_` are served.
4. Re-run `npm run demo` after UI changes and commit `docs/`.

The demo answers to `?theme=dark` and `?theme=light`.

## 4. Where to list the MCP

In rough order of return on effort:

| Place | How |
| --- | --- |
| npm | done above — most clients install from here |
| [Smithery](https://smithery.ai) | submit the GitHub repo; it indexes stdio servers from `package.json` and a `smithery.yaml` |
| [mcp.so](https://mcp.so) | "Submit" form: name, repo, one-line description, category |
| [Glama](https://glama.ai/mcp/servers) | claims servers from GitHub automatically once the repo has the `mcp` topic |
| [PulseMCP](https://www.pulsemcp.com) | submit form, needs a short description and the install command |
| [mcpservers.org](https://mcpservers.org) | submit form, same data |
| [modelcontextprotocol/servers](https://github.com/modelcontextprotocol/servers) | PR adding a line under *Community Servers*, needs a working install and a README section |

Add these GitHub topics to the repo: `mcp`, `mcp-server`, `code-review`, `git`, `ai-agents`.

Wording that has worked for similar tools: "Review your AI agent's diff in the browser, comment on lines, the agent reads the comments and fixes the code. Local, no database."

## 5. Video

`npm run record` writes `media/demo.mp4` and `media/poster.png` from the demo page through Chrome DevTools Protocol, with an English voiceover through edge-tts (or burned-in captions when TTS is unavailable). The script needs Chrome and ffmpeg on `PATH`; it starts its own HTTP server and headless Chrome.

The mp4 is committed (9 MB) so the README link works out of the box. If re-recording starts to bloat the history, move it to a release asset and point the README there:

```md
[![demo](media/poster.png)](https://github.com/<you>/code-review-page/releases/download/v1.0.0/demo.mp4)
```

## 6. After the first release

- Watch the port: `CODE_VIEWER_PORT` exists for the case where 7331 is taken.
- Windows paths and `cmd /c start` are implemented but have not been run on a real Windows machine — worth one manual check.
- The installer writes into other tools' config files. It backs them up as `<file>.bak`; keep that behaviour.
