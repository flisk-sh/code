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

// The same with typed optional arguments.
const O = (required: string[], more: Record<string, object>) => ({ ...P(...required), properties: { ...P(...required).properties, ...more } })
const N = (description: string) => ({ type: 'integer', minimum: 1, description })

// Class R is read-only (auto). Everything else is W; run_command is 'shell'.
export const TOOLS: readonly ToolDef[] = [
  {
    // The checklist the thread shows. Claude Code has its own (TodoWrite); this is the same for every other model.
    name: 'update_plan',
    cls: 'read',
    description: 'Show the person your plan. For any request that needs another tool, call this first with the short steps you will take, then again as steps start and finish, and once more before your last message so that finished steps are completed. Send the whole list each time.',
    parameters: {
      type: 'object',
      properties: {
        todos: {
          type: 'array',
          items: {
            type: 'object',
            properties: { content: { type: 'string' }, status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] } },
            required: ['content', 'status'],
          },
        },
      },
      required: ['todos'],
    },
  },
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
  { name: 'read_file', cls: 'read', description: 'Read a file under the project root. A long file comes in parts: go on from next_line.', parameters: O(['path'], { start_line: N('First line to read, from 1.'), lines: N('How many lines to read.') }) },
  { name: 'list_dir', cls: 'read', description: 'List a directory under the project root.', parameters: P('path') },
  { name: 'search', cls: 'read', description: 'Search the files of the project line by line for plain text, or for a regular expression with regex: true. Files Git ignores are left out.', parameters: O(['pattern'], { path: { type: 'string', description: 'Only this folder or file.' }, regex: { type: 'boolean', description: 'The pattern is a JavaScript regular expression.' }, ignore_case: { type: 'boolean' } }) },
  { name: 'git_read', cls: 'read', description: 'Read-only git query (status, diff, log, show).', parameters: P('args') },
  { name: 'write_file', cls: 'write', description: 'Write a whole file under the project root.', parameters: P('path', 'content') },
  { name: 'edit_file', cls: 'write', description: 'Replace text in a file under the project root.', parameters: P('path', 'old', 'new') },
  { name: 'run_command', cls: 'shell', description: 'Run an argv command in the project root. Use it for git commits too.', parameters: O(['argv'], { timeout_seconds: { ...N('How long it may run: 120 by default, at most 1800. The person sees it.'), maximum: 1800 } }) },
  { name: 'web_fetch', cls: 'write', description: 'Fetch a URL. An HTML page comes back as its readable text. A long one comes in parts: go on from next_start.', parameters: O(['url'], { start: { type: 'integer', minimum: 0, description: 'The character to start from.' }, raw: { type: 'boolean', description: 'The source of the page instead of its text.' } }) },
  ...CONNECTOR_TOOLS,
]

// The model is offered every tool; each W call still reaches the approval step.
export function schemasFor(tools: readonly ToolDef[] = TOOLS): ToolSpec[] {
  return tools.map(({ name, description, parameters }) => ({ name, description, parameters }))
}

/** What a subagent may use: reads only, never writes, commands or another fan-out. */
export const SUBAGENT_TOOLS: readonly ToolDef[] = TOOLS.filter((t) => t.cls === 'read' && t.name !== 'subagents' && t.name !== 'update_plan')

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
