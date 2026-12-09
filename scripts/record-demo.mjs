#!/usr/bin/env node
// Records docs/ into media/demo.mp4: static server + headless Chrome screencast over CDP,
// frames -> ffmpeg, optional edge-tts voiceover. System deps only: chrome, ffmpeg, edge-tts.
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import http from 'node:http'
import path from 'node:path'
import { spawn, spawnSync, execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DOCS = path.join(ROOT, 'docs')
const MEDIA = path.join(ROOT, 'media')
const TMP = '/tmp/opencode/cvrec'
const PORT = Number(process.env.PORT || 7801)
const CDP_PORT = Number(process.env.CDP_PORT || 9341)
const CHROME = process.env.CHROME || '/usr/bin/google-chrome'
const W = 1280, H = 800
const NO_AUDIO = process.argv.includes('--no-audio')

const sleep = ms => new Promise(r => setTimeout(r, ms))

// ---------------------------------------------------------------- http server
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon',
}
function startServer() {
  return new Promise(resolve => {
    const srv = http.createServer((req, res) => {
      const rel = decodeURIComponent(req.url.split('?')[0])
      const file = path.join(DOCS, rel === '/' ? 'index.html' : rel)
      if (!file.startsWith(DOCS)) return res.writeHead(403).end()
      fs.readFile(file, (err, buf) => {
        if (err) return res.writeHead(404).end('not found')
        res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream',
          'cache-control': 'no-store' })
        res.end(buf)
      })
    })
    srv.listen(PORT, '127.0.0.1', () => resolve(srv))
  })
}

// ---------------------------------------------------------------- CDP client
class CDP {
  constructor(url) { this.url = url; this.id = 0; this.pending = new Map(); this.handlers = new Map() }
  async connect() {
    this.ws = new WebSocket(this.url)
    this.ws.addEventListener('message', ev => {
      const msg = JSON.parse(typeof ev.data === 'string' ? ev.data : ev.data.toString())
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id)
        this.pending.delete(msg.id)
        msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result)
      } else if (msg.method) {
        const hs = this.handlers.get(msg.method)
        if (hs) for (const h of hs) h(msg.params)
      }
    })
    await new Promise((res, rej) => {
      this.ws.addEventListener('open', res, { once: true })
      this.ws.addEventListener('error', rej, { once: true })
    })
  }
  send(method, params = {}) {
    const id = ++this.id
    this.ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }))
  }
  on(method, fn) {
    if (!this.handlers.has(method)) this.handlers.set(method, [])
    this.handlers.get(method).push(fn)
  }
  once(method) {
    return new Promise(resolve => {
      const h = p => { this.handlers.set(method, this.handlers.get(method).filter(x => x !== h)); resolve(p) }
      this.on(method, h)
    })
  }
  close() { try { this.ws.close() } catch {} }
}

async function waitHttp(url, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try { const r = await fetch(url); if (r.ok) return await r.json() } catch {}
    await sleep(100)
  }
  throw new Error(`timeout waiting for ${url}`)
}

