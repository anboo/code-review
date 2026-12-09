#!/usr/bin/env node
// Code review page for a local git diff, served over HTTP and exposed as an MCP server.
// No dependencies, no database: state is one JSON file per repository.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { execFileSync, spawn } from 'node:child_process'
import readline from 'node:readline'
import { fileURLToPath } from 'node:url'

// fileURLToPath, not url.pathname: on Windows the latter yields "/C:/..." with %20 escapes
const ROOT = path.dirname(fileURLToPath(import.meta.url))
const PORT = Number(process.env.CODE_VIEWER_PORT || 7331)
const STATE_DIR = process.env.CODE_VIEWER_STATE || (process.platform === 'win32'
  ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'code-viewer')
  : path.join(os.homedir(), '.local', 'state', 'code-viewer'))
const MAX_UNTRACKED_BYTES = 2_000_000
const MAX_FILE_BYTES = 5_000_000
const MAX_FILES = 200
const BIG_FILE_LINES = 3000

// ---------------------------------------------------------------- git

function git(repo, args) {
  return execFileSync('git', ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function tryGit(repo, args) {
  try { return git(repo, args) } catch { return null }
}

function repoRoot(dir) {
  const out = tryGit(dir, ['rev-parse', '--show-toplevel'])
  return out ? out.trim() : null
}

function revParse(repo, ref) {
  const out = tryGit(repo, ['rev-parse', '--verify', '--quiet', ref + '^{commit}'])
  return out ? out.trim() : null
}

const DEFAULT_BRANCHES = ['origin/HEAD', 'origin/main', 'origin/master', 'main', 'master', 'develop', 'trunk']

function detectBase(repo) {
  for (const ref of DEFAULT_BRANCHES) {
    const sha = revParse(repo, ref)
    if (!sha) continue
    const mb = tryGit(repo, ['merge-base', 'HEAD', sha])
    if (mb) return { sha: mb.trim(), ref }
  }
  const head = revParse(repo, 'HEAD')
  return head ? { sha: head, ref: 'HEAD' } : { sha: null, ref: '(no commits)' }
}

// ---------------------------------------------------------------- state

function statePath(repo) {
  const id = crypto.createHash('sha1').update(repo).digest('hex').slice(0, 12)
  return path.join(STATE_DIR, id + '.json')
}

function emptyState(repo) {
  return { repo, base: null, baseRef: '', round: 1, mode: 'diff', paths: [], openedAt: null, comments: [], viewed: {} }
}

function loadState(repo) {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(repo), 'utf8'))
    return { ...emptyState(repo), ...s, repo }
  } catch {
    return emptyState(repo)
  }
}

function saveState(s) {
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const file = statePath(s.repo)
  const tmp = file + '.' + process.pid + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2))
  fs.renameSync(tmp, file)
}

// Every MCP instance and every HTTP request is a separate writer on the same file:
// read-modify-write needs a lock or a parallel agent silently loses a comment.
const SLEEP = new Int32Array(new SharedArrayBuffer(4))
function readSmall(file) {
  try { return fs.readFileSync(file, 'utf8').trim() } catch { return '' }
}
function pidAlive(pid) {
  if (!pid) return false
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}
function withLock(repo, fn) {
  fs.mkdirSync(STATE_DIR, { recursive: true })
  const lock = statePath(repo) + '.lock'
  const mine = String(process.pid)
  const until = Date.now() + 2000
  let fd
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx')
      fs.writeSync(fd, mine)
      break
    } catch (e) {
      if (e.code !== 'EEXIST') throw e
      const holder = Number(readSmall(lock))
      // only a dead holder's lock may be taken over
      if (!pidAlive(holder)) { try { fs.unlinkSync(lock) } catch {}; continue }
      if (Date.now() > until) throw new Error(`review state is busy (locked by pid ${holder}), retry`)
      Atomics.wait(SLEEP, 0, 0, 10)
    }
  }
  try {
    return fn()
  } finally {
    try { fs.closeSync(fd) } catch {}
    if (readSmall(lock) === mine) { try { fs.unlinkSync(lock) } catch {} }
  }
}

function mutate(repo, fn) {
  return withLock(repo, () => {
    const st = loadState(repo)
    const out = fn(st)
    saveState(st)
    return out
  })
}

