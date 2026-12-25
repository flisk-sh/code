// search: read-only tool adapter (class R, ADR-103). Plain substring or RegExp scan of files under the project
// root: the files Git lists where it is a repository (ADR-175), else every file. Skips secret paths and the app data dir (ADR-117), node_modules and .git, symlinks, and binary files.
// Each file is read only up to MAX_FILE_BYTES. Hit text is redacted and clipped.
import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, type Dirent } from 'node:fs'
import { dirname, join } from 'node:path'
import { bin } from '../bin'
import { childEnv } from '../env'
import { GUARD_ENV } from '../git'
import { isInside, isSecretPath, realpathOfExisting, redact, resolveInProject } from '../paths'
import { ToolError, ToolFailure, readCapped, relPath, toFailure } from './read-file'

export const MAX_HITS = 100
export const MAX_FILE_BYTES = 1024 * 1024
// The walk is synchronous, so it must finish quickly even on a huge project: past these caps the answer says
// it is truncated instead of freezing the server (every request shares one event loop).
export const MAX_FILES = 5_000
export const MAX_SCAN_BYTES = 32 * 1024 * 1024
const MAX_LINE_CHARS = 400
const MANY = `There are more than ${MAX_HITS} matches. Pass a path, or a longer pattern.`
const REGEX_MS = 5000
const SKIP_DIRS = new Set(['node_modules', '.git'])

export interface SearchOptions {
  maxHits?: number
  maxFileBytes?: number
  /** Files examined before the walk stops. Default MAX_FILES. */
  maxFiles?: number
  /** Total bytes read before the walk stops. Default MAX_SCAN_BYTES. */
  maxScanBytes?: number
  appDataDir?: string
  /** How long a regular expression may run. Default REGEX_MS. */
  regexMs?: number
  /** Only this folder or file of the project. */
  path?: string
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
  /** What was not searched, in words, when the scan stopped early. */
  note?: string
}

export type SearchResult = SearchOk | ToolFailure

interface Ctx {
  root: string
  start: string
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
  stoppedAt?: string
  /** Set: files are collected here for the worker instead of matched. */
  keep?: { path: string; text: string }[]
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
    ctx.stoppedAt = relPath(ctx.root, file)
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
  if (ctx.keep) {
    ctx.keep.push({ path: relPath(ctx.root, file), text })
    return
  }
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

// The tracked and new files under `dir` that Git does not ignore, in name order. Null where Git cannot say.
function gitFiles(dir: string): string[] | null {
  let up = dir
  while (!existsSync(join(up, '.git'))) {
    if (dirname(up) === up) return null
    up = dirname(up)
  }
  const r = spawnSync(bin('git'), ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: dir, env: { ...childEnv(process.env), ...GUARD_ENV }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 10_000 })
  // Nothing listed: a folder that is itself ignored, which was named on purpose.
  return r.status === 0 && r.stdout ? [...new Set(r.stdout.split('\0').filter(Boolean))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).map((p) => join(dir, p)) : null
}

function scanListed(files: string[], ctx: Ctx): void {
  const linked = new Map<string, boolean>()
  // A folder that is a link now, though Git lists files under it, could lead out of the project.
  const viaLink = (dir: string): boolean => {
    if (dir === ctx.start || dir === dirname(dir)) return false
    let known = linked.get(dir)
    if (known === undefined) {
      try { known = lstatSync(dir).isSymbolicLink() || viaLink(dirname(dir)) } catch { known = true }
      linked.set(dir, known)
    }
    return known
  }
  for (const p of files) {
    if (ctx.truncated) return
    if (isSecretPath(p) || (ctx.appData !== null && isInside(ctx.appData, p))) continue
    if (p.slice(ctx.start.length).split('/').some((s) => SKIP_DIRS.has(s)) || viaLink(dirname(p))) continue
    try { if (!lstatSync(p).isFile()) continue } catch { continue }
    scanFile(p, ctx)
  }
}