// ---------------------------------------------------------------- page helpers
const inPage = () => `(() => {
  const $ = s => document.querySelector(s);
  const cur = document.createElement('div');
  cur.id = '__cur';
  cur.style.cssText = 'position:fixed;left:-100px;top:-100px;width:13px;height:13px;border-radius:50%;' +
    'background:#fff;box-shadow:0 0 0 1.5px rgba(0,0,0,.7),0 2px 5px rgba(0,0,0,.4);' +
    'pointer-events:none;z-index:2147483646;transform:translate(-50%,-50%);opacity:0;' +
    'transition:opacity .25s ease;will-change:left,top;contain:layout style';
  document.documentElement.appendChild(cur);

  const st = { x: innerWidth / 2, y: innerHeight / 2, raf: 0 };
  const ease = t => t < .5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
  const anim = (ms, step) => new Promise(res => {
    if (st.raf) cancelAnimationFrame(st.raf);
    const t0 = performance.now();
    const tick = now => {
      const p = ms <= 0 ? 1 : Math.min(1, (now - t0) / ms);
      step(ease(p));
      if (p < 1) st.raf = requestAnimationFrame(tick); else { st.raf = 0; res(); }
    };
    st.raf = requestAnimationFrame(tick);
  });

  window.__demo = {
    move(x, y, ms) {
      const sx = st.x, sy = st.y;
      cur.style.opacity = '1';
      return anim(ms, e => {
        st.x = sx + (x - sx) * e; st.y = sy + (y - sy) * e;
        cur.style.left = st.x + 'px'; cur.style.top = st.y + 'px';
      });
    },
    ripple(x, y) {
      const r = document.createElement('div');
      r.style.cssText = 'position:fixed;left:' + x + 'px;top:' + y + 'px;width:10px;height:10px;' +
        'margin:-5px 0 0 -5px;border-radius:50%;border:2px solid #4493f8;pointer-events:none;' +
        'z-index:2147483645;opacity:.9;transform:scale(1);transition:transform .45s ease-out,opacity .45s ease-out';
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = 'scale(3.4)'; r.style.opacity = '0' });
      setTimeout(() => r.remove(), 520);
    },
    scrollTo(y, ms) {
      const max = document.documentElement.scrollHeight - innerHeight;
      const target = Math.max(0, Math.min(max, y));
      const start = window.scrollY;
      return anim(ms, e => window.scrollTo(0, start + (target - start) * e));
    },
    mark(txt) {
      document.querySelectorAll('.thread[data-demo]').forEach(t => t.removeAttribute('data-demo'));
      const t = [...document.querySelectorAll('.thread')].find(t => t.textContent.includes(txt));
      if (t) t.setAttribute('data-demo', '1');
      return !!t;
    },
    rect(sel) {
      const el = $(sel);
      if (!el) return null;
      const b = el.getBoundingClientRect();
      return { x: b.left + b.width / 2, y: b.top + b.height / 2, top: b.top, bottom: b.bottom,
        w: b.width, docTop: b.top + window.scrollY };
    },
    textLen(sel) { const el = $(sel); return el ? el.value.length : -1 },
  };
  return true;
})()`

