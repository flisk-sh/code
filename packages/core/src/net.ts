// web_fetch SSRF guard (ADR-113). Pure checks plus one resolve-then-pin helper.
// Fail closed: anything unparseable or unknown is denied.
import { isIP } from 'node:net'
import { lookup } from 'node:dns/promises'

export const MAX_REDIRECTS = 5

export type Resolver = (host: string) => Promise<string[]>
export interface Pinned { url: URL; ip: string }

// Real DNS. Tests inject their own resolver instead.
export const systemResolver: Resolver = async (host) =>
  (await lookup(host, { all: true, verbatim: true })).map((a) => a.address)

// Scheme must be http or https, no credentials, port must be the scheme default.
// WHATWG URL drops default ports, so any non-empty url.port is non-default.
export function checkUrl(raw: string): URL {
  let url: URL
  try { url = new URL(raw) } catch { throw new Error('invalid URL') }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`scheme not allowed: ${url.protocol}`)
  if (url.username || url.password) throw new Error('credentials in URL not allowed')
  if (url.port !== '') throw new Error(`port not allowed: ${url.port}`)
  if (!url.hostname) throw new Error('missing host')
  return url
}

// ---- IPv4 ----

// First address of each denied range as four octets, and the prefix length.
const V4_DENIED: Array<[[number, number, number, number], number]> = [
  [[0, 0, 0, 0], 8], // this network, includes 0.0.0.0
  [[10, 0, 0, 0], 8], // RFC1918
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local, cloud metadata
  [[172, 16, 0, 0], 12], // RFC1918
  [[192, 168, 0, 0], 16], // RFC1918
  [[100, 64, 0, 0], 10], // CGNAT
  [[224, 0, 0, 0], 4], // multicast
]

function v4ToInt(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return null
  return parts.reduce((acc, p) => acc * 256 + Number(p), 0)
}

function deniedInt(n: number): boolean {
  return V4_DENIED.some(([octets, bits]) => {
    const b = octets.reduce((acc, o) => acc * 256 + o, 0)
    return n >>> (32 - bits) === b >>> (32 - bits)
  })
}

// ---- IPv6 ----

// Expand to eight 16-bit groups, handling '::' and a dotted IPv4 tail. Null if malformed.
function v6Groups(ip: string): number[] | null {
  let s = ip.split('%')[0].toLowerCase()
  if (s.includes('.')) {
    const cut = s.lastIndexOf(':') + 1
    const v4 = v4ToInt(s.slice(cut))
    if (v4 === null) return null
    s = `${s.slice(0, cut)}${(v4 >>> 16).toString(16)}:${(v4 & 0xffff).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const parse = (h: string) => (h === '' ? [] : h.split(':'))
  const head = parse(halves[0])
  const tail = halves.length === 2 ? parse(halves[1]) : []
  const compressed = halves.length === 2
  const fill = 8 - head.length - tail.length
  if (compressed ? fill < 1 : fill !== 0) return null
  const groups = [...head, ...(compressed ? Array(fill).fill('0') : []), ...tail]
  if (!groups.every((g) => /^[0-9a-f]{1,4}$/.test(g))) return null
  return groups.map((g) => Number.parseInt(g, 16))
}

function deniedV6(ip: string): boolean {
  const g = v6Groups(ip)
  if (!g) return true
  const low32 = g[6] * 65536 + g[7]
  const zeroHigh = g.slice(0, 5).every((x) => x === 0)
  // ::, ::1, ::a.b.c.d (compatible) and ::ffff:a.b.c.d (mapped): judge the embedded IPv4.
  if (zeroHigh && (g[5] === 0 || g[5] === 0xffff)) return deniedInt(low32)
  // 64:ff9b::/96 NAT64: judge the embedded IPv4.
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return deniedInt(low32)
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((g[0] & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (g[0] === 0x2001 && g[1] === 0xdb8) return true // 2001:db8::/32 documentation
  return false
}

// True for any address that web_fetch must never connect to. Unknown input is denied.
export function isDeniedIp(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '')
  const kind = isIP(bare)
  if (kind === 4) return deniedInt(v4ToInt(bare) ?? -1)
  if (kind === 6) return deniedV6(bare)
  return true
}

// Resolve once, deny if any answer is denied, pin the first address. IP literals skip DNS.
export async function pinTarget(raw: string, resolve: Resolver = systemResolver): Promise<Pinned> {
  const url = checkUrl(raw)
  const host = url.hostname.replace(/^\[|\]$/g, '')
  const addrs = isIP(host) ? [host] : await resolve(host)
  if (addrs.length === 0) throw new Error('no address for host')
  const denied = addrs.find((a) => isDeniedIp(a))
  if (denied !== undefined) throw new Error(`denied target address: ${denied}`)
  return { url, ip: addrs[0] }
}
