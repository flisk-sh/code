// web_fetch adapter (ADR-113). Per hop: resolve once, deny by range (net.ts), pin the IP, then hand the
// pinned target to an injected transport. Redirects are re-resolved and re-pinned, at most MAX_REDIRECTS.
// The transport must connect to ip with the original hostname for SNI and Host, and must not look it up again.
import { request as http } from 'node:http'
import { request as https } from 'node:https'
import { isIP } from 'node:net'
import { htmlText, isHtml } from '../html-text'
import { MAX_REDIRECTS, pinTarget, systemResolver, type Resolver } from '../net'

export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
// What one answer holds of the page: more would push the rest of the thread out of the request.
export const PAGE_CHARS = 60_000
const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308])

export interface FetchRequest {
  url: URL
  ip: string
}

export interface FetchResponse {
  status: number
  location?: string | null
  contentType?: string | null
  body?: AsyncIterable<Uint8Array>
}

export type FetchFn = (req: FetchRequest) => Promise<FetchResponse>

export interface Hop {
  url: string
  ip: string
  status: number
}

export interface WebFetchOptions {
  fetch: FetchFn
  resolve?: Resolver
  maxBytes?: number
  /** The character of the text to start from. */
  start?: number
  /** The source of an HTML page instead of its text. */
  raw?: boolean
}

export type WebFetchResult =
  | {
      ok: true
      url: string
      status: number
      contentType: string | null
      body: string
      bytes: number
      truncated: boolean
      /** Where to go on when the text is longer than one answer. */
      next_start?: number
      hops: Hop[]
    }
  | { ok: false; reason: string; hops: Hop[] }

// GitHub's API and others refuse a request that does not name its client.
// The app's transport: connects to the pinned IP, with the URL's own name for Host, SNI and the certificate check.
export const pinnedFetch: FetchFn = ({ url, ip }) =>
  new Promise((resolve, reject) => {
    const name = url.hostname.replace(/^\[|\]$/g, '')
    const options = { host: ip, port: url.port || undefined, path: `${url.pathname}${url.search}`, servername: isIP(name) ? undefined : name, headers: { host: url.host, 'user-agent': 'flisk-code', 'accept-encoding': 'identity' }, agent: false, signal: AbortSignal.timeout(20_000) }
    const req = (url.protocol === 'https:' ? https : http)(options, (res) => {
      const status = res.statusCode ?? 0
      if (REDIRECT_STATUS.has(status)) res.destroy()
      resolve({ status, location: res.headers.location, contentType: res.headers['content-type'], body: res })
    })
    req.on('error', reject)
    req.end()
  })

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e))

// Reads at most max bytes. Stops pulling from the body at the cap, so the transport can cancel the rest.
async function readCapped(body: AsyncIterable<Uint8Array> | undefined, max: number) {
  const chunks: Uint8Array[] = []
  let bytes = 0
  let truncated = false
  if (!body) return { text: '', bytes: 0, truncated: false }
  for await (const chunk of body) {
    const room = max - bytes
    if (chunk.length > room) {
      chunks.push(chunk.subarray(0, room))
      bytes += room
      truncated = true
      break
    }
    chunks.push(chunk)
    bytes += chunk.length
  }
  return { text: Buffer.concat(chunks).toString('utf8'), bytes, truncated }
}

export async function webFetchTool(raw: string, opts: WebFetchOptions): Promise<WebFetchResult> {
  const maxBytes = opts.maxBytes ?? DEFAULT_MAX_BYTES
  const resolve = opts.resolve ?? systemResolver
  const hops: Hop[] = []
  let current = raw
  for (let redirects = 0; ; redirects++) {
    let pinned: Awaited<ReturnType<typeof pinTarget>>
    try {
      pinned = await pinTarget(current, resolve)
    } catch (e) {
      return { ok: false, reason: msg(e), hops }
    }
    let res: FetchResponse
    try {
      res = await opts.fetch({ url: pinned.url, ip: pinned.ip })
    } catch (e) {
      return { ok: false, reason: `fetch failed: ${msg(e)}`, hops }
    }
    hops.push({ url: pinned.url.href, ip: pinned.ip, status: res.status })

    if (REDIRECT_STATUS.has(res.status)) {
      if (redirects >= MAX_REDIRECTS) return { ok: false, reason: 'too many redirects', hops }
      if (!res.location) return { ok: false, reason: 'redirect without Location', hops }
      try {
        current = new URL(res.location, pinned.url).href
      } catch {
        return { ok: false, reason: 'invalid redirect Location', hops }
      }
      continue
    }

    let body: Awaited<ReturnType<typeof readCapped>>
    try {
      body = await readCapped(res.body, maxBytes)
    } catch (e) {
      return { ok: false, reason: `fetch failed: ${msg(e)}`, hops }
    }
    const text = !opts.raw && isHtml(res.contentType, body.text) ? htmlText(body.text) : body.text
    const start = opts.start ?? 0
    const end = start + PAGE_CHARS
    return {
      ok: true,
      url: pinned.url.href,
      status: res.status,
      contentType: res.contentType ?? null,
      body: text.slice(start, end),
      bytes: body.bytes,
      truncated: body.truncated || end < text.length,
      ...(end < text.length ? { next_start: end } : {}),
      hops,
    }
  }
}
