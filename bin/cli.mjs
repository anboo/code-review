#!/usr/bin/env node
// Installer for the code-review-page MCP server. No dependencies.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const PACKAGE_ARGS = ['-y', 'code-review-page']
const CLAUDE_ADD = 'claude mcp add review -- npx -y code-review-page'

const configDir = (home) => (home ? path.join(home, '.config') : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'))

function claudeDesktopFile(home) {
  if (process.platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json')
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(home, 'AppData', 'Roaming'), 'Claude', 'claude_desktop_config.json')
  return path.join(configDir(home), 'Claude', 'claude_desktop_config.json')
}

const std = () => ({ command: 'npx', args: [...PACKAGE_ARGS] })

// Known clients. `file` is null when the location is not guessable.
const CLIENTS = {
  opencode: {
    file: (home) => path.join(configDir(home), 'opencode', 'opencode.jsonc'),
    keys: ['mcp', 'servers', 'review'],
    value: () => ({ type: 'local', command: ['npx', ...PACKAGE_ARGS], protocol: 'legacy' }),
  },
  claude: {
    file: (home) => path.join(home, '.claude.json'),
    keys: ['mcpServers', 'review'],
    value: std,
    missingHint: CLAUDE_ADD,
  },
  'claude-desktop': {
    file: claudeDesktopFile,
    keys: ['mcpServers', 'review'],
    value: std,
  },
  cursor: {
    file: (home) => path.join(home, '.cursor', 'mcp.json'),
    keys: ['mcpServers', 'review'],
    value: std,
  },
  codex: {
    file: (home) => path.join(home, '.codex', 'config.toml'),
    toml: true,
  },
  windsurf: {
    file: (home) => path.join(home, '.codeium', 'windsurf', 'mcp_config.json'),
    keys: ['mcpServers', 'review'],
    value: std,
  },
  zed: {
    file: (home) => path.join(configDir(home), 'zed', 'settings.json'),
    keys: ['context_servers', 'review'],
    value: () => ({ command: { path: 'npx', args: [...PACKAGE_ARGS] } }),
  },
}

const TOML_SECTION = '[mcp_servers.review]\ncommand = "npx"\nargs = ["-y", "code-review-page"]\n'

const DEFAULT_SNIPPET = { mcpServers: { review: std() } }

// ---------------------------------------------------------------- args

function parseArgs(argv) {
  const opts = { cmd: 'help', clients: [], print: false, dryRun: false, home: null }
  const rest = [...argv]
  if (rest[0] && !rest[0].startsWith('-')) opts.cmd = rest.shift()

  const take = (i, flag) => {
    const v = rest[i]
    if (!v || v.startsWith('--')) throw new Error(`${flag} needs a value`)
    return v
  }

  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]
    if (a === '--client') opts.clients.push(take(++i, a))
    else if (a.startsWith('--client=')) opts.clients.push(a.slice('--client='.length))
    else if (a === '--home') opts.home = take(++i, a)
    else if (a.startsWith('--home=')) opts.home = a.slice('--home='.length)
    else if (a === '--print') opts.print = true
    else if (a === '--dry-run') opts.dryRun = true
    else if (a === '-h' || a === '--help') opts.cmd = 'help'
    else throw new Error(`unknown option: ${a}`)
  }
  return opts
}

const help = `Usage: code-review-page [install] [options]

No arguments starts the MCP server (stdio).

Commands:
  install   register the server in the MCP config of a client
  help      show this text

Options:
  --client <name>   install for this client (repeatable): ${Object.keys(CLIENTS).join(', ')}
                    default: every client whose config already exists
  --print           print snippets only, write nothing
  --dry-run         show what would be written
  --home <dir>      use this directory instead of the home directory

Then restart the client and ask your agent in chat to open the review page.`

// ---------------------------------------------------------------- fs helpers

const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)
const nested = (keys, value) => keys.reduceRight((acc, k) => ({ [k]: acc }), value)

const same = (a, b) => {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => k in b && same(a[k], b[k]))
}

function save(file, out, opts) {
  if (opts.dryRun) return console.log(`would write ${file}`)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const backup = file + '.bak'
  if (fs.existsSync(file)) fs.copyFileSync(file, backup)
  fs.writeFileSync(file, out)
  console.log(`wrote ${file}${fs.existsSync(backup) ? ` (backup ${backup})` : ''}`)
}

// ---------------------------------------------------------------- json merge

