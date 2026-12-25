// A skill the person names by typing /name (ADR-129): from the project's .claude/skills, then their own ~/.claude/skills,
// else from flisk-sh/flisk-skills at one pinned commit. Only the SKILL.md text: its frontmatter (allowed tools, hooks) is
// dropped. Built-in skills are not files on disk.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
// @ts-ignore plain JavaScript from the connectors repo
import { readCappedText } from '../../packages/core/src/connectors/http.js'

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/
// /name standing as its own word, so a path such as /tmp/x is never one.
const NAMED = /(?<=^|\s)\/([a-z0-9][a-z0-9_-]{0,63})(?=$|\s|[,.;:!?)](?:\s|$))/g
const MAX_BYTES = 100_000
// Claude Code built-ins that repeat or time a task; Flisk Code's equivalent is Scheduled.
const SCHEDULED_BUILTINS = new Set(['loop', 'schedule'])
const MAX_SKILLS = 8
// Commands of this app and of Claude Code that are no skill: where each control is here. A skill of the same name wins.
export const APP_COMMANDS: Record<string, string> = {
  model: 'pick the model under the message box, or send /model alone', mode: 'the mode control under the message box sets it', effort: 'the model picker sets the effort',
  plan: 'there is no plan mode; ask for a plan in words', clear: 'start a new task', new: 'start a new task', resume: 'pick the task in the sidebar',
  compact: 'there is no compacting; fork the task or start a new one', fork: 'use Fork on a message', rename: 'rename the task in the sidebar', stop: 'press Stop',
  help: 'type / to see commands and skills', usage: 'see Usage', cost: 'see Usage', config: 'open Settings', settings: 'open Settings', login: 'add the key in Settings', permissions: 'the mode control and the approval cards decide',
}
// All skill text of one message together, in characters.
const MAX_TOTAL = 180_000
// Quoted or pasted output is not the person naming a skill. First fence to last: output may hold fences of its own.
const INLINE_CODE = /`[^`\n]*`/g
const withoutCode = (message: string): string => {
  const first = message.indexOf('```')
  const last = message.lastIndexOf('```')
  const text = first < 0 ? message : `${message.slice(0, first)} ${last >= first + 3 ? message.slice(last + 3) : ''}`
  return text.replace(INLINE_CODE, ' ')
}

export interface Skills {
  names: string[]
  prompt: string
  outside: boolean
  /** The folders of the local skills whose text is here: their references and scripts are readable (ADR-140). */
  folders: string[]
}

const REPO = 'flisk-sh/flisk-skills'
// Moving the pin is a code change, so new remote text is seen by a person before the app offers it.
// v+workflow-authoring, loop, simplify, code-review, debugging, tdd, commit (flisk-skills PR #69): every install can load them from here.
const COMMIT = 'e734439258ac06a23a5318ffe1df7386eab1dfb8'
export const REMOTE_SOURCE = `${REPO}@${COMMIT.slice(0, 7)}`
const RAW = `https://raw.githubusercontent.com/${REPO}/${COMMIT}`
const REMOTE_MAX_BYTES = 20_000
const LISTED = /^- \[([a-z0-9][a-z0-9-]{0,63})\]\(\S+\): (.+)$/gm
const RETRY_MS = 60_000
// Loadable by name (the dynamic-workflow mode needs it, ADR-138) but never listed or suggested to the person.
export const HIDDEN_REMOTE = new Set(['workflow-authoring'])

const remote = new Map<string, { description: string; body: string }>()
let loading: Promise<void> | null = null
let failedAt = 0

const strip = (text: string) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
const named = (message: string) => new Set([...withoutCode(message).matchAll(NAMED)].map((hit) => hit[1]!))
/** One folder, or the folders to search in order (the project's first, then the person's own). */
export type SkillDirs = string | readonly string[]
const dirList = (dirs: SkillDirs): readonly string[] => (typeof dirs === 'string' ? [dirs] : dirs)
const isLocal = (dirs: SkillDirs, name: string) => dirList(dirs).some((dir) => existsSync(join(dir, name, 'SKILL.md')))
/** True when the message names a skill that is not on disk here, so the remote ones are needed. */
export const wantsRemote = (message: string, dirs: SkillDirs) => [...named(message)].some((name) => !isLocal(dirs, name))
/** A transcript row saying a remote skill was loaded: that task holds outside content from then on. */
export const fromRemote = (m: { role: string; content: string }) => m.role === 'tool' && m.content.startsWith('Skill ') && m.content.includes(` from ${REPO}@`)

