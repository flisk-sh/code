// Tool definitions and the task taint model (ADR-115, rules T1-T5).
// Pure: no IO. The gate (gate.ts) still makes the auto/card/deny call; this file
// supplies the schema list the model is sent and the taint input the gate reads.
import { CONNECTOR_TOOLS } from './connectors'
import { gate, type Decision, type ToolClass } from './gate'
import type { ToolSpec } from './provider'

export interface ToolDef extends ToolSpec { cls: ToolClass }

// Shorthand for a flat string-argument JSON schema.
const P = (...keys: string[]) => ({
  type: 'object',
  properties: Object.fromEntries(keys.map((k) => [k, { type: 'string' }])),
  required: keys,
})

// Class R is read-only (auto). Everything else is W; run_command is 'shell'.
export const TOOLS: readonly ToolDef[] = [
  {
    // Fan-out for any provider: each task gets its own context and runs at the same time as its siblings.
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
    // A dynamic workflow: plain JavaScript with agent()/parallel()/pipeline()/phase()/log(), as the
    // workflow-authoring skill describes. A person approves the script before it runs.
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

// The model is offered every tool; each W call still reaches the approval step.
export function schemasFor(tools: readonly ToolDef[] = TOOLS): ToolSpec[] {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }))
}

/** What a subagent may use: reads only, never writes, commands or another fan-out. */
export const SUBAGENT_TOOLS: readonly ToolDef[] = TOOLS.filter((t) => t.cls === 'read' && t.name !== 'subagents')

// Hard-refused at the write boundary (write_file and edit_file) in every mode: .git/** (hooks, config),
// root .github/** (CI workflows), and .claude/** and .mcp.json (agent configuration). Input is a project-relative path. Case-insensitive, like the default APFS volume.
export function isProtectedPath(rel: string): boolean {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean).map((s) => s.toLowerCase())
  return parts[0] === '.github' || parts.some((p) => p === '.git' || p === '.claude' || p === '.mcp.json')
}

// Execution-sensitive paths: protected paths plus build and dependency config. These are not refused
// outright. Nothing auto-writes them yet, and canAutoWrite refuses them. Input is a project-relative path.
const SENSITIVE_BASENAMES = new Set([
  'Makefile', 'package.json', 'package-lock.json', 'bun.lock', 'bun.lockb', 'yarn.lock',
  'pnpm-lock.yaml', '.npmrc', '.envrc', '.gitattributes',
])

export function isExecSensitive(rel: string): boolean {
  const parts = rel.replace(/\\/g, '/').split('/').filter(Boolean)
  const base = parts[parts.length - 1] ?? ''
  return isProtectedPath(rel) || SENSITIVE_BASENAMES.has(base)
}

// T1-T5: taint is task-scoped and sticky. Only a UI action clears it.
export interface TaintState { readonly tainted: boolean }
export const CLEAN: TaintState = { tainted: false }

// Results that carry no outside content. Any other tool's result taints, including unknown tools (fail closed).
const CLEAN_RESULT_TOOLS = new Set(['write_file', 'edit_file'])

export function afterResult(s: TaintState, tool: string, opts: { outsideRoot?: boolean } = {}): TaintState {
  if (s.tainted) return s
  const taints = opts.outsideRoot === true || !CLEAN_RESULT_TOOLS.has(tool)
  return taints ? { tainted: true } : s
}

// T2: only a UI action clears taint. A model-initiated clear is a no-op.
export function clearTaint(s: TaintState, by: 'ui' | 'model'): TaintState {
  return by === 'ui' ? CLEAN : s
}

// Tainted non-read calls never run automatically. Reads do not mutate, so they stay auto.
export function finalDecision(d: Decision, cls: ToolClass, s: TaintState): Decision {
  return s.tainted && cls !== 'read' && d === 'auto' ? 'card' : d
}

// Full decision for one emitted call. Unknown tool names are denied before any gate lookup.
export function decideCall(tool: string, s: TaintState, tools: readonly ToolDef[] = TOOLS): Decision {
  const def = tools.find((t) => t.name === tool)
  if (!def) return 'deny'
  return finalDecision(gate(def.cls, s.tainted), def.cls, s)
}

// T3: auto write only in Autonomous, clean taint, inside the root, not denied, not execution-sensitive.
// Not wired: Autopilot (ADR-126) is the owner's choice to run without asking, taint or not.
export function canAutoWrite(i: { autonomous: boolean; taint: TaintState; rel: string; inRoot: boolean; denied: boolean }): boolean {
  return i.autonomous && !i.taint.tainted && i.inRoot && !i.denied && !isExecSensitive(i.rel)
}
