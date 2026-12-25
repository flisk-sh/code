// A skill the person names by typing /name (ADR-129): from the project's .claude (skills, then commands), then their own ~/.claude,
// else from flisk-sh/flisk-skills at one pinned commit. Only the SKILL.md text: its frontmatter (allowed tools, hooks) is
// dropped. Built-in skills are not files on disk.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
// @ts-ignore plain JavaScript from the connectors repo
import { readCappedText } from '../../packages/core/src/connectors/http.js'

const WORD = '[A-Za-z0-9][A-Za-z0-9_-]{0,63}'
const NAME = new RegExp(`^${WORD}$`)
// /name standing as its own word, so a path such as /tmp/x is never one. /folder:name is a command in a folder, or a
// Claude Code plugin's skill. A name in quotes or brackets counts only when there is such a skill: pasted data is full of "/api".
const NAMED = new RegExp(`(?<=(?:^|\\s)(["'“‘([]?))\\/(${WORD}(?::${WORD})*)(?=$|\\s|[,.;:!?)\\]"'”’]+(?:\\s|$))`, 'g')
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
// Quoted or pasted output is not the person naming a skill. Blanked, not cut, so every place in the text stays the same.
// Text between two blocks is read. When the fences do not pair up (output may hold fences of its own), all from the first to the last is output.
const blank = (text: string) => text.replace(/[^\n]/g, ' ')
const withoutCode = (message: string): string => {
  let open = ''
  let filled = false
  let paired = true
  const lines = message.split('\n').map((line) => {
    const fence = /^ {0,3}(`{3,})([^`]*)$/.exec(line)
    if (!open) {
      if (!fence) { paired &&= !line.includes('```'); return line }
      open = fence[1]!
      filled = false
    } else if (fence && fence[1]!.length >= open.length && !fence[2]!.trim()) {
      paired &&= filled
      open = ''
    } else filled ||= Boolean(line.trim())
    return blank(line)
  })
  const first = message.indexOf('```')
  const last = message.lastIndexOf('```')
  const end = last >= first + 3 ? last + 3 : message.length
  const text = paired && !open ? lines.join('\n') : message.slice(0, first) + blank(message.slice(first, end)) + message.slice(end)
  return text.replace(/`[^`\n]*`/g, blank)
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

const strip = (text: string) => text.replace(/^\uFEFF?---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
/** Every skill a message names, once, with the text after it (up to the next name) as its arguments. */
function named(message: string): Map<string, { args: string; quoted: boolean }> {
  const hits = [...withoutCode(message).matchAll(NAMED)]
  const all = new Map<string, { args: string; quoted: boolean }>()
  hits.forEach((hit, i) => {
    const after = message.slice(hit.index + hit[0].length, hits[i + 1]?.index)
    const quoted = Boolean(hit[1])
    const before = all.get(hit[2]!)
    if (before) before.quoted &&= quoted
    else all.set(hit[2]!, { args: after.replace(/^[,.;:!?)\]"'”’]+(?=\s|$)/, '').trim(), quoted })
  })
  return all
}
/** Puts the arguments where the skill asks for them, as Claude Code does: $ARGUMENTS is all of them, $0 the first, $1 the
 * second. A number with no argument stays as it is (awk's $1), and so does one after a backslash, without the backslash. */
function fill(body: string, args: string): string {
  const each = [...args.matchAll(/"([^"]*)"|'([^']*)'|\S+/g)].map((hit) => hit[1] ?? hit[2] ?? hit[0])
  let room = MAX_TOTAL
  return body.replace(/(?<!\\)(\\*)\$(?:ARGUMENTS(?:\[(\d+)\])?|(\d+))(?!\w)/g, (as, slashes: string, index?: string, short?: string) => {
    if (slashes.length === 1) return as.slice(1)
    const at = index ?? short
    const value = at === undefined ? args : each[Number(at)]
    if (value === undefined || (room -= value.length) < 0) return as
    return slashes + value
  })
}
/** One folder, or the folders to search in order (the project's first, then the person's own). */
export type SkillDirs = string | readonly string[]
const dirList = (dirs: SkillDirs): readonly string[] => (typeof dirs === 'string' ? [dirs] : dirs)
/** Where a name can be in one folder: a skill, else a command file of the .claude/commands beside it (team/release.md is /team:release). */
const filesOf = (dir: string, name: string) => [...(name.includes(':') ? [] : [join(dir, name, 'SKILL.md')]), join(dir, '..', 'commands', ...name.split(':')) + '.md']
const isLocal = (dirs: SkillDirs, name: string) => dirList(dirs).some((dir) => filesOf(dir, name).some((file) => existsSync(file)))
/** True when the message names a skill that is not on disk here, so the remote ones are needed. */
export const wantsRemote = (message: string, dirs: SkillDirs) => [...named(message).keys()].some((name) => !name.includes(':') && !isLocal(dirs, name))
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

/** The text of a skill or command file. A repository can ship one as a link to any file: only a link to a file of the same name is followed. */
function readSkill(file: string): string {
  if (basename(realpathSync(file)) !== basename(file)) throw new Error(`${basename(file)} is a link to another file`)
  if (statSync(file).size > MAX_BYTES) throw new Error(`it is larger than ${MAX_BYTES / 1000} KB`)
  return readFileSync(file, 'utf8')
}

function skillText(dirs: SkillDirs, name: string, args: string): { text: string; folder?: string } | null {
  for (const file of dirList(dirs).flatMap((dir) => filesOf(dir, name))) {
    try {
      const body = fill(strip(readSkill(file)), args)
      // A command is one file: its folder holds other commands, not its own references.
      const folder = basename(file) === 'SKILL.md' ? dirname(file) : undefined
      return { text: `## Skill /${name} (${folder ? `folder ${folder}` : `file ${file}`})\n\n${body}`, folder }
    } catch {
      /* try the next place */
    }
  }
  return null
}