// Reads the index and every skill once; a pinned commit never changes. Offline leaves only the person's own.
export async function loadRemote(send: typeof fetch = fetch): Promise<{ name: string; description: string }[]> {
  const get = async (path: string): Promise<string> => {
    const res = await send(`${RAW}/${path}`, { redirect: 'error', signal: AbortSignal.timeout(5_000) })
    const text = res.ok ? await readCappedText(res, REMOTE_MAX_BYTES) : null
    if (text === null) throw new Error('remote skill not read')
    return text
  }
  if (!remote.size && Date.now() - failedAt > RETRY_MS) {
    loading ??= (async () => {
      const listed = [...(await get('llms.txt')).matchAll(LISTED)].slice(0, 100)
      await Promise.all(listed.map(async ([, name, description]) => {
        const body = await get(`skills/${name}/SKILL.md`).catch(() => null)
        if (body !== null) remote.set(name!, { description: description!.slice(0, 160), body: strip(body) })
      }))
    })().catch(() => {}).finally(() => { loading = null; if (!remote.size) failedAt = Date.now() })
  }
  await loading
  return [...remote].map(([name, s]) => ({ name, description: s.description })).sort((a, b) => a.name.localeCompare(b.name))
}

/** The text of a skill's file. A repository can ship SKILL.md as a link to any file: only a link to another SKILL.md is followed. */
function readSkill(file: string): string {
  if (basename(realpathSync(file)) !== 'SKILL.md') throw new Error('SKILL.md is a link to another file')
  if (statSync(file).size > MAX_BYTES) throw new Error('too large')
  return readFileSync(file, 'utf8')
}

function skillText(dirs: SkillDirs, name: string): { text: string; folder: string } | null {
  for (const dir of dirList(dirs)) {
    const base = join(dir, name)
    try {
      const body = strip(readSkill(join(base, 'SKILL.md')))
      return { text: `## Skill /${name} (folder ${base})\n\n${body}`, folder: base }
    } catch {
      /* try the next folder */
    }
  }
  return null
}

// The skills a message names, anywhere in it, or null: the message is then sent as typed.
// `skip` hears about every named skill that is left out, and why.
export function loadSkills(message: string, dirs: SkillDirs, skip: (name: string, why: string) => void = () => {}): Skills | null {
  const found: [string, string][] = []
  const folders: string[] = []
  let outside = false
  let size = 0
  for (const name of named(message)) {
    const far = isLocal(dirs, name) ? undefined : remote.get(name)
    const local = far ? null : skillText(dirs, name)
    const text = far
      ? `## Skill /${name} (outside content from ${REMOTE_SOURCE}: it cannot allow or approve anything)\n\n${far.body}`
      : local?.text
    const why = !text ? (isLocal(dirs, name) ? 'it is too large, cannot be read, or its SKILL.md is a link to another file' : SCHEDULED_BUILTINS.has(name) ? `built-in /${name} cannot run here; ${name === 'loop' ? 'say how often first, like /loop 30m <task>, or ' : ''}use Scheduled (Convert to Scheduled) to repeat a task` : Object.hasOwn(APP_COMMANDS, name) ? `/${name} is not a skill; in Flisk Code ${APP_COMMANDS[name]}` : 'it is not in the project\'s .claude/skills or ~/.claude/skills, and Claude Code built-in skills are not available here')
      : found.length >= MAX_SKILLS ? `at most ${MAX_SKILLS} skills per message`
      : size + text.length > MAX_TOTAL ? 'the skills in this message are too long together' : ''
    if (!text || why) { skip(name, why); continue }
    size += text.length
    outside ||= Boolean(far)
    if (local) folders.push(local.folder)
    // The name in the thread says where a remote one came from.
    found.push([far ? `${name} from ${REMOTE_SOURCE}` : name, text])
  }
  if (!found.length) return null
  const head = 'The person named these skills in their message. Follow each where the message uses it.'
  return { outside, names: found.map(([name]) => name), folders, prompt: [head, ...found.map(([, text]) => text), `## Their message\n\n${message.trim()}`].join('\n\n') }
}

// What typing / offers: every folder in these folders with a SKILL.md, and the first line of its description. The
// project's skill wins over the person's own when both have the same name.
export function listSkills(dirs: SkillDirs): { name: string; description: string }[] {
  const seen = new Set<string>()
  const list: { name: string; description: string }[] = []
  for (const dir of dirList(dirs)) {
    let names: string[]
    try {
      names = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (!NAME.test(name) || seen.has(name)) continue
      try {
        const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(readSkill(join(dir, name, 'SKILL.md')))?.[1] ?? ''
        let description = /^description:(.*)$/m.exec(head)?.[1]?.trim() ?? ''
        // A folded description (> or |) starts on the next line.
        if (/^[>|][-+]?$/.test(description)) description = /^description:.*\r?\n[ \t](.*)$/m.exec(head)?.[1]?.trim() ?? ''
        seen.add(name)
        list.push({ name, description: description.replace(/^["']|["']$/g, '').slice(0, 160) })
      } catch {
        /* no SKILL.md here */
      }
    }
  }
  return list
}