async function record() {
  await fsp.rm(TMP, { recursive: true, force: true })
  await fsp.mkdir(path.join(TMP, 'frames'), { recursive: true })
  await fsp.rm(`${TMP}-chrome`, { recursive: true, force: true })
  await fsp.mkdir(MEDIA, { recursive: true })

  const server = await startServer()
  const chrome = spawn(CHROME, [
    '--headless=new', '--hide-scrollbars', '--force-device-scale-factor=1',
    '--window-size=' + W + ',' + H, '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + TMP + '-chrome', '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding', '--force-color-profile=srgb',
    '--font-render-hinting=none', 'about:blank',
  ], { stdio: ['ignore', 'ignore', 'pipe'] })
  chrome.stderr.on('data', () => {})

  let cdp
  const frames = []
  let lastFrameAt = Date.now()
  try {
    const ver = await waitHttp(`http://127.0.0.1:${CDP_PORT}/json/version`)
    const target = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/new?about:blank`, { method: 'PUT' })).json()
    cdp = new CDP(target.webSocketDebuggerUrl)
    await cdp.connect()

    await cdp.send('Page.enable')
    await cdp.send('Runtime.enable')
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: W, height: H, deviceScaleFactor: 1, mobile: false, screenWidth: W, screenHeight: H,
    })
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] })

    // any confirm() from the page: accept, we script the happy path
    cdp.on('Page.javascriptDialogOpening', () => cdp.send('Page.handleJavaScriptDialog', { accept: true }))

    const loaded = cdp.once('Page.loadEventFired')
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/?theme=dark` })
    await loaded
    await cdp.send('Runtime.evaluate', { expression: 'document.fonts.ready.then(() => 1)', awaitPromise: true })
    await sleep(700)
    await cdp.send('Runtime.evaluate', { expression: inPage(), returnByValue: true })
    await sleep(300)

    const evalp = async expr => {
      const r = await cdp.send('Runtime.evaluate', {
        expression: expr, awaitPromise: true, returnByValue: true,
      })
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || 'page error')
      return r.result.value
    }
    // run fn in the page with JSON-serializable args
    const js = (fn, ...args) => `(${fn.toString()})(${args.map(a => JSON.stringify(a)).join(',')})`
    const rect = sel => evalp(`__demo.rect(${JSON.stringify(sel)})`)
    const center = async sel => {
      const r = await rect(sel)
      if (!r) throw new Error('missing ' + sel)
      if (r.top < 8 || r.bottom > H - 8) throw new Error('offscreen ' + sel + ' top=' + Math.round(r.top))
      return r
    }
    const moveTo = async (x, y, ms) => {
      await evalp(js((x, y, ms) => __demo.move(x, y, ms), x, y, ms))
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
    }
    const clickAt = async (x, y) => {
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none', buttons: 0 })
      await sleep(90)
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 })
      await evalp(js((x, y) => __demo.ripple(x, y), x, y))
      await sleep(80)
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 })
    }
    const click = async (sel, approach = 350) => {
      const r = await center(sel)
      await moveTo(r.x, r.y, approach)
      await sleep(140)
      await clickAt(r.x, r.y)
      await sleep(120)
    }
    const scrollToSel = async (sel, ms, offset = 80) => {
      const r = await evalp(js((s, off) => {
        const el = document.querySelector(s)
        if (!el) return null
        return el.getBoundingClientRect().top + window.scrollY - off
      }, sel, offset))
      if (r == null) throw new Error('missing ' + sel)
      await evalp(js((y, ms) => __demo.scrollTo(y, ms), r, ms))
    }
    const scrollToY = async (y, ms) => evalp(js((y, ms) => __demo.scrollTo(y, ms), y, ms))
    const type = async (text, base = 46) => {
      for (const ch of text) {
        await cdp.send('Input.insertText', { text: ch })
        await sleep(base + Math.random() * 34 + (/[.,?]/.test(ch) ? 110 : 0))
      }
    }

    // ------------------------------------------------------------ screencast
    cdp.on('Page.screencastFrame', p => {
      const i = frames.length
      lastFrameAt = Date.now()
      frames.push({ file: `f${String(i).padStart(6, '0')}.jpg`, ts: p.metadata.timestamp })
      fsp.writeFile(path.join(TMP, 'frames', `f${String(i).padStart(6, '0')}.jpg`), Buffer.from(p.data, 'base64')).catch(() => {})
      cdp.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => {})
    })
    await cdp.send('Page.startScreencast', {
      format: 'jpeg', quality: 80, maxWidth: W, maxHeight: H, everyNthFrame: 1,
    })
    console.log('[rec] screencast started')
    const t0 = Date.now()
    const mark = (name) => console.log(`[rec] ${((Date.now() - t0) / 1000).toFixed(1)}s ${name}`)

    // ------------------------------------------------------------ timeline
    mark('hold')
    await sleep(900)

    mark('scroll diff')
    await scrollToY(430, 2200)
    await sleep(500)

    mark('pick line')
    const LINE = '.ln .num[data-path="src/api/pagination.ts"][data-side="new"][data-line="7"]'
    await scrollToSel('.file-head[data-path="src/api/pagination.ts"]', 700, 0)
    await evalp('__demo.scrollTo(window.scrollY - 40, 500)')
    await sleep(300)
    await click(LINE, 620)
    await sleep(700)

    mark('type comment')
    const TA = '.form textarea'
    await click(TA, 420)
    await sleep(450)
    await type('clamp() hides a bad client value. Should a non-numeric limit be a 400?', 44)

    mark('save')
    await sleep(350)
    await click('.form [data-act="save-form"]', 420)
    await sleep(1500)

    mark('top')
    await scrollToY(0, 1100)
    await sleep(400)

    mark('viewed README')
    await click('.file-head[data-path="README.md"] [data-act="viewed"]', 620)
    await sleep(1100)

    mark('hide viewed')
    await click('#hideViewed', 480)
    await sleep(1200)

    mark('light theme')
    await click('#themeBtn', 480)
    await sleep(1500)

    mark('end of diff')
    await scrollToY(1e6, 2400)
    await sleep(600)

    mark('hover thread')
    await evalp("__demo.mark('clamp() hides a bad client value')")
    const th = await center('.thread[data-demo="1"]')
    await moveTo(th.x, th.y - 6, 700)
    await sleep(900)

    mark('resolve')
    await click('.thread[data-demo="1"] [data-act="toggle-resolve"]', 380)
    await sleep(1600)

    mark('show resolved')
    await scrollToY(0, 1300)
    await sleep(400)
    await click('#resolvedBtn', 520)
    await sleep(500)

    mark('back to resolved thread')
    await evalp("__demo.mark('clamp() hides a bad client value')")
    await scrollToSel('.thread[data-demo="1"]', 1500, 200)
    await sleep(300)
    const th2 = await center('.thread[data-demo="1"]')
    await moveTo(th2.x, th2.y - 10, 500)
    await sleep(1000)

    mark('send review')
    await scrollToY(0, 1500)
    await sleep(500)
    await click('#submitBtn', 600)
    await sleep(1300)
    mark('final hold')
    await sleep(2000)

    console.log(`[rec] frames: ${frames.length}`)
    await cdp.send('Page.stopScreencast')
    cdp.close()
  } finally {
    server.close()
    chrome.kill('SIGKILL')
    await sleep(300)
  }
  return { frames, endAt: Date.now(), lastFrameAt }
}

