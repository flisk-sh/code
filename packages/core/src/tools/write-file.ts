// write_file adapter: creates or overwrites a whole file inside the project root.
// Targets resolve through paths.ts (containment, secret deny, app-data refusal). Every mutation goes
// through journal.ts journaledWrite, so undo restores the prior bytes (ADR-118).
import { readFileSync, realpathSync, statSync } from 'node:fs'
import { relative } from 'node:path'
import { isProtectedPath, PROTECTED_NOTE } from '../path-class'
import { journaledWrite } from '../journal'
import { PathError, resolveInProject } from '../paths'
import { relPath } from './read-file'

export const MAX_CONTENT_BYTES = 256 * 1024

export type ToolCtx = { root: string; dataDir: string }

export type ToolResult = { ok: true; path: string; bytes: number } | { ok: false; error: string }

export type WriteInput = { key: string; path: string; content: string }

export const fail = (e: unknown): ToolResult => {
  if (e instanceof PathError) return { ok: false, error: `${e.code}: ${e.message}` }
  return { ok: false, error: e instanceof Error ? e.message : String(e) }
}

// Refusal for a protected resolved target (path-class.ts). Shared with edit_file.
export function protectedRefusal(root: string, real: string): ToolResult | null {
  const rel = relative(realpathSync(root), real)
  return isProtectedPath(rel) ? { ok: false, error: `secret: protected: ${PROTECTED_NOTE}` } : null
}

export function writeFile(ctx: ToolCtx, input: WriteInput): ToolResult {
  if (typeof input.path !== 'string' || input.path.length === 0) return { ok: false, error: 'path must be a non-empty string' }
  if (typeof input.content !== 'string') return { ok: false, error: 'content must be a string' }
  const given = Buffer.byteLength(input.content, 'utf8')
  if (given > MAX_CONTENT_BYTES) {
    return { ok: false, error: `content is ${given} bytes; the cap is ${MAX_CONTENT_BYTES}` }
  }
  try {
    const real = resolveInProject(ctx.root, input.path, ctx.dataDir)
    const refused = protectedRefusal(ctx.root, real)
    if (refused) return refused
    if (isDirectory(real)) return { ok: false, error: `path is a directory: ${input.path}` }
    const content = wasCrlf(real) ? toCrlf(input.content) : input.content
    journaledWrite(ctx.dataDir, input.key, real, content)
    return { ok: true, path: relPath(ctx.root, real), bytes: Buffer.byteLength(content, 'utf8') }
  } catch (e) {
    return fail(e)
  }
}

/** Every line of the text ends the Windows way. */
export const isCrlf = (text: string): boolean => text.includes('\r\n') && !/(?:^|[^\r])\n/.test(text)
export const toCrlf = (text: string): string => text.replace(/\r?\n/g, '\r\n')

function wasCrlf(real: string): boolean {
  try {
    return statSync(real).size <= 4 * MAX_CONTENT_BYTES && isCrlf(readFileSync(real, 'utf8'))
  } catch {
    return false
  }
}

function isDirectory(p: string): boolean {
  try {
    return statSync(p).isDirectory()
  } catch {
    return false
  }
}