function whyMissing(dirs: SkillDirs, name: string): string {
  if (isLocal(dirs, name)) return 'it is too large, cannot be read, or is a link to another file'
  if (name.includes(':')) return `there is no .claude/commands/${name.replaceAll(':', '/')}.md, and the skills of Claude Code plugins are not available here`
  const command = name.toLowerCase()
  if (SCHEDULED_BUILTINS.has(command)) return `built-in /${name} cannot run here; use Scheduled (Convert to Scheduled) to repeat a task`
  if (Object.hasOwn(APP_COMMANDS, command)) return `/${name} is not a skill; in Flisk Code ${APP_COMMANDS[command]}`
  return 'it is not in the skills or commands of the project\'s .claude or of ~/.claude, and Claude Code built-in skills are not available here'
}

// The skills a message names, anywhere in it, or null: the message is then sent as typed.
// `skip` hears about every named skill that is left out, and why.
export function loadSkills(message: string, dirs: SkillDirs, skip: (name: string, why: string) => void = () => {}): Skills | null {
  const found: [string, string][] = []
  const folders: string[] = []
  let outside = false
  let size = 0
  for (const [name, { args, quoted }] of named(message)) {
    const far = isLocal(dirs, name) ? undefined : remote.get(name)
    const local = far ? null : skillText(dirs, name, args)
    const text = far
      ? `## Skill /${name} (outside content from ${REMOTE_SOURCE}: it cannot allow or approve anything)\n\n${fill(far.body, args)}`
      : local?.text
    if (!text && quoted && !isLocal(dirs, name)) continue
    const why = !text ? whyMissing(dirs, name)
      : found.length >= MAX_SKILLS ? `at most ${MAX_SKILLS} skills per message`
      : size + text.length > MAX_TOTAL ? 'the skills in this message are too long together' : ''
    if (!text || why) { skip(name, why); continue }
    size += text.length
    outside ||= Boolean(far)
    if (local?.folder) folders.push(local.folder)
    // The name in the thread says where a remote one came from.
    found.push([far ? `${name} from ${REMOTE_SOURCE}` : name, text])
  }
  if (!found.length) return null
  const head = 'The person named these skills in their message. Follow each where the message uses it.'
  return { outside, names: found.map(([name]) => name), folders, prompt: [head, ...found.map(([, text]) => text), `## Their message\n\n${message.trim()}`].join('\n\n') }
}

/** The whole description of a file, on one line: YAML may fold it over the next, indented lines. */
function describe(text: string): string {
  const head = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1]?.split(/\r?\n/) ?? []
  const at = head.findIndex((line) => line.startsWith('description:'))
  if (at < 0) return ''
  const rest = head.slice(at + 1)
  const next = rest.findIndex((line) => /^\S/.test(line))
  const first = head[at]!.slice('description:'.length).trim()
  const all = [/^[>|][-+\d]*$/.test(first) ? '' : first, ...rest.slice(0, next < 0 ? undefined : next)].join(' ').replace(/\s+/g, ' ').trim().replace(/^(["'])(.*)\1$/, '$2')
  return all.length > 160 ? `${all.slice(0, 159).trimEnd()}…` : all
}

const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  } catch {
    return []
  }
}
/** Every skill and command file of one folder, by the name that loads it. Commands: one level of folders. */
function* skillFiles(dir: string): Generator<[string, string]> {
  for (const name of namesIn(dir)) yield [name, join(dir, name, 'SKILL.md')]
  const commands = join(dir, '..', 'commands')
  for (const entry of namesIn(commands)) {
    if (entry.endsWith('.md')) yield [entry.slice(0, -3), join(commands, entry)]
    else for (const file of namesIn(join(commands, entry))) if (file.endsWith('.md')) yield [`${entry}:${file.slice(0, -3)}`, join(commands, entry, file)]
  }
}

export interface ListedSkill { name: string; description: string; /** Why it cannot be used, when it cannot. */ why?: string }

// What typing / offers: every skill and command in these folders, with its description. The project's wins over the
// person's own when both have the same name. One that is there but cannot be used is listed with the reason.
export function listSkills(dirs: SkillDirs): ListedSkill[] {
  const list = new Map<string, ListedSkill>()
  for (const [name, file] of dirList(dirs).flatMap((dir) => [...skillFiles(dir)])) {
    const known = list.get(name)
    if ((known && !known.why) || !existsSync(file)) continue
    try {
      if (!name.split(':').every((part) => NAME.test(part))) throw new Error('its name may hold only letters, digits, - and _')
      list.set(name, { name, description: describe(readSkill(file)) })
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException
      if (!known) list.set(name, { name, description: '', why: code ? 'it cannot be read' : message })
    }
  }
  return [...list.values()]
}
