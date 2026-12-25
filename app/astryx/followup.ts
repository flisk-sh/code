// The follow-up change the composer suggests after a reply: a guess at the next step, read from the last reply's own words.
// No model call. It is a suggestion from simple rules, not an answer, so a wrong guess costs nothing.

export interface FollowRow { role: string; text: string; kind?: string }

const CHANGE_RULES: [RegExp, string][] = [
  [/\b(fail|failing|failed|errors?|broken)\b/i, 'Fix the failing part and run the tests again'],
  [/\b(todo|not (yet )?(done|implemented)|skipped|left out|still need)\b/i, 'Finish what is still open from the last reply'],
  [/\b(added|created|changed|updated|wrote|refactored)\b/i, 'Add a test for this change'],
]
const FALLBACK = ['Show me the diff', 'Explain what you changed']

// The last real reply of the task (not a tool step, not an interruption), turned into up to `limit` next changes.
// Empty when the task has no reply yet.
export function followUps(rows: FollowRow[], limit = 3): string[] {
  const last = [...rows].reverse().find((r) => r.role === 'assistant' && r.kind !== 'tools' && !/^Interrupted: /.test(r.text))
  if (!last) return []
  const out: string[] = []
  for (const [re, change] of CHANGE_RULES) if (re.test(last.text) && !out.includes(change)) out.push(change)
  for (const change of FALLBACK) if (out.length < limit && !out.includes(change)) out.push(change)
  return out.slice(0, limit)
}

// What a key does while the composer holds a filled suggestion (or offers one on an empty box). Tab on an empty box fills
// the suggestion; Escape clears a filled one; a printable key replaces it with that key. Null: the key is left alone.
export type ComposerKeyAction = 'accept' | 'clear' | 'type' | null
export function composerKey(key: string, value: string, suggestion: string | undefined, filled: string | null, shift = false, mod = false): ComposerKeyAction {
  if (key === 'Tab' && !shift && value === '' && suggestion) return 'accept'
  if (filled !== null && value === filled) {
    if (key === 'Escape') return 'clear'
    if (key.length === 1 && !mod) return 'type'
  }
  return null
}

// A landing card starts the message with its prompt. Words already typed stay after it, and another card swaps the prompt.
export function withSuggestion(value: string, prompt: string, prompts: readonly string[]): string {
  const had = prompts.find((p) => value.startsWith(`${p}:`))
  return `${prompt}: ${(had ? value.slice(had.length + 1) : value).trimStart()}`
}