export function searchTool(root: string, query: string | RegExp, opts: SearchOptions = {}, keep?: { path: string; text: string }[]): SearchResult {
  try {
    const matches = matcherFor(query)
    const maxHits = Math.min(opts.maxHits ?? MAX_HITS, MAX_HITS)
    const maxFileBytes = opts.maxFileBytes ?? MAX_FILE_BYTES
    if (!Number.isFinite(maxHits) || maxHits < 1) throw new ToolError('invalid', 'maxHits must be at least 1')
    if (!Number.isFinite(maxFileBytes) || maxFileBytes < 0) throw new ToolError('invalid', 'maxFileBytes must be non-negative')
    const start = resolveInProject(root, opts.path ?? '.', opts.appDataDir)
    const appData = opts.appDataDir ? realpathOfExisting(opts.appDataDir) : null
    const ctx: Ctx = {
      root,
      start,
      ...(keep ? { keep } : {}),
      matches,
      maxHits,
      maxFileBytes: Math.floor(maxFileBytes),
      // A task's worktree lives in the app data folder (ADR-146): its own files are searched.
      appData: appData !== null && isInside(join(appData, 'worktrees'), start) ? null : appData,
      maxFiles: Math.min(opts.maxFiles ?? MAX_FILES, MAX_FILES),
      maxScanBytes: Math.min(opts.maxScanBytes ?? MAX_SCAN_BYTES, MAX_SCAN_BYTES),
      examined: 0,
      bytesRead: 0,
      hits: [],
      filesScanned: 0,
      truncated: false,
      partialFiles: [],
    }
    if (lstatSync(start).isFile()) scanFile(start, ctx)
    else {
      const listed = gitFiles(start)
      if (listed) scanListed(listed, ctx)
      else walk(start, ctx)
    }
    const truncated = ctx.truncated || ctx.partialFiles.length > 0
    const note = ctx.stoppedAt ? `Stopped after ${ctx.filesScanned} files: ${ctx.stoppedAt} and every file after it by name were not searched. Pass a path to search one folder.` : ctx.truncated ? MANY : undefined
    return { ok: true, hits: ctx.hits, truncated, filesScanned: ctx.filesScanned, partialFiles: ctx.partialFiles, ...(note ? { note } : {}) }
  } catch (e) {
    return toFailure(e)
  }
}

// A pattern can take forever on the wrong line, so it runs in a worker that is ended after REGEX_MS.
const WORKER = `onmessage = (e) => {
  const { source, flags, files, most } = e.data
  const re = new RegExp(source, flags)
  const hits = []
  for (const f of files) {
    const lines = f.text.split('\\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].endsWith('\\r') ? lines[i].slice(0, -1) : lines[i]
      if (!re.test(line)) continue
      if (hits.length >= most) return postMessage({ hits, more: true })
      hits.push({ path: f.path, line: i + 1, text: line })
    }
  }
  postMessage({ hits, more: false })
}`

function matchInWorker(re: RegExp, files: { path: string; text: string }[], ms: number): Promise<{ hits: SearchHit[]; more: boolean }> {
  const url = URL.createObjectURL(new Blob([WORKER], { type: 'text/javascript' }))
  const worker = new Worker(url)
  let timer: ReturnType<typeof setTimeout> | undefined
  return new Promise<{ hits: SearchHit[]; more: boolean }>((ok, no) => {
    timer = setTimeout(() => no(new ToolError('invalid', `the regular expression ran over ${ms / 1000} seconds; use a simpler one, or pass a path`)), ms)
    worker.onerror = () => no(new ToolError('io', 'search failed'))
    worker.onmessage = (e: MessageEvent) => ok(e.data as { hits: SearchHit[]; more: boolean })
    worker.postMessage({ source: re.source, flags: re.flags, files, most: MAX_HITS })
  }).finally(() => {
    clearTimeout(timer)
    worker.terminate()
    URL.revokeObjectURL(url)
  })
}

/** The search the model calls: plain text here, a regular expression (or any case) in a worker. */
export async function searchProject(root: string, pattern: string, opts: SearchOptions & { regex?: boolean; ignoreCase?: boolean } = {}): Promise<SearchResult> {
  if (!opts.regex && !opts.ignoreCase) return searchTool(root, pattern, opts)
  let re: RegExp
  try {
    re = new RegExp(opts.regex ? pattern : pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), opts.ignoreCase ? 'i' : '')
  } catch (e) {
    return toFailure(new ToolError('invalid', `not a regular expression: ${(e as Error).message.slice(0, 200)}`))
  }
  const files: { path: string; text: string }[] = []
  const found = searchTool(root, re, opts, files)
  if (!found.ok) return found
  try {
    const { hits, more } = await matchInWorker(re, files, opts.regexMs ?? REGEX_MS)
    const note = found.note ?? (more ? MANY : undefined)
    return { ...found, hits: hits.map((h) => ({ ...h, text: redact(h.text).slice(0, MAX_LINE_CHARS) })), truncated: found.truncated || more, ...(note ? { note } : {}) }
  } catch (e) {
    return toFailure(e)
  }
}
