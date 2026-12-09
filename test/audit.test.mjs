// Regression checks for the bugs found in the audit. Run: node test/audit.test.mjs
import { spawn, execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'

const SERVER = path.join(path.dirname(new URL(import.meta.url).pathname), '..', 'server.mjs')
const STATE = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-audit-state-'))
const PORT = 7611
const BASE = `http://127.0.0.1:${PORT}`
let failures = 0

function ok(name, cond, extra = '') {
  if (cond) console.log('  ok   ' + name)
  else { failures++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}
function sh(cwd, args) { return execFileSync('git', args, { cwd, encoding: 'utf8' }) }
function repo(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-' + name + '-'))
  sh(dir, ['init', '-q'])
  sh(dir, ['config', 'user.email', 't@t'])
  sh(dir, ['config', 'user.name', 't'])
  return dir
}
const post = (p, body, headers = {}) => fetch(BASE + p, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(body),
}).then(async r => ({ status: r.status, body: await r.json().catch(() => ({})) }))
const review = (repoPath) => fetch(BASE + '/api/review?repo=' + encodeURIComponent(repoPath)).then(r => r.json())

const child = spawn('node', [SERVER], {
  env: { ...process.env, CODE_VIEWER_PORT: String(PORT), CODE_VIEWER_STATE: STATE, CODE_VIEWER_NO_OPEN: '1' },
  stdio: 'ignore',
})
await new Promise(r => setTimeout(r, 1200))

// 1. "--- foo" / "+++ foo" inside a hunk are content, not headers
{
  const dir = repo('dashes')
  fs.writeFileSync(path.join(dir, 'f.lua'), 'one\ntwo\n-- lua comment\nthree\nfour\n')
  sh(dir, ['add', '-A']); sh(dir, ['commit', '-qm', 'init'])
  fs.writeFileSync(path.join(dir, 'f.lua'), 'one\ntwo\nthree\nfour\n')
  const d = await review(dir)
  const f = d.files[0]
  const texts = f.hunks.flatMap(h => h.lines.map(l => l.t + l.text))
  ok('removed "-- lua comment" stays in the hunk', texts.includes('--- lua comment'), JSON.stringify(texts))
  ok('path is still f.lua', f.path === 'f.lua', f.path)
  const three = f.hunks[0].lines.find(l => l.text === 'three')
  ok('old line numbers stay correct', three && three.o === 4, JSON.stringify(three))
}

// 2. a file name with a space does not keep a tab
{
  const dir = repo('spaces')
  fs.writeFileSync(path.join(dir, 'my file.txt'), 'a\n')
  sh(dir, ['add', '-A']); sh(dir, ['commit', '-qm', 'init'])
  fs.writeFileSync(path.join(dir, 'my file.txt'), 'b\n')
  const d = await review(dir)
  ok('path has no trailing tab', d.files[0].path === 'my file.txt', JSON.stringify(d.files[0].path))
}

// 3. a repository without commits shows staged files
{
  const dir = repo('unborn')
  fs.writeFileSync(path.join(dir, 'staged.txt'), 'x\n')
  fs.writeFileSync(path.join(dir, 'loose.txt'), 'y\n')
  sh(dir, ['add', 'staged.txt'])
  const d = await review(dir)
  const paths = d.files.map(f => f.path).sort()
  ok('staged file is listed', paths.includes('staged.txt'), JSON.stringify(paths))
  ok('untracked file is listed', paths.includes('loose.txt'), JSON.stringify(paths))
}

// 4. an unreadable untracked file does not break the page
{
  const dir = repo('perm')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'a\n')
  sh(dir, ['add', '-A']); sh(dir, ['commit', '-qm', 'init'])
  fs.writeFileSync(path.join(dir, 'locked.txt'), 'secret\n')
  fs.chmodSync(path.join(dir, 'locked.txt'), 0o000)
  const r = await fetch(BASE + '/api/review?repo=' + encodeURIComponent(dir))
  ok('review still answers 200', r.status === 200, String(r.status))
  fs.chmodSync(path.join(dir, 'locked.txt'), 0o644)
}

// 5. DNS rebinding and CSRF are refused
{
  const http = await import('node:http')
  const status = await new Promise(resolve => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/api/review?repo=/tmp', headers: { host: 'evil.example.com' } }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', () => resolve(0))
    req.end()
  })
  ok('foreign Host is refused', status === 403, String(status))
  const csrf = await fetch(BASE + '/api/reset', {
    method: 'POST',
    headers: { 'content-type': 'text/plain', origin: 'https://evil.example' },
    body: '{}',
  })
  ok('form-style POST is refused', csrf.status === 403, String(csrf.status))
  const badOrigin = await post('/api/reset', {}, { origin: 'https://evil.example' })
  ok('foreign Origin is refused', badOrigin.status === 403, String(badOrigin.status))
}

// 6. a stale base recovers instead of freezing the review empty
{
  const dir = repo('rewritten')
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n')
  sh(dir, ['add', '-A']); sh(dir, ['commit', '-qm', 'one'])
  await review(dir) // remembers the base
  fs.rmSync(path.join(dir, '.git'), { recursive: true, force: true })
  sh(dir, ['init', '-q']); sh(dir, ['config', 'user.email', 't@t']); sh(dir, ['config', 'user.name', 't'])
  sh(dir, ['add', '-A']); sh(dir, ['commit', '-qm', 'new history'])
  fs.writeFileSync(path.join(dir, 'a.txt'), '2\n')
  const d = await review(dir)
  ok('review survives a rewritten repository', d.files.length === 1, JSON.stringify(d.files.map(f => f.path)))
}

// 7. an agent comment on a line outside the diff is not "outdated"
{
  const dir = repo('agent')
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  sh(dir, ['add', '-A']); sh(dir, ['commit', '-qm', 'init'])
  fs.writeFileSync(path.join(dir, 'a.txt'), 'one\ntwo\nthree\nfour\n')
  const open = await post('/api/paths', { repo: dir, paths: 'a.txt' })
  ok('paths mode set', open.status === 200)
  // comment on line 1, which is outside the diff hunk for line 4
  const added = await post('/api/comment', { repo: dir, comment: { path: 'a.txt', side: 'new', startLine: 1, lineText: 'one', body: 'agent finding', author: 'agent' } })
  ok('comment created', added.status === 200)
  const d = await review(dir)
  const c = d.comments.find(x => x.body === 'agent finding')
  ok('agent comment outside the diff is not outdated', c && c.outdated === false, JSON.stringify(c && c.outdated))
}

// 8. the lock does not hand the file to two writers
{
  const dir = repo('lock')
  fs.writeFileSync(path.join(dir, 'a.txt'), '1\n')
  sh(dir, ['add', '-A']); sh(dir, ['commit', '-qm', 'init'])
  fs.writeFileSync(path.join(dir, 'a.txt'), '2\n')
  const jobs = []
  for (let i = 0; i < 30; i++) jobs.push(post('/api/comment', { repo: dir, comment: { path: 'a.txt', side: 'new', startLine: 1, body: 'p' + i } }))
  const res = await Promise.all(jobs)
  const d = await review(dir)
  const mine = d.comments.filter(c => c.body.startsWith('p'))
  ok('30 parallel comments all stored', mine.length === 30, String(mine.length))
  ok('all parallel requests answered 200', res.every(r => r.status === 200), res.map(r => r.status).join(','))
}

child.kill()
console.log(failures ? `\n${failures} failure(s)` : '\nall checks passed')
process.exit(failures ? 1 : 0)