// ---------------------------------------------------------------- video
function buildSilent(frames, tail) {
  const seq = path.join(TMP, 'seq')
  fs.rmSync(seq, { recursive: true, force: true })
  fs.mkdirSync(seq, { recursive: true })
  // each captured frame holds until the next one; resample that to a flat 30 fps
  // sequence so ffmpeg's concat rounding cannot drift the audio sync
  const starts = []
  let t = 0
  for (let i = 0; i < frames.length; i++) {
    starts.push(t)
    t += i < frames.length - 1 ? Math.max(0.001, frames[i + 1].ts - frames[i].ts) : tail
  }
  const total = t
  const n = Math.max(30, Math.round(total * 30))
  let si = 0
  for (let k = 0; k < n; k++) {
    while (si < frames.length - 1 && starts[si + 1] <= k / 30) si++
    fs.symlinkSync(path.join(TMP, 'frames', frames[si].file),
      path.join(seq, String(k).padStart(6, '0') + '.jpg'))
  }
  console.log(`[vid] ${frames.length} frames captured, ${n} frames @30fps, ${total.toFixed(2)}s`)
  const out = path.join(TMP, 'silent.mp4')
  execFileSync('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error',
    '-framerate', '30', '-i', path.join(seq, '%06d.jpg'),
    '-vf', 'scale=out_range=tv,format=yuv420p', '-color_range', 'tv',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-g', '60',
    '-movflags', '+faststart', out,
  ], { stdio: 'inherit' })
  return { out, total }
}

// ---------------------------------------------------------------- voiceover
const VOICE = [
  { at: 0.8, text: 'Your agent opens a review page. Here is the diff.' },
  { at: 4.4, text: 'Click any line, type a comment, and save it. It goes straight back to the agent.' },
  { at: 15.2, text: 'Mark files as viewed to hide them, and switch to the light theme.' },
  { at: 25.6, text: 'Resolved threads stay out of the way until you ask to see them.' },
  { at: 35.4, text: 'Then send the review. The agent picks up your comments and fixes the code.' },
]

function findEdgeTts() {
  const cands = [process.env.EDGE_TTS, '/tmp/opencode/venv-tts/bin/edge-tts',
    path.join(ROOT, 'node_modules/.bin/edge-tts')].filter(Boolean)
  for (const c of cands) if (fs.existsSync(c)) return c
  const w = spawnSync('sh', ['-c', 'command -v edge-tts'], { encoding: 'utf8' })
  if (w.status === 0 && w.stdout.trim()) return w.stdout.trim()
  return null
}

function probeDuration(file) {
  const out = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file], { encoding: 'utf8' })
  return Number(out.trim())
}

