#!/usr/bin/env node
// Builds the static GitHub Pages demo: docs/index.html = ui.html + baked payload + in-memory API.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = path.join(ROOT, 'docs')
const payload = fs.readFileSync(path.join(ROOT, 'demo', 'payload.json'), 'utf8')
let html = fs.readFileSync(path.join(ROOT, 'ui.html'), 'utf8')

// the page is served from a project subpath on GitHub Pages
html = html.replaceAll('"/vendor/', '"./vendor/')

const stub = `
<script>
window.CODE_VIEWER_REPO = ${JSON.stringify('/home/you/project')};
window.CODE_VIEWER_DEMO = true;
const P = ${payload};
window.CODE_VIEWER_API = async (path, body) => {
  if (path.startsWith('/api/review')) return P;
  const action = path.slice(5);
  if (action === 'comment') {
    P.comments.push({ ...body.comment, id: 'c' + Math.random().toString(36).slice(2, 9), status: 'open', round: P.round, author: 'user', outdated: false });
    return { ok: true };
  }
  if (action === 'comment/update') {
    const c = P.comments.find(x => x.id === body.id);
    if (c) { if (typeof body.body === 'string') c.body = body.body; if (body.status) c.status = body.status; }
    return { ok: true };
  }
  if (action === 'comment/delete') { P.comments = P.comments.filter(x => x.id !== body.id); return { ok: true }; }
  if (action === 'viewed') { if (body.viewed) P.viewed[body.path] = body.hash; else delete P.viewed[body.path]; return { ok: true }; }
  if (action === 'submit') { P.round += 1; return { ok: true, round: P.round }; }
  if (action === 'reset') { P.comments = []; P.viewed = {}; P.round = 1; return { ok: true }; }
  return { ok: true };
};
</script>`

html = html.replace('<script src="./vendor/highlight.min.js"></script>', '<script src="./vendor/highlight.min.js"></script>' + stub)

fs.mkdirSync(DOCS, { recursive: true })
fs.cpSync(path.join(ROOT, 'vendor'), path.join(DOCS, 'vendor'), { recursive: true })
fs.writeFileSync(path.join(DOCS, 'index.html'), html)
fs.writeFileSync(path.join(DOCS, '.nojekyll'), '')
console.log('docs/index.html written,', (html.length / 1024).toFixed(0) + ' KB')
