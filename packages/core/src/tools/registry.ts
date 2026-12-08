// Tool registry (plan section 2). Maps each executable tool name to its ToolDef class from modes.ts TOOLS and to a
// runner that parses model-supplied args and calls the existing adapter. Gating lives in executor.ts (decideCall),
// approval lives in session.ts. Tools with no runner here (git_write) are absent and refused by the executor.
import type { runCommand } from '../command'
import { CONNECTOR_TOOLS, runConnector } from '../connectors'
import type { gitRead, ReadCall } from '../git'
import { TOOLS, type ToolDef } from '../modes'
import { editFile } from './edit-file'
import { gitReadTool } from './git-read'
import { listDirTool } from './list-dir'
import { readFileTool, ToolError } from './read-file'
import { runCommandTool } from './run-command'
import { searchTool } from './search'
import { webFetchTool, type WebFetchOptions } from './web-fetch'
import { writeFile } from './write-file'

// Per-project wiring the runners need. Network and process seams are injected so tests never touch the network.
export interface ToolEnv {
  readonly root: string
  readonly dataDir: string
  readonly repo?: string
  readonly signal?: AbortSignal
  readonly webFetch?: WebFetchOptions
  readonly connectorFetch?: typeof fetch
  readonly runCommand?: typeof runCommand
  readonly gitRead?: typeof gitRead
}

export interface ToolRun {
  readonly output: string
  readonly outsideRoot?: boolean
}

export type ToolArgs = Readonly<Record<string, unknown>>
export type ToolRunner = (args: ToolArgs, env: ToolEnv, key: string) => Promise<ToolRun>

export interface RegistryEntry {
  readonly def: ToolDef
  readonly run: ToolRunner
}

// Argument helpers. A bad argument throws ToolError('invalid'); the executor turns it into a result, never a crash.
function str(a: ToolArgs, k: string, allowEmpty = false): string {
  const v = a[k]
  if (typeof v !== 'string' || (!allowEmpty && v === '')) {
    throw new ToolError('invalid', `${k} must be ${allowEmpty ? 'a string' : 'a non-empty string'}`)
  }
  return v
}

function optStr(a: ToolArgs, k: string, dflt: string): string {
  const v = a[k]
  if (v === undefined) return dflt
  if (typeof v !== 'string') throw new ToolError('invalid', `${k} must be a string`)
  return v
}

const json = (v: unknown): ToolRun => ({ output: JSON.stringify(v) })

// argv arrives as an array, a JSON string of an array, or a plain command line ("pwd", "ls -la") as some models send
// it. No shell runs a command line: each word becomes one argv entry, and anything with quoting, pipes or redirects
// is refused rather than guessed.
function parseArgv(v: unknown): string[] {
  let arr: unknown = v
  if (typeof v === 'string') {
    try {
      arr = JSON.parse(v)
    } catch {
      if (!/^[\w@%+=:,./~-]+(?:\s+[\w@%+=:,./~-]+)*$/.test(v.trim())) throw new ToolError('invalid', 'argv must be a JSON array of strings')
      arr = v.trim().split(/\s+/)
    }
  }
  if (!Array.isArray(arr) || !arr.every((x) => typeof x === 'string')) {
    throw new ToolError('invalid', 'argv must be an array of strings')
  }
  return arr as string[]
}

// git_read args: a ReadCall object, or its JSON string. The closed argv builder in git.ts validates the rest.
function parseReadCall(v: unknown): ReadCall {
  let obj: unknown = v
  if (typeof v === 'string') {
    try {
      obj = JSON.parse(v)
    } catch {
      throw new ToolError('invalid', 'args must be a JSON object')
    }
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) throw new ToolError('invalid', 'args must be an object')
  const o = obj as Record<string, unknown>
  if (typeof o.sub !== 'string') throw new ToolError('invalid', 'sub must be a string')
  for (const k of ['flags', 'revs', 'paths'] as const) {
    const list = o[k]
    if (list !== undefined && (!Array.isArray(list) || !list.every((x) => typeof x === 'string'))) {
      throw new ToolError('invalid', `${k} must be an array of strings`)
    }
  }
  return o as unknown as ReadCall
}

const RUNNERS = new Map<string, ToolRunner>([
  // Connector answers are outside content, so they taint like web_fetch.
  ...CONNECTOR_TOOLS.map((t): [string, ToolRunner] => [t.name, async (a, env) => ({ output: JSON.stringify(await runConnector(t.name, a, env.connectorFetch)), outsideRoot: true })]),
  ['read_file', async (a, env) => json(readFileTool(env.root, str(a, 'path'), { appDataDir: env.dataDir }))],
  ['list_dir', async (a, env) => json(listDirTool(env.root, optStr(a, 'path', '.'), { appDataDir: env.dataDir }))],
  ['search', async (a, env) => json(searchTool(env.root, str(a, 'pattern'), { appDataDir: env.dataDir }))],
  [
    'write_file',
    async (a, env, key) =>
      json(writeFile({ root: env.root, dataDir: env.dataDir }, { key, path: str(a, 'path'), content: str(a, 'content', true) })),
  ],
  [
    'edit_file',
    async (a, env, key) =>
      json(
        editFile(
          { root: env.root, dataDir: env.dataDir },
          { key, path: str(a, 'path'), old_string: str(a, 'old'), new_string: str(a, 'new', true) },
        ),
      ),
  ],
  [
    'run_command',
    async (a, env) =>
      json(await runCommandTool({ argv: parseArgv(a.argv) }, { root: env.root, signal: env.signal, run: env.runCommand })),
  ],
  [
    'git_read',
    async (a, env) => json(await gitReadTool(parseReadCall(a.args), { repo: env.repo ?? env.root, run: env.gitRead })),
  ],
  [
    'web_fetch',
    async (a, env) => {
      const url = str(a, 'url')
      // Web output is outside the project root, so it always taints (ADR-115 T1).
      if (!env.webFetch) return { output: JSON.stringify({ ok: false, reason: 'web_fetch is not configured' }), outsideRoot: true }
      return { output: JSON.stringify(await webFetchTool(url, env.webFetch)), outsideRoot: true }
    },
  ],
])

// Only tools that have a runner are registered. Their ToolDef (cls) comes from modes.ts TOOLS.
export const REGISTRY: ReadonlyMap<string, RegistryEntry> = new Map(
  TOOLS.filter((d) => RUNNERS.has(d.name)).map((d) => [d.name, { def: d, run: RUNNERS.get(d.name)! }] as const),
)

export function lookup(name: string): RegistryEntry | undefined {
  return REGISTRY.get(name)
}