// ---------------------------------------------------------------- helpers

function unquote(p) {
  if (p.startsWith('"') && p.endsWith('"')) {
    const body = p.slice(1, -1)
    return body.replace(/\\(["\\])/g, '$1').replace(/\\t/g, '\t').replace(/\\n/g, '\n')
  }
  return p
}

// git always speaks forward slashes; Windows paths do not
function normalizeRel(p) {
  return String(p).replace(/\\/g, '/').replace(/^\.\//, '')
}

function fileLineText(repo, rel, start, end) {
  try {
    const lines = fs.readFileSync(path.join(repo, normalizeRel(rel)), 'utf8').split('\n')
    const out = lines.slice(start - 1, end)
    return out.length ? out.join('\n') : null
  } catch {
    return null
  }
}

function openInBrowser(url) {
  const [cmd, argv] = process.platform === 'darwin'
    ? ['open', [url]]
    : process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : ['xdg-open', [url]]
  try {
    const child = spawn(cmd, argv, { detached: true, stdio: 'ignore' })
    child.on('error', () => {}) // no browser, no problem
    child.unref()
  } catch {}
}

function hashText(s) {
  return crypto.createHash('sha1').update(s).digest('hex').slice(0, 12)
}

function stripPrefix(p) {
  // git appends a raw tab to ---/+++ paths that contain spaces or non-ASCII
  p = p.replace(/\t+$/, '')
  p = unquote(p)
  return p.startsWith('a/') || p.startsWith('b/') ? p.slice(2) : p
}

// ---------------------------------------------------------------- diff

function parseDiff(raw) {
  const files = []
  let cur = null
  let hunk = null
  let oldNo = 0
  let newNo = 0
  for (const line of raw.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const m = /^diff --git (a\/.*) (b\/.*)$/.exec(line)
      cur = { path: null, oldPath: null, status: 'modified', binary: false, additions: 0, deletions: 0, hunks: [] }
      if (m) { cur.oldPath = stripPrefix(m[1]); cur.path = stripPrefix(m[2]) }
      files.push(cur)
      hunk = null
      continue
    }
    if (!cur) continue
    if (line.startsWith('new file mode')) { cur.status = 'added'; cur.oldPath = null; continue }
    if (line.startsWith('deleted file mode')) { cur.status = 'deleted'; continue }
    if (line.startsWith('rename from ')) { cur.oldPath = stripPrefix(line.slice(12)); cur.status = 'renamed'; continue }
    if (line.startsWith('rename to ')) { cur.path = stripPrefix(line.slice(10)); cur.status = 'renamed'; continue }
    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) { cur.binary = true; continue }
    // inside a hunk, "--- foo" / "+++ foo" are removed/added code, not file headers
    if (!hunk && line.startsWith('--- ')) { const p = line.slice(4); if (p !== '/dev/null') cur.oldPath = stripPrefix(p); continue }
    if (!hunk && line.startsWith('+++ ')) { const p = line.slice(4); if (p !== '/dev/null') cur.path = stripPrefix(p); continue }
    if (line.startsWith('@@')) {
      const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (!m) continue
      hunk = { oldStart: +m[1], newStart: +m[3], lines: [] }
      cur.hunks.push(hunk)
      oldNo = hunk.oldStart
      newNo = hunk.newStart
      continue
    }
    if (!hunk) continue
    const c = line[0]
    if (c === '+') { hunk.lines.push({ t: '+', o: null, n: newNo++, text: line.slice(1) }); cur.additions++ }
    else if (c === '-') { hunk.lines.push({ t: '-', o: oldNo++, n: null, text: line.slice(1) }); cur.deletions++ }
    else if (c === ' ') { hunk.lines.push({ t: ' ', o: oldNo++, n: newNo++, text: line.slice(1) }) }
  }
  for (const f of files) {
    if (!f.path) f.path = f.oldPath
    f.fileHash = hashText(f.status + '\n' + f.hunks.map(h => h.lines.map(l => l.t + l.text).join('\n')).join('\n'))
  }
  return files
}

function untrackedDiff(repo) {
  const out = tryGit(repo, ['ls-files', '-z', '--others', '--exclude-standard'])
  if (!out) return ''
  let s = ''
  for (const rel of out.split('\0')) {
    if (!rel) continue
    const abs = path.join(repo, rel)
    let st
    try { st = fs.statSync(abs) } catch { continue }
    if (!st.isFile() || st.size > MAX_UNTRACKED_BYTES) continue
    let buf
    try { buf = fs.readFileSync(abs) } catch { continue } // unreadable file must not kill the page
    if (buf.includes(0)) continue
    const lines = buf.toString('utf8').split('\n')
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    s += `diff --git a/${rel} b/${rel}\nnew file mode 100644\n--- /dev/null\n+++ b/${rel}\n@@ -0,0 +1,${lines.length} @@\n`
    s += lines.map(l => '+' + l).join('\n') + '\n'
  }
  return s
}

// The empty tree: lets a repo without any commit show its staged files
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

function buildDiff(repo, base, context) {
  const ctx = Math.max(0, Math.min(200, Number(context) || 3))
  const tracked = tryGit(repo, ['diff', '--no-color', '--no-ext-diff', '--find-renames', '-U' + ctx, base || EMPTY_TREE, '--']) || ''
  const files = parseDiff(tracked + untrackedDiff(repo))
  for (const f of files) {
    f.lineCount = f.hunks.reduce((n, h) => n + h.lines.length, 0)
    f.big = f.lineCount > BIG_FILE_LINES
  }
  return { files, diffHash: hashText(files.map(f => f.path + ':' + f.fileHash).join('|')), context: ctx }
}

function collectPaths(repo, paths) {
  const out = new Set()
  for (const raw of paths) {
    const abs = path.resolve(repo, String(raw))
    const rel = path.relative(repo, abs)
    if (rel.startsWith('..') || path.isAbsolute(rel)) continue
    let st
    try { st = fs.statSync(abs) } catch { continue }
    if (st.isFile()) { out.add(normalizeRel(rel)); continue }
    if (!st.isDirectory()) continue
    const listing = tryGit(repo, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', normalizeRel(rel) || '.'])
    if (!listing) continue
    for (const f of listing.split('\0')) if (f) out.add(normalizeRel(f))
  }
  return [...out].sort().slice(0, MAX_FILES)
}

function buildWholeFiles(repo, paths) {
  const files = []
  for (const rel of collectPaths(repo, paths || [])) {
    let buf
    try { buf = fs.readFileSync(path.join(repo, rel)) } catch { continue }
    const base = { path: rel, oldPath: null, status: 'file', additions: 0, deletions: 0, hunks: [], whole: true }
    if (buf.length > MAX_FILE_BYTES || buf.subarray(0, 8192).includes(0)) {
      files.push({ ...base, binary: true, lineCount: 0, big: false, fileHash: hashText(rel + ':' + buf.length) })
      continue
    }
    const lines = buf.toString('utf8').split('\n')
    if (lines.length && lines[lines.length - 1] === '') lines.pop()
    files.push({
      ...base,
      binary: false,
      hunks: lines.length ? [{ oldStart: 0, newStart: 1, lines: lines.map((text, i) => ({ t: ' ', o: null, n: i + 1, text })) }] : [],
      lineCount: lines.length,
      big: lines.length > BIG_FILE_LINES,
      fileHash: hashText(lines.join('\n')),
    })
  }
  return files
}

function payloadFiles(repo, st, context) {
  if (st.mode === 'files') {
    const files = buildWholeFiles(repo, st.paths)
    return { files, diffHash: hashText(files.map(f => f.path + ':' + f.fileHash).join('|')), context: 3 }
  }
  let base = st.base
  // a base from a rewritten or replaced repository must not freeze the review empty
  if (base && !revParse(repo, base)) {
    const b = detectBase(repo)
    base = b.sha
    mutate(repo, s => { if (s.base === st.base) { s.base = b.sha; s.baseRef = b.ref } })
  }
  return buildDiff(repo, base, context)
}

function reviewPayload(repo, context) {
  const st0 = loadState(repo)
  const { files, diffHash, context: ctx } = payloadFiles(repo, st0, context)
  const st = markOutdated(repo, files)
  return {
    repo,
    base: { sha: st.base, ref: st.baseRef },
    round: st.round,
    mode: st.mode,
    paths: st.paths,
    files,
    comments: st.comments,
    viewed: st.viewed,
    diffHash,
    context: ctx,
  }
}

// ---------------------------------------------------------------- markdown

function commentsMarkdown(repo, includeResolved) {
  const st = loadState(repo)
  const list = st.comments.filter(c => includeResolved || c.status !== 'resolved')
  const files = new Set(list.map(c => c.path)).size
  const lines = []
  lines.push(`# Review, round ${st.round}`)
  lines.push(`Repository: ${repo}`)
  lines.push(st.mode === 'files'
    ? `Mode: whole files (${st.paths.join(', ')})`
    : `Base: ${st.baseRef || '-'} (${st.base || '-'})`)
  lines.push('')
  if (!list.length) {
    lines.push(`No open comments${st.comments.length ? ` (${st.comments.length} resolved)` : ''}.`)
    return lines.join('\n')
  }
  lines.push(`Open comments: ${list.length} in ${files} file(s).`)
  lines.push('')
  const byFile = new Map()
  for (const c of list) {
    if (!byFile.has(c.path)) byFile.set(c.path, [])
    byFile.get(c.path).push(c)
  }
  for (const [file, cs] of byFile) {
    lines.push(`## ${file}`)
    lines.push('')
    for (const c of cs.sort((a, b) => a.startLine - b.startLine)) {
      const range = c.endLine && c.endLine !== c.startLine ? `${c.startLine}-${c.endLine}` : String(c.startLine)
      const flags = [c.side === 'old' ? 'old side, lines removed from the file' : 'new side', `round ${c.round}`]
      if (c.author === 'agent') flags.push('author: agent')
      if (c.status === 'resolved') flags.push('resolved')
      if (c.outdated) flags.push('OUTDATED: the line changed since the comment')
      lines.push(`### ${file}:${range} (${flags.join(', ')})`)
      if (c.lineText) {
        const all = c.lineText.split('\n')
        const shown = all.slice(0, 8)
        lines.push(shown.map(l => '> ' + l).join('\n'))
        if (all.length > shown.length) lines.push(`> ... ${all.length - shown.length} more line(s)`)
      }
      lines.push('')
      lines.push(c.body)
      lines.push('')
      lines.push(`id: ${c.id}`)
      lines.push('')
    }
  }
  return lines.join('\n')
}

function markOutdated(repo, precomputed) {
  const st = loadState(repo)
  const { files } = precomputed ? { files: precomputed } : payloadFiles(repo, st, 3)
  const byPath = new Map(files.map(f => [f.path, f]))
  const flags = new Map()
  for (const c of st.comments) {
    const f = byPath.get(c.path)
    const collected = []
    if (f) {
      for (const h of f.hunks) {
        for (const l of h.lines) {
          const n = c.side === 'old' ? l.o : l.n
          if (n != null && n >= c.startLine && n <= (c.endLine || c.startLine)) collected.push(l.text)
        }
      }
    }
    // a line outside the diff (an agent finding, an unchanged line) still lives in the file
    const text = collected.length
      ? collected.join('\n')
      : (c.side === 'new' ? fileLineText(repo, c.path, c.startLine, c.endLine || c.startLine) : null)
    flags.set(c.id, c.lineText != null && text !== c.lineText)
  }
  const dirty = st.comments.some(c => !!c.outdated !== flags.get(c.id))
  if (!dirty) return st
  return mutate(repo, s => {
    for (const c of s.comments) if (flags.has(c.id)) c.outdated = flags.get(c.id)
    return s
  })
}

// ---------------------------------------------------------------- http

function readBody(req) {
  return new Promise((resolve, reject) => {
    let b = ''
    req.on('data', c => { b += c; if (b.length > 4e6) req.destroy() })
    req.on('end', () => { try { resolve(b ? JSON.parse(b) : {}) } catch (e) { reject(e) } })
    req.on('error', reject)
  })
}

function sendJson(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(obj))
}

function sendFile(res, file, type) {
  try {
    const data = fs.readFileSync(file)
    res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' })
    res.end(data)
  } catch {
    res.writeHead(404).end('not found')
  }
}

function resolveRepo(input) {
  const dir = input && typeof input === 'string' ? path.resolve(input) : process.cwd()
  return repoRoot(dir)
}

// localhost alone is not a defence: a foreign page can reach 127.0.0.1 through DNS
// rebinding (Host check) or fire a form POST at it (Origin + content-type check).
function guardRequest(req) {
  const host = String(req.headers.host || '')
  if (![`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`].includes(host)) return 'forbidden host'
  if (req.method !== 'POST') return null
  const type = String(req.headers['content-type'] || '')
  if (!type.startsWith('application/json')) return 'content-type must be application/json'
  const origin = req.headers.origin
  if (origin && !/^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(origin)) return 'forbidden origin'
  return null
}

async function handleRequest(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1')
  const reject = guardRequest(req)
  if (reject) return sendJson(res, 403, { error: reject })
  try {
    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/index.html')) {
      return sendFile(res, path.join(ROOT, 'ui.html'), 'text/html; charset=utf-8')
    }
    if (req.method === 'GET' && url.pathname.startsWith('/vendor/')) {
      const name = path.basename(url.pathname)
      const type = name.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/javascript; charset=utf-8'
      return sendFile(res, path.join(ROOT, 'vendor', name), type)
    }
    if (url.pathname === '/api/review') {
      const repo = resolveRepo(url.searchParams.get('repo'))
      if (!repo) return sendJson(res, 400, { error: 'not a git repository' })
      ensureBase(repo)
      return sendJson(res, 200, reviewPayload(repo, url.searchParams.get('context')))
    }
    if (req.method === 'POST' && url.pathname.startsWith('/api/')) {
      const body = await readBody(req)
      const repo = resolveRepo(body.repo)
      if (!repo) return sendJson(res, 400, { error: 'not a git repository' })
      const action = url.pathname.slice(5)

      if (action === 'comment') {
        const c = body.comment || {}
        if (!c.path || !c.side || !c.startLine || !String(c.body || '').trim()) {
          return sendJson(res, 400, { error: 'path, side, startLine and body are required' })
        }
        const comment = mutate(repo, st => {
          const item = {
            id: 'c' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
            path: normalizeRel(c.path),
            side: c.side === 'old' ? 'old' : 'new',
            startLine: Number(c.startLine),
            endLine: Number(c.endLine || c.startLine),
            lineText: c.lineText ?? null,
            body: String(c.body).trim(),
            status: 'open',
            round: st.round,
            author: c.author === 'agent' ? 'agent' : 'user',
            outdated: false,
            createdAt: new Date().toISOString(),
          }
          st.comments.push(item)
          return item
        })
        return sendJson(res, 200, { ok: true, comment })
      }
      if (action === 'comment/update') {
        const updated = mutate(repo, st => {
          const c = st.comments.find(x => x.id === body.id)
          if (!c) return null
          if (typeof body.body === 'string') c.body = body.body.trim()
          if (body.status === 'open' || body.status === 'resolved') c.status = body.status
          return c
        })
        if (!updated) return sendJson(res, 404, { error: 'no such comment' })
        return sendJson(res, 200, { ok: true, comment: updated })
      }
      if (action === 'comment/delete') {
        mutate(repo, st => { st.comments = st.comments.filter(x => x.id !== body.id) })
        return sendJson(res, 200, { ok: true })
      }
      if (action === 'viewed') {
        mutate(repo, st => {
          if (body.viewed) st.viewed[normalizeRel(body.path)] = body.hash
          else delete st.viewed[normalizeRel(body.path)]
        })
        return sendJson(res, 200, { ok: true })
      }
      if (action === 'submit') {
        const round = mutate(repo, st => { st.round = (st.round || 1) + 1; return st.round })
        return sendJson(res, 200, { ok: true, round })
      }
      if (action === 'reset') {
        const b = detectBase(repo)
        mutate(repo, st => {
          st.comments = []
          st.viewed = {}
          st.round = 1
          st.base = b.sha
          st.baseRef = b.ref
        })
        return sendJson(res, 200, { ok: true })
      }
      if (action === 'base') {
        const ref = String(body.base || '').trim()
        if (!ref) return sendJson(res, 400, { error: 'empty base' })
        const sha = revParse(repo, ref)
        if (!sha) return sendJson(res, 400, { error: 'unknown revision: ' + ref })
        mutate(repo, st => { st.base = sha; st.baseRef = ref })
        return sendJson(res, 200, { ok: true, base: sha })
      }
      if (action === 'paths') {
        const paths = String(body.paths || '').split(',').map(s => s.trim()).filter(Boolean)
        mutate(repo, st => {
          if (paths.length) { st.mode = 'files'; st.paths = paths }
          else { st.mode = 'diff'; st.paths = [] }
        })
        return sendJson(res, 200, { ok: true })
      }
      return sendJson(res, 404, { error: 'no such action' })
    }
    res.writeHead(404).end('not found')
  } catch (e) {
    sendJson(res, 500, { error: String(e && e.message || e) })
  }
}

// A fresh server per attempt: calling listen() again on the same instance piles up
// 'listening' listeners. Another instance of this tool may already own the port.
let retryDelay = 3000
function startHttp() {
  const s = http.createServer(handleRequest)
  s.once('error', err => {
    if (err.code === 'EADDRINUSE') {
      s.close(() => {})
      setTimeout(startHttp, retryDelay)
      retryDelay = Math.min(retryDelay * 2, 30000)
      return
    }
    console.error('review: http', err.message)
  })
  s.listen(PORT, '127.0.0.1')
}
startHttp()

// ---------------------------------------------------------------- review ops

function ensureBase(repo, explicit) {
  if (explicit) {
    const sha = revParse(repo, explicit)
    if (!sha) throw new Error('unknown revision: ' + explicit)
    return mutate(repo, st => { st.base = sha; st.baseRef = explicit; return st })
  }
  const st = loadState(repo)
  if (st.base) return st
  const b = detectBase(repo)
  return mutate(repo, s => {
    if (!s.base) { s.base = b.sha; s.baseRef = b.ref }
    return s
  })
}

function reviewUrl(repo, context) {
  const q = new URLSearchParams({ repo })
  if (context) q.set('context', String(context))
  return `http://127.0.0.1:${PORT}/?${q}`
}

function summarize(repo) {
  const st0 = loadState(repo)
  const { files } = payloadFiles(repo, st0, 3)
  const st = markOutdated(repo, files)
  const add = files.reduce((n, f) => n + f.additions, 0)
  const del = files.reduce((n, f) => n + f.deletions, 0)
  const open = st.comments.filter(c => c.status !== 'resolved')
  return { st, files, add, del, open }
}

function openReview(args = {}) {
  const repo = resolveRepo(args.repo)
  if (!repo) throw new Error('not a git repository: ' + (args.repo || process.cwd()))
  const before = loadState(repo)
  ensureBase(repo, args.base)
  const paths = Array.isArray(args.paths) ? args.paths.map(String).filter(Boolean) : []
  const mode = paths.length ? 'files' : 'diff'
  const changed = before.mode !== mode || JSON.stringify(before.paths) !== JSON.stringify(paths)
  mutate(repo, st => {
    st.mode = mode
    st.paths = paths
    st.openedAt = new Date().toISOString()
  })
  const { st, files, add, del, open } = summarize(repo)
  const url = reviewUrl(repo, args.context)
  // a second open_review on an unchanged review must not spawn another tab
  if (!process.env.CODE_VIEWER_NO_OPEN && (!before.openedAt || changed || args.base)) openInBrowser(url)

  const header = [
    `Review page: ${url}`,
    `Repository: ${repo}`,
    mode === 'files'
      ? `Mode: whole files (${paths.join(', ')}), ${files.length} file(s)`
      : `Base: ${st.baseRef || '-'} (${st.base || '-'}), ${files.length} changed file(s), +${add}/-${del}`,
    `Open comments: ${open.length}, round ${st.round}`,
  ]
  if (files.length && files.length <= 25) {
    header.push('', mode === 'files'
      ? files.map(f => `${f.path} (${f.lineCount} lines)`).join('\n')
      : files.map(f => `${f.path} +${f.additions}/-${f.deletions}`).join('\n'))
  }
  header.push('', 'Ask the user to comment on the page and say when they are done, then call get_comments.')
  return header.join('\n')
}

// ---------------------------------------------------------------- MCP

const TOOLS = [
  {
    name: 'open_review',
    description:
      'Open the review page and return its URL. Without paths it reviews the current git diff; with paths it reviews whole folders/files, no diff needed. ' +
      'Use it when the user asks to see, open or review changes, or to have agents review a folder or files. ' +
      'Do not use it to read the diff yourself (git diff is cheaper). After opening, end your turn and ask the user to leave comments. ' +
      'State lives on disk per repository path, so a subagent in another worktree gets a separate empty review: pass repo explicitly.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository path (defaults to the current directory).' },
        base: { type: 'string', description: 'Base revision, e.g. origin/main or HEAD~3. Defaults to the merge-base with the main branch.' },
        paths: {
          type: 'array',
          items: { type: 'string' },
          description: 'Folders and files relative to the repo root to review in full, e.g. ["src/lib", "README.md"]. Folders are walked recursively, .gitignore is respected, up to 200 files.',
        },
        context: { type: 'number', description: 'Context lines around changes (default 3).' },
      },
    },
  },
  {
    name: 'get_comments',
    description:
      'Read the comments as markdown: path:line anchor, quoted code, text, id. Call it whenever the user says they are done, finished, looked, or fixed something, ' +
      'and after a session restart, because the state lives on disk and not in your context. If it says the review was never opened, call open_review first.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository path.' },
        include_resolved: { type: 'boolean', description: 'Include already resolved comments.' },
      },
    },
  },
  {
    name: 'add_comments',
    description:
      'Post your own findings on the review page, e.g. when the user asked agents to review a folder or files. The user reads and triages them. ' +
      'Keep them short and specific, do not repeat comments that are already open.',
    inputSchema: {
      type: 'object',
      properties: {
        repo: { type: 'string', description: 'Repository path.' },
        comments: {
          type: 'array',
          description: 'Findings.',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'File path relative to the repo root.' },
              line: { type: 'number', description: 'Line number in the file, as in an editor.' },
              end_line: { type: 'number', description: 'Last line of a multi-line finding.' },
              body: { type: 'string', description: 'Comment text.' },
            },
            required: ['path', 'line', 'body'],
          },
        },
      },
      required: ['comments'],
    },
  },
  {
    name: 'resolve_comments',
    description:
      'Mark comments resolved after the fix is actually in the code. Never resolve a comment you did not fix, and never resolve in bulk at the end of a turn. ' +
      'Returns per-id status, an echo of each comment and what is still open.',
    inputSchema: {
      type: 'object',
      properties: {
        ids: { type: 'array', items: { type: 'string' }, description: 'Comment ids from get_comments.' },
        repo: { type: 'string', description: 'Repository path.' },
      },
      required: ['ids'],
    },
  },
  {
    name: 'review_status',
    description: 'Cheap poll: file count, open comments with their path:line and ids, current round and mode. Use it instead of get_comments when you only need progress.',
    inputSchema: { type: 'object', properties: { repo: { type: 'string' } } },
  },
]

