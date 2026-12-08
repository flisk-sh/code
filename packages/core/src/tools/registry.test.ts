import { beforeEach, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TOOLS } from '../modes'
import { CONNECTOR_TOOLS } from '../connectors'
import { REGISTRY, lookup, type ToolEnv } from './registry'
import { schemasFor } from './schema'
import { REGISTRY as CATALOG, resolve } from './catalog'
import type { FetchRequest, FetchResponse } from './web-fetch'

const REGISTERED = ['read_file', 'list_dir', 'search', 'write_file', 'edit_file', 'run_command', 'git_read', 'web_fetch', 'maps_find_place', 'maps_directions', 'maps_day_out', 'weather_find_place', 'weather_forecast']

let base: string
let root: string
let env: ToolEnv

const parse = (s: string) => JSON.parse(s) as Record<string, unknown>

// Injected seams only: no real process, git or network call.
const noNet = async (_req: FetchRequest): Promise<FetchResponse> => {
  throw new Error('network must not be used in tests')
}

function chunked(text: string): AsyncIterable<Uint8Array> {
  return (async function* () {
    yield new TextEncoder().encode(text)
  })()
}

beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), 'registry-test-')))
  root = join(base, 'proj')
  mkdirSync(root)
  writeFileSync(join(root, 'a.txt'), 'hello world\n')
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'b.ts'), 'export const x = 1\n')
  env = {
    root,
    dataDir: join(base, 'data'),
    webFetch: { fetch: noNet, resolve: async () => ['93.184.216.34'] },
    runCommand: async () => ({ code: 0, signal: null, stdout: 'ran', stderr: '', cancelled: false }),
    gitRead: async () => ({ ok: true, stdout: 'git-out', sensitive: [] }),
  }
})

describe('registry membership', () => {
  test('registers exactly the eight adapters named in the plan', () => {
    expect([...REGISTRY.keys()].sort()).toEqual([...REGISTERED].sort())
  })

  test('git_write has no runner and is not registered', () => {
    expect(lookup('git_write')).toBeUndefined()
    expect(TOOLS.some((t) => t.name === 'git_write')).toBe(true)
  })

  test('unknown names are not registered', () => {
    expect(lookup('rm_rf')).toBeUndefined()
    expect(lookup('constructor')).toBeUndefined()
  })
})

describe('ToolDef class comes from modes.ts TOOLS', () => {
  test('each entry def is the TOOLS object with the same name and class', () => {
    for (const name of REGISTERED) {
      const entry = lookup(name)!
      const fromTools = TOOLS.find((t) => t.name === name)!
      expect(entry.def).toBe(fromTools)
    }
  })

  test('read tools are class read, run_command is shell, other writes are write', () => {
    expect(lookup('read_file')!.def.cls).toBe('read')
    expect(lookup('list_dir')!.def.cls).toBe('read')
    expect(lookup('search')!.def.cls).toBe('read')
    expect(lookup('git_read')!.def.cls).toBe('read')
    expect(lookup('run_command')!.def.cls).toBe('shell')
    expect(lookup('write_file')!.def.cls).toBe('write')
    expect(lookup('edit_file')!.def.cls).toBe('write')
    expect(lookup('web_fetch')!.def.cls).toBe('write')
  })
})