// Returns {status: 'unchanged' | 'changed', out} or {status: 'unparseable'}.
// Never guesses: anything it cannot safely merge is left alone.
function mergeJson(text, keys, value) {
  let root
  if (text === null || text.trim() === '') root = {}
  else {
    try { root = JSON.parse(text) } catch { return { status: 'unparseable' } }
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return { status: 'unparseable' }

  let cur = root
  for (const k of keys.slice(0, -1)) {
    if (cur[k] === undefined) cur[k] = {}
    else if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) return { status: 'unparseable' }
    cur = cur[k]
  }

  const last = keys[keys.length - 1]
  if (same(cur[last], value)) return { status: 'unchanged' }
  cur[last] = value
  return { status: 'changed', out: JSON.stringify(root, null, 2) + '\n' }
}

// ---------------------------------------------------------------- toml merge

function mergeToml(text) {
  if (/^\s*\[mcp_servers\.review\]\s*$/m.test(text || '')) return { status: 'unchanged' }
  const head = (text || '').replace(/\s+$/, '')
  return { status: 'changed', out: (head ? head + '\n\n' : '') + TOML_SECTION }
}

// ---------------------------------------------------------------- output

function printSnippet(name, file, keys, value) {
  console.log(`\n# ${name} -> ${file}`)
  console.log(JSON.stringify(nested(keys, value), null, 2))
}

function unparseable(name, file, keys, value) {
  console.log(`cannot parse ${file} (comments or bad JSON) - left untouched`)
  console.log(`insert manually under ${keys.slice(0, -1).join('.') || 'root'}:`)
  console.log(JSON.stringify(nested(keys, value), null, 2))
}

function unknownClient(name) {
  console.log(`no known config path for "${name}" - not guessing`)
  console.log('supported clients: ' + Object.keys(CLIENTS).join(', '))
  console.log('paste this into your MCP config:')
  console.log(JSON.stringify(DEFAULT_SNIPPET, null, 2))
}

// ---------------------------------------------------------------- install

function installJson(name, def, home, opts) {
  const file = def.file(home)
  const text = readText(file)
  const value = def.value()

  if (text === null && !opts.clients.length) return console.log(`skipped ${name}: no config at ${file}`)
  if (text === null && def.missingHint) {
    console.log(`skipped ${name}: no config at ${file}`)
    console.log(`run: ${def.missingHint}`)
    return
  }

  const r = mergeJson(text, def.keys, value)
  if (r.status === 'unchanged') return console.log(`already installed ${file}`)
  if (r.status === 'unparseable') return unparseable(name, file, def.keys, value)
  if (opts.dryRun) console.log(`would write ${file}:\n${JSON.stringify(nested(def.keys, value), null, 2)}`)
  else save(file, r.out, opts)
}

function installToml(name, def, home, opts) {
  const file = def.file(home)
  const text = readText(file)
  if (text === null && !opts.clients.length) return console.log(`skipped ${name}: no config at ${file}`)

  const r = mergeToml(text)
  if (r.status === 'unchanged') return console.log(`already installed ${file}`)
  if (opts.dryRun) console.log(`would write ${file}:\n${TOML_SECTION}`)
  else save(file, r.out, opts)
}

function install(opts) {
  const home = opts.home || os.homedir()

  if (opts.print) {
    for (const name of opts.clients.length ? opts.clients : Object.keys(CLIENTS)) {
      const def = CLIENTS[name]
      if (!def) { unknownClient(name); continue }
      const file = def.file(home)
      if (def.toml) {
        console.log(`\n# ${name} -> ${file}`)
        console.log(TOML_SECTION)
      } else {
        printSnippet(name, file, def.keys, def.value())
        if (def.missingHint) console.log(`or run: ${def.missingHint}`)
      }
    }
    return 0
  }

  for (const name of opts.clients.length ? opts.clients : Object.keys(CLIENTS)) {
    const def = CLIENTS[name]
    if (!def) { unknownClient(name); continue }
    if (def.toml) installToml(name, def, home, opts)
    else installJson(name, def, home, opts)
  }

  console.log('\nnext steps:')
  console.log('  1. restart the client so it picks up the new MCP server')
  console.log('  2. in chat, ask the agent to open the code review page')
  return 0
}

// ---------------------------------------------------------------- main

const argv = process.argv.slice(2)

if (argv.length === 0) {
  // The server starts on import, so subcommands must never reach this line.
  await import('../server.mjs')
} else {
  try {
    const opts = parseArgs(argv)
    if (opts.cmd === 'help') { console.log(help); process.exit(0) }
    if (opts.cmd === 'install') process.exit(install(opts))
    console.log(`unknown command: ${opts.cmd}\n`)
    console.log(help)
    process.exit(1)
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
}