const INSTRUCTIONS = [
  'Review tool: opens a local page where the user leaves line comments, either on a git diff or on the contents of given folders and files.',
  'Loop: open_review, end your turn and ask the user to comment, the user says they are done, get_comments, apply the fixes, resolve_comments.',
  'If the user asks to send agents to review a folder or files, call open_review({paths}) and have subagents post findings through add_comments.',
  'Do not open the page unasked; at the end of a task with code changes you may offer a review.',
].join(' ')

function toolResult(text) {
  return { content: [{ type: 'text', text }] }
}

function callTool(name, args = {}) {
  const repo = resolveRepo(args.repo)
  if (!repo) throw new Error('not a git repository: ' + (args.repo || process.cwd()))

  if (name === 'open_review') return toolResult(openReview(args))

  if (name === 'get_comments') {
    const st = loadState(repo)
    if (!st.base && st.mode !== 'files' && !st.comments.length) {
      return toolResult(
        `No review has been opened for ${repo} yet. Call open_review first. ` +
        'State is keyed by repository path: a worktree is a separate review, so pass repo explicitly.',
      )
    }
    markOutdated(repo)
    return toolResult(commentsMarkdown(repo, !!args.include_resolved))
  }

  if (name === 'add_comments') {
    const list = Array.isArray(args.comments) ? args.comments : []
    if (!list.length) throw new Error('comments is empty')
    const added = mutate(repo, st => {
      const out = []
      for (const c of list) {
        const body = String(c.body || '').trim()
        const line = Number(c.line)
        if (!c.path || !line || !body) continue
        const end = Math.max(line, Number(c.end_line || line))
        const item = {
          id: 'c' + Date.now().toString(36) + crypto.randomBytes(3).toString('hex'),
          path: normalizeRel(c.path),
          side: 'new',
          startLine: line,
          endLine: end,
          lineText: fileLineText(repo, c.path, line, end),
          body,
          status: 'open',
          round: st.round,
          author: 'agent',
          outdated: false,
          createdAt: new Date().toISOString(),
        }
        st.comments.push(item)
        out.push(item)
      }
      return out
    })
    return toolResult(`Added ${added.length} comment(s).` + (added.length ? '\n' + added.map(c => `${c.path}:${c.startLine} ${c.body}`).join('\n') : ''))
  }

  if (name === 'resolve_comments') {
    const ids = (args.ids || []).map(s => String(s).trim().replace(/^id:\s*/, '').replace(/^#/, ''))
    if (!ids.length) throw new Error('ids is empty: pass the ids from get_comments')
    return toolResult(mutate(repo, st => {
      const lines = []
      let n = 0
      for (const id of ids) {
        const c = st.comments.find(x => x.id === id)
        if (!c) { lines.push(`not found: ${id}`); continue }
        if (c.status === 'resolved') { lines.push(`already resolved: ${c.path}:${c.startLine}`); continue }
        c.status = 'resolved'
        n++
        lines.push(`resolved: ${c.path}:${c.startLine} - ${c.body}`)
      }
      const open = st.comments.filter(c => c.status !== 'resolved')
      lines.push('', `Resolved now: ${n}. Still open: ${open.length}.`)
      if (open.length) lines.push(open.map(c => `${c.path}:${c.startLine} (${c.id})`).join('\n'))
      return lines.join('\n')
    }))
  }

  if (name === 'review_status') {
    const { st, files, add, del, open } = summarize(repo)
    return toolResult([
      st.mode === 'files'
        ? `Mode: whole files (${st.paths.join(', ')}), ${files.length} file(s).`
        : `Files: ${files.length}, lines +${add}/-${del}. Base: ${st.baseRef || '-'} (${st.base || '-'}).`,
      `Open comments: ${open.length}, total: ${st.comments.length}, round ${st.round}.`,
      ...open.map(c => `${c.path}:${c.startLine} (${c.id})`),
    ].join('\n'))
  }

  throw new Error('unknown tool: ' + name)
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n')
}

function handle(msg) {
  const { id, method, params } = msg
  const isNotification = id === undefined || id === null
  if (method === 'initialize') {
    const requested = params && params.protocolVersion
    const known = ['2025-06-18', '2025-03-26', '2024-11-05']
    const version = known.includes(requested) ? requested : '2025-06-18'
    return send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: version,
        capabilities: { tools: {} },
        serverInfo: { name: 'review', version: '1.1.0' },
        instructions: INSTRUCTIONS,
      },
    })
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled') return
  if (method === 'ping') return send({ jsonrpc: '2.0', id, result: {} })
  if (method === 'tools/list') return send({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
  if (method === 'tools/call') {
    try {
      const result = callTool(params && params.name, (params && params.arguments) || {})
      return send({ jsonrpc: '2.0', id, result })
    } catch (e) {
      return send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'Error: ' + (e.message || e) }], isError: true } })
    }
  }
  if (isNotification) return
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } })
}

// Exit when the MCP transport goes away, but keep serving when run by hand.
// A pipe/socket stdin means opencode owns us; a TTY or /dev/null does not.
const stdinIsPipe = (() => {
  try { const s = fs.fstatSync(0); return s.isFIFO() || s.isSocket() } catch { return false }
})()
let sawMessage = false
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  const text = line.trim()
  if (!text) return
  sawMessage = true
  let msg
  try { msg = JSON.parse(text) } catch { return }
  handle(msg)
})
rl.on('close', () => { if (sawMessage || stdinIsPipe) process.exit(0) })
process.stdin.on('error', () => { if (sawMessage || stdinIsPipe) process.exit(0) })
process.on('SIGTERM', () => process.exit(0))
process.on('SIGINT', () => process.exit(0))