describe('runners call the adapters', () => {
  test('read_file returns the file text as JSON', async () => {
    const r = parse((await lookup('read_file')!.run({ path: 'a.txt' }, env, 'k')).output)
    expect(r.ok).toBe(true)
    expect(r.text).toBe('hello world\n')
  })

  test('read_file refuses escape from the root', async () => {
    const r = parse((await lookup('read_file')!.run({ path: '../../etc/passwd' }, env, 'k')).output)
    expect(r.ok).toBe(false)
    expect(r.code).toBe('escape')
  })

  test('list_dir defaults to the root', async () => {
    const r = parse((await lookup('list_dir')!.run({}, env, 'k')).output)
    expect(r.ok).toBe(true)
    expect((r.entries as { name: string }[]).map((e) => e.name).sort()).toEqual(['a.txt', 'src'])
  })

  test('search finds a pattern', async () => {
    const r = parse((await lookup('search')!.run({ pattern: 'export' }, env, 'k')).output)
    expect(r.ok).toBe(true)
    expect((r.hits as { path: string }[]).map((h) => h.path)).toEqual(['src/b.ts'])
  })

  test('write_file writes inside the root with the journal key', async () => {
    const r = parse((await lookup('write_file')!.run({ path: 'new.txt', content: 'fresh' }, env, 'task:call1')).output)
    expect(r.ok).toBe(true)
    expect(readFileSync(join(root, 'new.txt'), 'utf8')).toBe('fresh')
  })

  test('edit_file replaces one exact match', async () => {
    const r = parse((await lookup('edit_file')!.run({ path: 'a.txt', old: 'world', new: 'there' }, env, 'task:call2')).output)
    expect(r.ok).toBe(true)
    expect(readFileSync(join(root, 'a.txt'), 'utf8')).toBe('hello there\n')
  })

  test('run_command accepts an argv array and calls the injected runner', async () => {
    const seen: string[][] = []
    const e = { ...env, runCommand: async (argv: string[]) => (seen.push(argv), { code: 0, signal: null, stdout: 'ok', stderr: '', cancelled: false }) }
    const r = parse((await lookup('run_command')!.run({ argv: ['ls', '-l'] }, e, 'k')).output)
    expect(r.ok).toBe(true)
    expect(r.stdout).toBe('ok')
    expect(seen).toEqual([['ls', '-l']])
  })

  test('run_command accepts argv as a JSON string', async () => {
    const r = parse((await lookup('run_command')!.run({ argv: '["ls"]' }, env, 'k')).output)
    expect(r.ok).toBe(true)
  })

  test('run_command accepts a plain command line, one word per argv entry', async () => {
    const seen: string[][] = []
    const e = { ...env, runCommand: async (argv: string[]) => (seen.push(argv), { code: 0, signal: null, stdout: 'ok', stderr: '', cancelled: false }) }
    expect(parse((await lookup('run_command')!.run({ argv: 'ls -la' }, e, 'k')).output).ok).toBe(true)
    expect(seen).toEqual([['ls', '-la']])
  })

  test('run_command refuses a command line with quoting, pipes or redirects', async () => {
    for (const argv of ['sh -c "id"', 'ls | cat', 'echo x > y', 'a && b']) {
      await expect(lookup('run_command')!.run({ argv }, env, 'k')).rejects.toThrow('argv must be a JSON array of strings')
    }
  })

  test('run_command refuses a shell and never calls the runner', async () => {
    let called = false
    const e = { ...env, runCommand: async () => ((called = true), { code: 0, signal: null, stdout: '', stderr: '', cancelled: false }) }
    const r = parse((await lookup('run_command')!.run({ argv: ['sh', '-c', 'id'] }, e, 'k')).output)
    expect(r.ok).toBe(false)
    expect(called).toBe(false)
  })

  test('git_read takes an object or a JSON string and uses the injected reader', async () => {
    const obj = parse((await lookup('git_read')!.run({ args: { sub: 'status' } }, env, 'k')).output)
    expect(obj.ok).toBe(true)
    expect(obj.stdout).toBe('git-out')
    const str = parse((await lookup('git_read')!.run({ args: '{"sub":"log"}' }, env, 'k')).output)
    expect(str.ok).toBe(true)
  })

  test('git_read rejects a malformed args value with a bad-argument error', async () => {
    await expect(lookup('git_read')!.run({ args: 'not json' }, env, 'k')).rejects.toThrow('args must be a JSON object')
  })

  test('web_fetch uses the injected transport and marks output outside the root', async () => {
    const e = {
      ...env,
      webFetch: {
        fetch: async (_req: FetchRequest): Promise<FetchResponse> => ({ status: 200, contentType: 'text/plain', body: chunked('page') }),
        resolve: async () => ['93.184.216.34'],
      },
    }
    const out = await lookup('web_fetch')!.run({ url: 'https://example.com/' }, e, 'k')
    expect(out.outsideRoot).toBe(true)
    expect(parse(out.output).body).toBe('page')
  })

  test('web_fetch without configuration returns a refusal that still taints', async () => {
    const out = await lookup('web_fetch')!.run({ url: 'https://example.com/' }, { ...env, webFetch: undefined }, 'k')
    expect(out.outsideRoot).toBe(true)
    expect(parse(out.output).ok).toBe(false)
  })

  test('a missing required argument throws ToolError invalid', async () => {
    await expect(lookup('read_file')!.run({}, env, 'k')).rejects.toThrow('path must be a non-empty string')
    await expect(lookup('write_file')!.run({ path: 'x', content: 3 }, env, 'k')).rejects.toThrow('content must be a string')
  })

  test('runners never return outsideRoot for local tools', async () => {
    const out = await lookup('read_file')!.run({ path: 'a.txt' }, env, 'k')
    expect(out.outsideRoot).toBeUndefined()
  })
})

