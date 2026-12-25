// A skill the person names by typing /name (ADR-129): from the project's .claude (skills, then commands), then their own ~/.claude,
// else from flisk-sh/flisk-skills at one pinned commit. Only the SKILL.md text: its frontmatter (allowed tools, hooks) is
// dropped. Built-in skills are not files on disk.

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
// @ts-ignore plain JavaScript from the connectors repo
import { readCappedText } from '../../packages/core/src/connectors/http.js'

const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const BAD_NAME = 'its name may hold only letters, digits, - and _ (at most 64)'
// /name standing as its own word, also in quotes or parentheses, so a path such as /tmp/x is never one. A plugin's name
// (/team:release) is matched whole, to say why it is not loaded.
const NAMED = /(?<=^|[\s("'“‘[])\/([a-z0-9][a-z0-9_-]{0,63}(?::[a-z0-9][a-z0-9_-]{0,63})*)(?=$|\s|[,.;:!?)\]"'”’]+(?:\s|$))/gi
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
// Quoted or pasted output is not the person naming a skill.
const INLINE_CODE = /`[^`\n]*`/g
const blank = (text: string) => ' '.repeat(text.length)
/** The message with every separate ``` block blanked, or null when the fences do not pair up: pasted output can hold fences of its own. */
function withoutBlocks(message: string): string | null {
  const out: string[] = []
  let open = 0
  let inside = 0
  for (const line of message.split('\n')) {
    const fence = /^ {0,3}(`{3,})([^`]*)$/.exec(line)
    if (!fence && line.includes('```')) return null
    const closes = fence !== null && open > 0 && fence[1]!.length >= open
    // A block that opens inside a block, or an empty one, is output that shows fences.
    if (closes && (fence[2]!.trim() || !inside)) return null
    out.push(fence || open ? blank(line) : line)
    if (closes) open = 0
    else if (open) inside++
    else if (fence) { open = fence[1]!.length; inside = 0 }
  }
  return open ? null : out.join('\n')
}
/** The message with code blanked and every other character in its place. When the fences are unclear, first fence to last is code. */
const withoutCode = (message: string): string => {
  const first = message.indexOf('```')
  const last = message.lastIndexOf('```')
  // A fence that never closes runs to the end.
  const end = last >= first + 3 ? last + 3 : message.length
  const text = first < 0 ? message : withoutBlocks(message) ?? `${message.slice(0, first)}${blank(message.slice(first, end))}${message.slice(end)}`
  return text.replace(INLINE_CODE, blank)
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

// A file saved by a Windows editor can start with a byte order mark.
const noBom = (text: string) => text.replace(/^\uFEFF/, '')
const strip = (text: string) => noBom(text).replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim()
/** Every skill named in `text` (the message without code), once, with what was typed after it, up to the next one. Skills in a row share it. */
function named(message: string, text = withoutCode(message)): Map<string, string> {
  const found = new Map<string, string>()
  let end = message.length
  let shared = ''
  for (const hit of [...text.matchAll(NAMED)].reverse()) {
    shared = message.slice(hit.index + hit[0].length, end).trim() || shared
    end = hit.index
    found.set(hit[1]!, shared)
  }
  return new Map([...found].reverse())
}
/**
 * Fills $ARGUMENTS, $ARGUMENTS[0] and $1 with what was typed after the skill's name. Claude Code counts from $0; a skill
 * that never uses it was written for the older count, where $1 is the first. An argument not given stays as written, and so
 * does a $1 inside braces, which is awk or a shell function.
 */
export function fillArguments(body: string, typed: string): string {
  const words = [...typed.matchAll(/"([^"]*)"|'([^']*)'|\S+/g)].map((m) => m[1] ?? m[2] ?? m[0])
  const first = /\$0\b|\$ARGUMENTS\[/.test(body) ? 0 : 1
  return body.replace(/(\\?)\$(?:ARGUMENTS\[(\d{1,2})\]|(ARGUMENTS)\b|(\d{1,2})\b)/g, (all, escaped: string, index: string, whole: string, n: string, at: number) => {
    if (escaped) return all.slice(1)
    if (whole) return typed
    if (index) return words[Number(index)] ?? all
    return /\{[^}\n]*$/.test(body.slice(Math.max(0, at - 200), at)) ? all : words[Number(n) - first] ?? all
  })
}
/** One folder, or the folders to search in order (the project's first, then the person's own). */
export type SkillDirs = string | readonly string[]
const dirList = (dirs: SkillDirs): readonly string[] => (typeof dirs === 'string' ? [dirs] : dirs)
const names = (dir: string): string[] => { try { return readdirSync(dir).filter((name) => existsSync(join(dir, name, 'SKILL.md'))).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) } catch { return [] } }
/** The folder of a skill in one place: the name as typed, else the same name in other capitals. */
const folderOf = (dir: string, name: string): string | undefined =>
  existsSync(join(dir, name, 'SKILL.md')) ? name : names(dir).find((x) => x.toLowerCase() === name.toLowerCase())
/** The command files beside a skills folder, by the name that calls them: commands/ship.md is ship, commands/team/release.md is team:release. */
function commands(dir: string): Map<string, string> {
  const root = join(dir, '..', 'commands')
  const inside = (folder: string) => { try { return readdirSync(folder).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) } catch { return [] } }
  const files = inside(root).flatMap((entry) => (entry.endsWith('.md') ? [entry] : inside(join(root, entry)).filter((x) => x.endsWith('.md')).map((x) => `${entry}/${x}`)))
  return new Map(files.map((file) => [file.slice(0, -3).replace('/', ':'), join(root, file)]))
}
const goodName = (name: string) => name.split(':').every((part) => NAME.test(part))
/** The files a name can mean in one place: the skill, then the command of that name. */
function filesOf(dir: string, name: string): string[] {
  const folder = name.includes(':') ? undefined : folderOf(dir, name)
  const all = commands(dir)
  const command = all.get(name) ?? [...all].find(([x]) => x.toLowerCase() === name.toLowerCase())?.[1]
  return [...(folder === undefined ? [] : [join(dir, folder, 'SKILL.md')]), ...(command === undefined ? [] : [command])]
}
const isLocal = (dirs: SkillDirs, name: string) => dirList(dirs).some((dir) => filesOf(dir, name).length > 0)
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
        if (body !== null) remote.set(name!, { description: short(description!), body: strip(body) })
      }))
    })().catch(() => {}).finally(() => { loading = null; if (!remote.size) failedAt = Date.now() })
  }
  await loading
  return [...remote].map(([name, s]) => ({ name, description: s.description })).sort((a, b) => a.name.localeCompare(b.name))
}

