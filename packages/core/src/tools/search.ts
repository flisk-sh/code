// search: read-only tool adapter (class R, ADR-103). Plain substring or RegExp scan of files under the project
// root. Skips secret paths and the app data dir (ADR-117), node_modules and .git, symlinks, and binary files.
// Each file is read only up to MAX_FILE_BYTES. Hit text is redacted and clipped.
import { readdirSync, type Dirent } from 'node:fs'
import { join } from 'node:path'
import { isInside, isSecretPath, realpathOfExisting, redact, resolveInProject } from '../paths'
import { ToolError, ToolFailure, readCapped, relPath, toFailure } from './read-file'

export const MAX_HITS = 100
export const MAX_FILE_BYTES = 1024 * 1024
// The walk is synchronous, so it must finish quickly even on a huge project: past these caps the answer says
// it is truncated instead of freezing the server (every request shares one event loop).
export const MAX_FILES = 5_000
export const MAX_SCAN_BYTES = 32 * 1024 * 1024
const MAX_LINE_CHARS = 400
const SKIP_DIRS = new Set(['node_modules', '.git'])

export interface SearchOptions {
  maxHits?: number
  maxFileBytes?: number
  /** Files examined before the walk stops. Default MAX_FILES. */
  maxFiles?: number
  /** Total bytes read before the walk stops. Default MAX_SCAN_BYTES. */
  maxScanBytes?: number
  appDataDir?: string
}

export interface SearchHit {
  path: string
  line: number
  text: string
}

export interface SearchOk {
  ok: true
  hits: SearchHit[]
  // True when the hit cap was reached or any file was only partly scanned (see partialFiles).
  truncated: boolean
  filesScanned: number
  // Files larger than maxFileBytes: only their first maxFileBytes were searched.
  partialFiles: string[]
}

export type SearchResult = SearchOk | ToolFailure

interface Ctx {
  root: string
  matches: (line: string) => boolean
  maxHits: number
  maxFileBytes: number
  appData: string | null
  maxFiles: number
  maxScanBytes: number
  examined: number
  bytesRead: number
  hits: SearchHit[]
  filesScanned: number
  truncated: boolean
  partialFiles: string[]
}

function byName(a: Dirent, b: Dirent): number {
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
}

function matcherFor(query: string | RegExp): (line: string) => boolean {
  if (typeof query === 'string') {
    if (query === '') throw new ToolError('invalid', 'query must not be empty')
    return (line) => line.includes(query)
  }
  if (!(query instanceof RegExp)) throw new ToolError('invalid', 'query must be a string or RegExp')
  // Drop g and y so test() has no hidden lastIndex state between lines.
  const re = new RegExp(query.source, query.flags.replace(/[gy]/g, ''))
  return (line) => re.test(line)
}

function scanFile(file: string, ctx: Ctx): void {
  ctx.examined++
  if (ctx.examined > ctx.maxFiles || ctx.bytesRead >= ctx.maxScanBytes) {
    ctx.truncated = true
    return
  }
  let read: ReturnType<typeof readCapped>
  try {
    read = readCapped(file, ctx.maxFileBytes)
  } catch {
    return
  }
  const text = read.text
  if (text.includes('\u0000')) return
  ctx.bytesRead += text.length
  ctx.filesScanned++
  if (read.truncated) ctx.partialFiles.push(relPath(ctx.root, file))
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\r$/, '')
    if (!ctx.matches(line)) continue
    if (ctx.hits.length >= ctx.maxHits) {
      ctx.truncated = true
      return
    }
    const clipped = redact(line).slice(0, MAX_LINE_CHARS)
    ctx.hits.push({ path: relPath(ctx.root, file), line: i + 1, text: clipped })
  }
}

function walk(dir: string, ctx: Ctx): void {
  let dirents: Dirent[]
  try {
    dirents = readdirSync(dir, { withFileTypes: true }).sort(byName)
  } catch {
    return
  }
  for (const d of dirents) {
    if (ctx.truncated) return
    if (d.isSymbolicLink()) continue
    const p = join(dir, d.name)
    if (isSecretPath(p)) continue
    if (ctx.appData !== null && isInside(ctx.appData, p)) continue
    if (d.isDirectory()) {
      if (!SKIP_DIRS.has(d.name)) walk(p, ctx)
    } else if (d.isFile()) {
      scanFile(p, ctx)
    }
  }
}

export function searchTool(root: string, query: string | RegExp, opts: SearchOptions = {}): SearchResult {
  try {
    const matches = matcherFor(query)
    const maxHits = Math.min(opts.maxHits ?? MAX_HITS, MAX_HITS)
    const maxFileBytes = opts.maxFileBytes ?? MAX_FILE_BYTES
    if (!Number.isFinite(maxHits) || maxHits < 1) throw new ToolError('invalid', 'maxHits must be at least 1')
    if (!Number.isFinite(maxFileBytes) || maxFileBytes < 0) throw new ToolError('invalid', 'maxFileBytes must be non-negative')
    const start = resolveInProject(root, '.', opts.appDataDir)
    const ctx: Ctx = {
      root,
      matches,
      maxHits,
      maxFileBytes: Math.floor(maxFileBytes),
      appData: opts.appDataDir ? realpathOfExisting(opts.appDataDir) : null,
      maxFiles: Math.min(opts.maxFiles ?? MAX_FILES, MAX_FILES),
      maxScanBytes: Math.min(opts.maxScanBytes ?? MAX_SCAN_BYTES, MAX_SCAN_BYTES),
      examined: 0,
      bytesRead: 0,
      hits: [],
      filesScanned: 0,
      truncated: false,
      partialFiles: [],
    }
    walk(start, ctx)
    const truncated = ctx.truncated || ctx.partialFiles.length > 0
    return { ok: true, hits: ctx.hits, truncated, filesScanned: ctx.filesScanned, partialFiles: ctx.partialFiles }
  } catch (e) {
    return toFailure(e)
  }
}
