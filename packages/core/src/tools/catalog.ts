// Tool registry (ADR-103, ADR-104). Name -> entry with its class (R or W).
// Pure: no IO. Unknown names resolve to null, so the caller denies them (default-deny).
import { CONNECTOR_TOOLS } from '../connectors'
import type { ToolClass } from '../gate'
import type { ToolSpec } from '../provider'

export interface ToolEntry extends ToolSpec { cls: ToolClass }

// Flat string-argument JSON schema, one string property per key.
const P = (...keys: string[]) => ({
  type: 'object',
  properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
  required: keys,
})

// Class 'read' is R: never mutates files, network or child processes.
// Everything else is W; run_command is 'shell' and is carded or denied like W.
const ENTRIES: readonly ToolEntry[] = [
  {
    name: 'subagents',
    cls: 'read',
    description: 'Run several independent agents at once. Each task gets its own context and read-only tools (files, git, maps, weather); answers come back together. Use for parallel research or when one answer needs several independent looks.',
    parameters: {
      type: 'object',
      properties: {
        tasks: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              prompt: { type: 'string', description: 'What this one agent should find out or do.' },
              label: { type: 'string', description: 'A few words for the transcript.' },
            },
            required: ['prompt'],
          },
        },
      },
      required: ['tasks'],
    },
  },
  {
    name: 'workflow',
    cls: 'write',
    description: 'Run a JavaScript workflow script that fans out read-only agents with agent(prompt, {label}), parallel([thunks]), pipeline(items, ...stages), phase(title) and log(msg). The script is plain JavaScript (no import/export); it runs at most 100 agents, 5 at a time, for 10 minutes. Use for plans too big for one tool call, or when the order of work matters.',
    parameters: P('script'),
  },
  { name: 'read_file', cls: 'read', description: 'Read a file under the project root.', parameters: P('path') },
  { name: 'list_dir', cls: 'read', description: 'List a directory under the project root.', parameters: P('path') },
  { name: 'search', cls: 'read', description: 'Search project files for a text pattern.', parameters: P('pattern') },
  { name: 'git_read', cls: 'read', description: 'Read-only git query (status, diff, log, show).', parameters: P('args') },
  { name: 'write_file', cls: 'write', description: 'Write a whole file under the project root.', parameters: P('path', 'content') },
  { name: 'edit_file', cls: 'write', description: 'Replace text in a file under the project root.', parameters: P('path', 'old', 'new') },
  { name: 'run_command', cls: 'shell', description: 'Run an argv command in the project root.', parameters: P('argv') },
  { name: 'git_write', cls: 'write', description: 'Git write (commit, branch, checkout).', parameters: P('args') },
  { name: 'web_fetch', cls: 'write', description: 'Fetch a URL.', parameters: P('url') },
  ...CONNECTOR_TOOLS,
]

export const REGISTRY: ReadonlyMap<string, ToolEntry> = new Map(ENTRIES.map((e) => [e.name, e]))

// Default-deny: an unknown tool name has no entry, so it resolves to null.
export function resolve(name: string, registry: ReadonlyMap<string, ToolEntry> = REGISTRY): ToolEntry | null {
  return registry.get(name) ?? null
}