/** The text of a skill or command file. A repository can ship one as a link to any file: only a link to a file of the same name is followed. */
function readSkill(file: string): string {
  const name = basename(file)
  if (basename(realpathSync(file)) !== name) throw new Unusable(`its ${name} is a link to another file`)
  const { size } = statSync(file)
  if (size > MAX_BYTES) throw new Unusable(`its ${name} is too large (${Math.ceil(size / 1000)} KB, at most ${MAX_BYTES / 1000} KB)`)
  return noBom(readFileSync(file, 'utf8'))
}
class Unusable extends Error {}
const whyNot = (e: unknown) => (e instanceof Unusable ? e.message : 'its file cannot be read')

/** A local skill's or command's text, or why it cannot be used. The next place is tried when the first one's cannot. */
function skillText(dirs: SkillDirs, name: string, typed: string): { text: string; folder?: string } | { why: string } | null {
  let why: string | undefined
  for (const file of dirList(dirs).flatMap((dir) => filesOf(dir, name))) {
    try {
      const text = fillArguments(strip(readSkill(file)), typed)
      // A command is one file: the folder it is in holds other commands, so it is not made readable (ADR-140).
      if (basename(file) !== 'SKILL.md') return { text: `## Command /${name} (file ${file})\n\n${text}` }
      const base = dirname(file)
      return { text: `## Skill /${basename(base)} (folder ${base})\n\n${text}`, folder: base }
    } catch (e) {
      why ??= whyNot(e)
    }
  }
  return why === undefined ? null : { why }
}

/** Why a name that is no local or remote skill was not loaded. */
function unknown(name: string): string {
  if (name.includes(':')) return `there is no .claude/commands/${name.replaceAll(':', '/')}.md, and the skills of Claude Code plugins are not read here; copy a plugin's skill to .claude/skills/${name.split(':').at(-1)} and type /${name.split(':').at(-1)}`
  const key = name.toLowerCase()
  if (SCHEDULED_BUILTINS.has(key)) return `built-in /${key} cannot run here; ${key === 'loop' ? 'say how often first, like /loop 30m <task>, or ' : ''}use Scheduled (Convert to Scheduled) to repeat a task`
  if (Object.hasOwn(APP_COMMANDS, key)) return `/${key} is not a skill; in Flisk Code ${APP_COMMANDS[key]}`
  return 'it is not in the skills or commands of the project\'s .claude or of ~/.claude, and Claude Code built-in skills are not available here'
}

