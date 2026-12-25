// edit_file adapter: replaces one exact old_string with new_string. old_string must occur exactly once.
// On zero or several matches it returns an error result and writes nothing. Writes go through journaledWrite.
import { readFileSync, statSync } from 'node:fs'
import { journaledWrite } from '../journal'
import { resolveInProject } from '../paths'
import { relPath } from './read-file'
import { MAX_CONTENT_BYTES, fail, isCrlf, protectedRefusal, toCrlf, type ToolCtx, type ToolResult } from './write-file'

export type EditInput = { key: string; path: string; old_string: string; new_string: string }

// Input cap: files larger than this are refused before they are read. Matches search's per-file cap.
export const MAX_EDIT_FILE_BYTES = 1024 * 1024

export function editFile(ctx: ToolCtx, input: EditInput): ToolResult {
  const { path, old_string: oldStr, new_string: newStr } = input
  if (typeof path !== 'string' || path.length === 0) return { ok: false, error: 'path must be a non-empty string' }
  if (typeof oldStr !== 'string' || oldStr.length === 0) return { ok: false, error: 'old_string must be a non-empty string' }
  if (typeof newStr !== 'string') return { ok: false, error: 'new_string must be a string' }
  try {
    const real = resolveInProject(ctx.root, path, ctx.dataDir)
    const refused = protectedRefusal(ctx.root, real)
    if (refused) return refused
    const text = readUtf8(real)
    if (text === null) return { ok: false, error: `file not found or not a regular file: ${path}` }

    // Models write \n. In a file with Windows line ends the same lines are found with \r\n, and what is written keeps them.
    const windows = isCrlf(text)
    const exact = countOverlapping(text, oldStr)
    const crlf = windows || (exact === 0 && text.includes('\r\n'))
    const find = crlf ? toCrlf(oldStr) : oldStr
    const put = crlf ? toCrlf(newStr) : newStr
    const hits = crlf ? countOverlapping(text, find) : exact
    if (hits === 0) return { ok: false, error: 'old_string not found; nothing written' }
    if (hits > 1) return { ok: false, error: `old_string matches ${hits} times; it must match exactly once. Nothing written` }

    const at = text.indexOf(find)
    const next = text.slice(0, at) + put + text.slice(at + find.length)
    const bytes = Buffer.byteLength(next, 'utf8')
    if (bytes > MAX_CONTENT_BYTES) {
      return { ok: false, error: `result is ${bytes} bytes; the cap is ${MAX_CONTENT_BYTES}. Nothing written` }
    }
    journaledWrite(ctx.dataDir, input.key, real, next)
    return { ok: true, path: relPath(ctx.root, real), bytes }
  } catch (e) {
    return fail(e)
  }
}

// Counts every position where needle starts, overlaps included. Stricter than non-overlapping counting:
// "aa" in "aaa" counts as 2, so an ambiguous edit is refused.
function countOverlapping(text: string, needle: string): number {
  let n = 0
  let i = text.indexOf(needle)
  while (i >= 0) {
    n++
    i = text.indexOf(needle, i + 1)
  }
  return n
}

// Returns the file as text, or null when it is missing or not a regular file. Refuses bytes that are not valid UTF-8,
// because re-encoding them would silently change the file.
function readUtf8(real: string): string | null {
  let st
  try {
    st = statSync(real)
  } catch {
    return null
  }
  if (!st.isFile()) return null
  if (st.size > MAX_EDIT_FILE_BYTES) {
    throw new Error(`file too large to edit: ${st.size} bytes; the input cap is ${MAX_EDIT_FILE_BYTES}. Nothing written`)
  }
  const buf = readFileSync(real)
  const text = buf.toString('utf8')
  if (!Buffer.from(text, 'utf8').equals(buf)) throw new Error('file is not valid UTF-8; edit_file refuses it')
  return text
}
