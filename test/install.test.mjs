// Checks for the installer: node test/install.test.mjs
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), '..')
const CLI = path.join(ROOT, 'bin', 'cli.mjs')
let failures = 0

function ok(name, cond, extra = '') {
  if (cond) console.log('  ok   ' + name)
  else { failures++; console.log('  FAIL ' + name + (extra ? ' :: ' + extra : '')) }
}

const homeDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'cv-install-'))
const run = (home, args) =>
  execFileSync('node', [CLI, 'install', ...args, '--home', home], { encoding: 'utf8', env: { ...process.env, XDG_CONFIG_HOME: '' } })
const read = (file) => fs.readFileSync(file, 'utf8')
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
const filesUnder = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath ?? e.path, e.name))

const opencodeFile = (home) => path.join(home, '.config', 'opencode', 'opencode.jsonc')

// 1. merges into an existing opencode.jsonc without losing anything
{
  const home = homeDir()
  const file = opencodeFile(home)
  const original = JSON.stringify({ $schema: 'https://opencode.ai/config.json', theme: 'dark', mcp: { servers: { other: { type: 'remote', url: 'http://x' } } } }, null, 2) + '\n'
  write(file, original)
  const out = run(home, ['--client', 'opencode'])
  const obj = JSON.parse(read(file))

  ok('opencode: writes review server', obj.mcp.servers.review?.command?.join(' ') === 'npx -y code-review-page', read(file))
  ok('opencode: keeps existing keys', obj.theme === 'dark' && obj.$schema === 'https://opencode.ai/config.json')
  ok('opencode: keeps other servers', obj.mcp.servers.other?.url === 'http://x')
  ok('opencode: legacy protocol', obj.mcp.servers.review?.type === 'local' && obj.mcp.servers.review?.protocol === 'legacy')
  ok('opencode: backup created', fs.existsSync(file + '.bak') && read(file + '.bak') === original)
  ok('opencode: reports write', /wrote /.test(out), out)

  const before = read(file)
  const again = run(home, ['--client', 'opencode'])
  ok('opencode: second run is idempotent', read(file) === before, read(file))
  ok('opencode: second run says already', /already installed/.test(again), again)
}

// 2. codex appends the TOML section exactly once, files without trailing newline included
{
  const home = homeDir()
  const file = path.join(home, '.codex', 'config.toml')
  write(file, 'model = "gpt-5"')
  run(home, ['--client', 'codex'])
  const first = read(file)
  const again = run(home, ['--client', 'codex'])
  const count = first.match(/\[mcp_servers\.review\]/g)?.length ?? 0

  ok('codex: section appended once', count === 1, first)
  ok('codex: keeps existing config', first.includes('model = "gpt-5"'))
  ok('codex: second run is idempotent', read(file) === first && /already installed/.test(again), again)
  ok('codex: no trailing garbage', first.trimEnd().endsWith('args = ["-y", "code-review-page"]'), first)
}

// 3. --print writes nothing
{
  const home = homeDir()
  write(opencodeFile(home), '{"mcp":{"servers":{}}}\n')
  const out = run(home, ['--client', 'opencode', '--print'])
  const after = read(opencodeFile(home))
  const extra = filesUnder(home).filter((f) => !f.endsWith('opencode.jsonc'))

  ok('print: does not modify file', after === '{"mcp":{"servers":{}}}\n', after)
  ok('print: creates no files', extra.length === 0, extra.join(', '))
  ok('print: prints a snippet', /review/.test(out) && /"command"/.test(out), out)
}

// 4. broken JSONC is not overwritten
{
  const home = homeDir()
  const file = opencodeFile(home)
  const broken = '{\n  // my comment\n  "theme": "dark"\n}\n'
  write(file, broken)
  const out = run(home, ['--client', 'opencode'])

  ok('broken jsonc: file untouched', read(file) === broken, read(file))
  ok('broken jsonc: no backup written', !fs.existsSync(file + '.bak'))
  ok('broken jsonc: prints snippet', /insert manually/.test(out) && /"review"/.test(out), out)
}

// 5. without --client only existing configs are touched, the rest is skipped
{
  const home = homeDir()
  const file = cursorPath(home)
  write(file, '{}\n')
  const out = run(home, [])

  ok('implicit: installs into existing cursor config', !!JSON.parse(read(file)).mcpServers?.review)
  ok('implicit: skips missing opencode config', !fs.existsSync(opencodeFile(home)))
  ok('implicit: reports skipped client', /skipped opencode/.test(out), out)
}

// 6. claude without ~/.claude.json prints the CLI command instead of creating the file
{
  const home = homeDir()
  const out = run(home, ['--client', 'claude'])

  ok('claude: no file created', !fs.existsSync(path.join(home, '.claude.json')))
  ok('claude: prints add command', out.includes('claude mcp add review -- npx -y code-review-page'), out)
}

// 7. unknown client does not guess a path
{
  const home = homeDir()
  const out = run(home, ['--client', 'kimi'])
  ok('kimi: no files created', filesUnder(home).length === 0)
  ok('kimi: lists supported clients', /supported clients:.*opencode/.test(out) && /mcpServers/.test(out), out)
}

// 8. dry-run reports the write but leaves the disk alone
{
  const home = homeDir()
  const file = opencodeFile(home)
  write(file, '{}\n')
  const out = run(home, ['--client', 'opencode', '--dry-run'])
  ok('dry-run: file untouched', read(file) === '{}\n')
  ok('dry-run: says would write', /would write /.test(out), out)
}

function cursorPath(home) { return path.join(home, '.cursor', 'mcp.json') }

console.log(failures ? `\n${failures} FAIL` : '\nall ok')
process.exit(failures ? 1 : 0)