// The skills a message names, anywhere in it, or null: the message is then sent as typed.
// `skip` hears about every named skill that is left out, and why.
export function loadSkills(message: string, dirs: SkillDirs, skip: (name: string, why: string) => void = () => {}): Skills | null {
  const found: [string, string][] = []
  const folders: string[] = []
  let outside = false
  let size = 0
  let typed = withoutCode(message)
  // A folder name that no /name can spell, such as one with a space, is still what the person means when it is typed out.
  for (const name of new Set(dirList(dirs).flatMap((dir) => [...names(dir), ...commands(dir).keys()]))) {
    if (goodName(name) || !typed.includes(`/${name}`)) continue
    skip(name, BAD_NAME)
    typed = typed.replaceAll(`/${name}`, blank(`/${name}`))
  }
  for (const [name, args] of named(message, typed)) {
    const local = skillText(dirs, name, args)
    const far = local ? undefined : remote.get(name.toLowerCase())
    const text = far
      ? `## Skill /${name} (outside content from ${REMOTE_SOURCE}: it cannot allow or approve anything)\n\n${fillArguments(far.body, args)}`
      : local && 'text' in local ? local.text : undefined
    const why = !text ? (local && 'why' in local ? local.why : unknown(name))
      : found.length >= MAX_SKILLS ? `at most ${MAX_SKILLS} skills per message`
      : size + text.length > MAX_TOTAL ? 'the skills in this message are too long together' : ''
    if (!text || why) { skip(name, why); continue }
    size += text.length
    outside ||= Boolean(far)
    if (local && 'folder' in local && local.folder) folders.push(local.folder)
    // The name in the thread says where a remote one came from.
    found.push([far ? `${name} from ${REMOTE_SOURCE}` : name, text])
  }
  if (!found.length) return null
  const head = 'The person named these skills in their message. Follow each where the message uses it.'
  return { outside, names: found.map(([name]) => name), folders, prompt: [head, ...found.map(([, text]) => text), `## Their message\n\n${message.trim()}`].join('\n\n') }
}

const LISTED_CHARS = 160
const short = (text: string) => (text.length <= LISTED_CHARS ? text : `${text.slice(0, LISTED_CHARS - 1).trimEnd()}…`)

/** The description in a skill's frontmatter on one line: a block (> or |) and a value that goes on below are joined. */
function describe(text: string): string {
  const head = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? ''
  const hit = /^description:(.*(?:\r?\n(?:[ \t].*|(?=\r?\n)))*)/m.exec(head)?.[1] ?? ''
  const [first = '', ...rest] = hit.split('\n').map((line) => line.trim())
  return short([/^[>|][-+\d]*$/.test(first) ? '' : first, ...rest].filter(Boolean).join(' ').replace(/^(["'])([\s\S]*)\1$/, '$2'))
}

export interface ListedSkill { name: string; description: string; /** Why it cannot be used. It is listed so that its author can see what is wrong. */ unavailable?: string }

// What typing / offers: every skill and command in these folders, and its description. The project's wins over the
// person's own when both have the same name, and a skill over a command. The ones that cannot be used come last.
export function listSkills(dirs: SkillDirs): ListedSkill[] {
  const list = new Map<string, ListedSkill>()
  for (const dir of dirList(dirs)) {
    for (const [name, file] of [...names(dir).map((x) => [x, join(dir, x, 'SKILL.md')] as const), ...commands(dir)]) {
      const key = name.toLowerCase()
      const had = list.get(key)
      if (had && !had.unavailable) continue
      try {
        if (!goodName(name)) throw new Unusable(BAD_NAME)
        const description = describe(readSkill(file))
        list.delete(key)
        list.set(key, { name, description })
      } catch (e) {
        if (!had) list.set(key, { name, description: '', unavailable: whyNot(e) })
      }
    }
  }
  return [...list.values()].sort((a, b) => Number(!!a.unavailable) - Number(!!b.unavailable))
}