const names = (s: { name: string }[]) => s.map((t) => t.name)
const W_NAMES = ['write_file', 'edit_file', 'run_command', 'git_write', 'web_fetch']
const R_NAMES = ['read_file', 'list_dir', 'search', 'git_read']

test('registry classes match ADR-103: R tools are read, the rest are write or shell', () => {
  for (const n of R_NAMES) expect(resolve(n)?.cls).toBe('read')
  for (const n of W_NAMES) expect(resolve(n)?.cls).not.toBe('read')
  expect(resolve('run_command')?.cls).toBe('shell')
  expect(CATALOG.size).toBe(16)
})

test('unknown tool names resolve to null (default-deny)', () => {
  expect(resolve('delete_everything')).toBeNull()
  expect(resolve('')).toBeNull()
  expect(resolve('__proto__')).toBeNull()
  expect(resolve('toString')).toBeNull()
})

test('the schema lists every registered tool, with only name, description and parameters', () => {
  expect(names(schemasFor())).toEqual([...CATALOG.keys()])
  for (const s of schemasFor()) expect(Object.keys(s).sort()).toEqual(['description', 'name', 'parameters'])
})

test('modes TOOLS and catalog CATALOG agree on tool names', () => {
  expect([...CATALOG.keys()]).toEqual(TOOLS.map((t) => t.name))
})

test('every modes TOOLS entry resolves in CATALOG with the same class', () => {
  for (const t of TOOLS) expect(resolve(t.name)?.cls).toBe(t.cls)
})

test('connector tools are asked about, taint, and reach only their declared hosts (ADR-133)', async () => {
  const sent: string[] = []
  const connectorFetch = (async (url: URL, init?: RequestInit) => {
    sent.push(`${url.host} ${init?.redirect} ${init?.body}`)
    return Response.json({ result: { structuredContent: { places: [{ name: 'Chez Test' }] } } })
  }) as unknown as typeof fetch
  for (const t of CONNECTOR_TOOLS) expect(resolve(t.name)?.cls).toBe('write')
  const out = await lookup('maps_find_place')!.run({ q: 'bistros in Paris' }, { root: '/', dataDir: '/', connectorFetch }, 'k')
  expect(out.outsideRoot).toBe(true)
  expect(out.output).toContain('Chez Test')
  expect(sent).toHaveLength(1)
  expect(sent[0]).toStartWith('maps.flisk.si manual ')
  expect(sent[0]).toContain('bistros in Paris')
})

test('connector arguments: an empty optional value is left out and a JSON list is read as a list', async () => {
  let asked = ''
  const connectorFetch = (async (url: URL) => {
    asked = url.search
    return Response.json({ places: [] })
  }) as unknown as typeof fetch
  await lookup('maps_day_out')!.run({ near: 'Bled', adults: '', kids: '[3,7]', want: '["animals"]' }, { root: '/', dataDir: '/', connectorFetch }, 'k')
  expect(asked).toContain('adults=2')
  expect(asked).toContain('kids=3%2C7')
  expect(asked).toContain('want=animals')
})