async function voiceover(total) {
  const tts = findEdgeTts()
  if (!tts) { console.log('[audio] edge-tts not found, skipping voiceover'); return null }
  const dir = path.join(TMP, 'vo')
  await fsp.mkdir(dir, { recursive: true })
  const clips = []
  let cursor = 0
  for (let i = 0; i < VOICE.length; i++) {
    const file = path.join(dir, `v${i}.mp3`)
    let ok = false, err = ''
    for (let attempt = 0; attempt < 3 && !ok; attempt++) {
      // edge-tts drops the websocket now and then; a short pause and one retry fixes it
      const r = spawnSync(tts, ['--voice', 'en-US-AndrewNeural', '--text', VOICE[i].text,
        '--write-media', file], { encoding: 'utf8', timeout: 90000 })
      ok = r.status === 0 && fs.existsSync(file) && fs.statSync(file).size > 2000
      err = (r.stderr || '') + (r.error?.message || '')
      if (!ok) await sleep(2000)
    }
    if (!ok) { console.log('[audio] edge-tts failed: ' + err.slice(-300)); return null }
    const dur = probeDuration(file)
    const at = Math.max(VOICE[i].at, cursor + 0.35)
    if (at + dur > total - 0.3) console.log('[audio] warning: clip ' + i + ' runs past the video')
    clips.push({ file, at, dur })
    cursor = at + dur
    console.log(`[audio] clip ${i} at ${at.toFixed(1)}s, ${dur.toFixed(2)}s`)
  }
  const inputs = clips.flatMap(c => ['-i', c.file])
  const filter = clips.map((c, i) => `[${i}:a]adelay=${Math.round(c.at * 1000)}:all=1[a${i}]`).join(';') +
    ';' + clips.map((_, i) => `[a${i}]`).join('') + `amix=inputs=${clips.length}:normalize=0,alimiter=limit=0.9[aout]`
  const out = path.join(TMP, 'voice.m4a')
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...inputs,
    '-filter_complex', filter, '-map', '[aout]', '-c:a', 'aac', '-b:a', '128k', '-ar', '48000', '-ac', '2', out], { stdio: 'inherit' })
  return out
}

function burnSubtitles(silent, total) {
  const out = path.join(MEDIA, 'demo.mp4')
  const esc = s => s.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'").replace(/,/g, '\\,')
  const draw = VOICE.map((v, i) => {
    const end = i < VOICE.length - 1 ? VOICE[i + 1].at : total
    return `drawtext=text='${esc(v.text)}':fontcolor=white:fontsize=22:x=(w-text_w)/2:y=h-70:` +
      `box=1:boxcolor=black@0.62:boxborderw=12:enable='between(t,${v.at},${end})'`
  }).join(',')
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', silent,
    '-vf', draw, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', out], { stdio: 'inherit' })
  return out
}

function mux(silent, audio) {
  const out = path.join(MEDIA, 'demo.mp4')
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', silent, '-i', audio,
    '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy', '-c:a', 'aac', '-b:a', '128k',
    '-movflags', '+faststart', path.join(TMP, 'voiced.mp4')], { stdio: 'inherit' })
  fs.copyFileSync(path.join(TMP, 'voiced.mp4'), out)
  return out
}

function poster(frames, total, at = 12) {
  const first = frames[0].ts
  const mid = frames.reduce((a, b) => Math.abs(b.ts - first - at) < Math.abs(a.ts - first - at) ? b : a)
  const out = path.join(MEDIA, 'poster.png')
  execFileSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error',
    '-i', path.join(TMP, 'frames', mid.file), '-frames:v', '1', out], { stdio: 'inherit' })
  return out
}

// ---------------------------------------------------------------- main
const { frames, endAt, lastFrameAt } = await record()
if (frames.length < 30) throw new Error('too few frames: ' + frames.length)
const { out: silent, total } = buildSilent(frames, Math.max(1.2, (endAt - lastFrameAt) / 1000))
console.log('[vid] silent built', silent)
let final = silent
if (!NO_AUDIO) {
  const audio = await voiceover(total)
  final = audio ? mux(silent, audio) : burnSubtitles(silent, total)
}
const p = poster(frames, total, 14.2)
console.log('[vid] poster', p)
const info = execFileSync('ffprobe', ['-v', 'error', '-show_entries',
  'format=duration,size:stream=codec_name,width,height,r_frame_rate', '-of', 'default=nw=1', final], { encoding: 'utf8' })
console.log(info)
console.log('[done]', final)
