// What a task itself did with git, read from the command rows of its thread ("Ran <command>"). Only this makes a branch
// or a pull request the task's own: a link it read in a file, or the branch the shared checkout happens to be on, does not.
// A text cut mid-word without that word, and the blank before it. One word alone stays.
function dropLastWord(text: string): string {
  let at = text.length
  while (at > 0 && !/\s/.test(text[at - 1]!)) at--
  return at > 0 ? text.slice(0, at).trimEnd() : text
}
const START = String.raw`(?:^Ran |^|[;&|(\n]\s*|-l?c ['"]?)(?:\w+=\S*\s+)*`
const GIT = String.raw`git(?:\s+-C\s+\S+)?\s+`
const OWN = new RegExp(
  `(?:${START}gh\\s+pr\\s+create\\b|\\bgh\\s+pr\\s+create(?=\\s+-)|${START}${GIT}(?:worktree\\s+add\\b[^;&|\\n]*?\\s-[bB]|checkout(?:\\s+-[\\w-]+)*?\\s+-[bB]|switch(?:\\s+-[\\w-]+)*?\\s+(?:-[cC]|--create)|push(?:\\s+-[\\w-]+)*\\s+[\\w.-]+(?:\\s+-[\\w-]+)*)\\s+(?:[\\w./-]*:)?([\\w./-]+))`,
  'g',
)
export const TRUNK: ReadonlySet<string> = new Set(['main', 'master', 'HEAD', ''])

const marks = (text: string) => [...text.matchAll(OWN)].map((m) => ({ creates: /gh\s+pr\s+create$/.test(m[0]), branch: m[1], said: m[0].replace(/^(Ran |[;&|(\s]+|-l?c ['"]?)/, '').replace(/\s+/g, ' ') }))

/** A command as its row shows it: one line of at most 200 characters, then any step above that the cut or the join hid. */
export function commandLine(command: string): string {
  const shown = command.replace(/\s+/g, ' ').slice(0, 200)
  const kept = new Set(marks(shown).map((m) => m.said))
  const hidden = [...new Set(marks(command).map((m) => m.said))].filter((s) => !kept.has(s))
  return hidden.length ? `${shown} … ; ${hidden.join(' ; ')}` : shown
}

export interface TaskGit {
  /** Branches the task created or pushed, the latest last. */
  readonly branches: string[]
  /** Pull requests it opened: links `gh pr create` printed on a line of their own. */
  readonly urls: string[]
}

/** The host of a git remote address (https, ssh or git@host:path), in lower case, or '' when it has none. */
export const hostOf = (remote: string): string => (/^[a-z][a-z+]*:\/\/(?:[^/@]*@)?([\w.-]+)/i.exec(remote.trim()) ?? /^(?:[^/@:]+@)([\w.-]+):/.exec(remote.trim()))?.[1]?.toLowerCase() ?? ''

/** The host of a full pull request link and nothing else, or ''. The host is compared whole, never by part (ADR-179). */
export const prHost = (url: string): string => /^https:\/\/([\w.-]+)\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.exec(url)?.[1]?.toLowerCase() ?? ''

/** `hosts`: where pull requests may be, github.com and the GitHub Enterprise host of the project's origin. */
export function taskGit(rows: readonly { role: string; content: string; detail?: string }[], hosts: readonly string[] = ['github.com']): TaskGit {
  const branches = new Set<string>()
  const urls = new Set<string>()
  for (const row of rows) {
    if (row.role !== 'tool' || !row.content.startsWith('Ran ')) continue
    // The row holds "Ran " and at most 200 characters of the command: the word the cut fell in is not a name.
    const text = row.content.length >= 204 ? dropLastWord(row.content.slice(0, 204)) + row.content.slice(204) : row.content
    for (const m of marks(text)) {
      if (m.creates) for (const [, url] of (row.detail ?? '').matchAll(/^[ \t]*(https:\/\/\S+)[ \t\r]*$/gm)) if (hosts.includes(prHost(url!))) urls.add(url!)
      if (m.branch && !TRUNK.has(m.branch)) {
        branches.delete(m.branch)
        branches.add(m.branch)
      }
    }
  }
  return { branches: [...branches], urls: [...urls] }
}
