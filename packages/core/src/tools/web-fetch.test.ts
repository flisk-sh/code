import { expect, test } from 'bun:test'
import { htmlText } from '../html-text'
import { MAX_REDIRECTS, type Resolver } from '../net'
import { type FetchRequest, type FetchResponse, pinnedFetch, webFetchTool } from './web-fetch'

const PUBLIC = '93.184.216.34'

// Counting resolver: answers from a script, one entry per lookup (the last entry repeats).
function scripted(...answers: string[][]): Resolver & { calls: number } {
  const fn = (async () => {
    fn.calls++
    return answers[Math.min(fn.calls - 1, answers.length - 1)]
  }) as Resolver & { calls: number }
  fn.calls = 0
  return fn
}

const chunks = (...parts: string[]): AsyncIterable<Uint8Array> =>
  (async function* () {
    for (const p of parts) yield new TextEncoder().encode(p)
  })()

// Injected transport: records each request and answers from a queue (the last entry repeats).
function transport(...replies: FetchResponse[]) {
  const seen: FetchRequest[] = []
  const fetch = async (req: FetchRequest): Promise<FetchResponse> => {
    seen.push(req)
    return replies[Math.min(seen.length - 1, replies.length - 1)]
  }
  return { fetch, seen }
}

test('fetches a public host through one lookup and the pinned IP', async () => {
  const resolve = scripted([PUBLIC])
  const t = transport({ status: 200, contentType: 'text/plain', body: chunks('hello ', 'world') })
  const r = await webFetchTool('https://example.com/a?x=1', { fetch: t.fetch, resolve })
  expect(r).toMatchObject({ ok: true, status: 200, contentType: 'text/plain', body: 'hello world', bytes: 11, truncated: false })
  expect(resolve.calls).toBe(1)
  expect(t.seen.map((s) => s.ip)).toEqual([PUBLIC])
  expect(t.seen[0].url.hostname).toBe('example.com')
})

test('a rebinding resolver is asked once, so the pinned address stays public', async () => {
  const resolve = scripted([PUBLIC], ['127.0.0.1'])
  const t = transport({ status: 200, body: chunks('ok') })
  const r = await webFetchTool('https://rebind.example/', { fetch: t.fetch, resolve })
  expect(r.ok).toBe(true)
  expect(resolve.calls).toBe(1)
  expect(t.seen.map((s) => s.ip)).toEqual([PUBLIC])
})

test.each([
  ['127.0.0.1'],
  ['169.254.169.254'],
  ['10.0.0.5'],
  ['192.168.1.1'],
  ['::1'],
  ['fe80::1'],
])('denies %s and sends no request', async (ip) => {
  const resolve = scripted([ip])
  const t = transport({ status: 200, body: chunks('secret') })
  const r = await webFetchTool('https://evil.example/', { fetch: t.fetch, resolve })
  expect(r.ok).toBe(false)
  expect(t.seen.length).toBe(0)
})

test('denies a literal denied IP without any lookup', async () => {
  const resolve = scripted([PUBLIC])
  const t = transport({ status: 200, body: chunks('x') })
  const r = await webFetchTool('http://169.254.169.254/latest/meta-data/', { fetch: t.fetch, resolve })
  expect(r.ok).toBe(false)
  expect(resolve.calls).toBe(0)
  expect(t.seen.length).toBe(0)
})

test('a redirect to the metadata address is denied after the first hop', async () => {
  const resolve = scripted([PUBLIC])
  const t = transport({ status: 302, location: 'http://169.254.169.254/latest/' })
  const r = await webFetchTool('https://start.example/', { fetch: t.fetch, resolve })
  expect(r.ok).toBe(false)
  expect(t.seen.length).toBe(1)
  expect(r.hops.length).toBe(1)
})

test('a redirect to another public host is re-resolved and re-pinned', async () => {
  const resolve = scripted(['93.184.216.34'], ['93.184.216.35'])
  const t = transport(
    { status: 301, location: '/next' },
    { status: 200, body: chunks('done') },
  )
  const r = await webFetchTool('https://a.example/start', { fetch: t.fetch, resolve })
  expect(r).toMatchObject({ ok: true, body: 'done', url: 'https://a.example/next' })
  expect(resolve.calls).toBe(2)
  expect(t.seen.map((s) => s.ip)).toEqual(['93.184.216.34', '93.184.216.35'])
  if (!r.ok) return
  expect(r.hops.map((h) => h.status)).toEqual([301, 200])
})

test('a redirect that moves to a host resolving to a denied address fails', async () => {
  const resolve = scripted([PUBLIC], ['10.1.1.1'])
  const t = transport({ status: 307, location: 'https://internal.example/' }, { status: 200, body: chunks('x') })
  const r = await webFetchTool('https://a.example/', { fetch: t.fetch, resolve })
  expect(r.ok).toBe(false)
  expect(t.seen.length).toBe(1)
})

test('stops after MAX_REDIRECTS redirects', async () => {
  const resolve = scripted([PUBLIC])
  const t = transport({ status: 302, location: 'https://loop.example/' })
  const r = await webFetchTool('https://loop.example/', { fetch: t.fetch, resolve })
  expect(r).toMatchObject({ ok: false, reason: 'too many redirects' })
  expect(t.seen.length).toBe(MAX_REDIRECTS + 1)
  expect(resolve.calls).toBe(MAX_REDIRECTS + 1)
})

test('a redirect without a Location fails', async () => {
  const t = transport({ status: 302 })
  const r = await webFetchTool('https://a.example/', { fetch: t.fetch, resolve: scripted([PUBLIC]) })
  expect(r).toMatchObject({ ok: false, reason: 'redirect without Location' })
})

test('rejects bad schemes, credentials and ports before any lookup', async () => {
  const resolve = scripted([PUBLIC])
  const t = transport({ status: 200, body: chunks('x') })
  for (const raw of ['file:///etc/passwd', 'ftp://a.example/', 'https://user:pw@a.example/', 'https://a.example:8443/', 'not a url']) {
    const r = await webFetchTool(raw, { fetch: t.fetch, resolve })
    expect(r.ok).toBe(false)
  }
  expect(resolve.calls).toBe(0)
  expect(t.seen.length).toBe(0)
})

test('stops reading at the byte cap and reports truncation', async () => {
  let pulled = 0
  const body = (async function* () {
    for (const p of ['0123456789', 'abcdefghij', 'KLMNOPQRST']) {
      pulled++
      yield new TextEncoder().encode(p)
    }
  })()
  const t = transport({ status: 200, body })
  const r = await webFetchTool('https://a.example/', { fetch: t.fetch, resolve: scripted([PUBLIC]), maxBytes: 15 })
  expect(r).toMatchObject({ ok: true, body: '0123456789abcde', bytes: 15, truncated: true })
  expect(pulled).toBe(2)
})

test('a body exactly at the cap is not truncated', async () => {
  const t = transport({ status: 200, body: chunks('abcd') })
  const r = await webFetchTool('https://a.example/', { fetch: t.fetch, resolve: scripted([PUBLIC]), maxBytes: 4 })
  expect(r).toMatchObject({ ok: true, body: 'abcd', truncated: false })
})

test('a transport error is reported, not thrown', async () => {
  const r = await webFetchTool('https://a.example/', {
    fetch: async () => {
      throw new Error('socket reset')
    },
    resolve: scripted([PUBLIC]),
  })
  expect(r).toMatchObject({ ok: false, reason: 'fetch failed: socket reset' })
})

test('a body that throws mid-stream is reported, not thrown', async () => {
  const body = (async function* () {
    yield new TextEncoder().encode('ab')
    throw new Error('reset mid-body')
  })()
  const t = transport({ status: 200, body })
  const r = await webFetchTool('https://a.example/', { fetch: t.fetch, resolve: scripted([PUBLIC]) })
  expect(r).toMatchObject({ ok: false, reason: 'fetch failed: reset mid-body' })
  expect(r.hops.length).toBe(1)
})

test('the app transport connects to the pinned IP and keeps the URL host name', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: (q) => new Response(`${q.headers.get('host')} ${q.headers.get('user-agent')} ${new URL(q.url).search}`) })
  const url = new URL(`http://name.invalid:${server.port}/p?x=1`)
  const r = await pinnedFetch({ url, ip: '127.0.0.1' })
  let body = ''
  for await (const c of r.body!) body += Buffer.from(c).toString()
  server.stop(true)
  expect([r.status, body]).toEqual([200, `${url.host} flisk-code ?x=1`])
})

test('an HTML page comes back as its text, in parts, and raw returns the source', async () => {
  const page = `<!doctype html><html><head><title>Prices</title><style>${'.a{color:red}'.repeat(20_000)}</style><script>if (a < b) "</p>"</script></head><body><!-- <p>no</p> --><h1>Plans &amp; prices</h1><ul><li>Free</li><li><a href="/pro" class="x">Pro</a> 3 &lt; 5 &#8364;</li></ul><pre>a\n  b</pre><p>${'word '.repeat(15_000)}</p>END</body></html>`
  const get = (more = {}) => webFetchTool('https://example.com/', { fetch: transport({ status: 200, contentType: 'text/html; charset=utf-8', body: chunks(page) }).fetch, resolve: scripted([PUBLIC]), ...more })
  const first = await get()
  if (!first.ok) throw new Error(first.reason)
  expect(first.body).toStartWith('Prices\n\n# Plans & prices\n\n- Free\n- Pro (/pro) 3 < 5 €\n\na\n  b\n')
  expect(first).toMatchObject({ truncated: true, next_start: 60_000 })
  const rest = await get({ start: first.next_start })
  expect(rest.ok && rest.body.endsWith('END')).toBe(true)
  expect(rest).toMatchObject({ truncated: false })
  expect(await get({ raw: true })).toMatchObject({ body: expect.stringContaining('<style>') })
})

test('HTML text decodes common named entities', () => {
  expect(htmlText('<p>&rarr; &trade; &deg; &pound; &laquo;x&raquo; &eacute;</p>')).toBe('→ ™ ° £ «x» é')
  expect(htmlText('&larr; &uarr; &darr; &harr; &cent; &yen; &lsaquo;x&rsaquo;')).toBe('← ↑ ↓ ↔ ¢ ¥ ‹x›')
})

test('HTML text distinguishes entity names by case and leaves unknown names alone', () => {
  expect(htmlText('&Eacute; &eacute; &Ntilde; &ntilde; &rArr; &rarr;')).toBe('É é Ñ ñ ⇒ →')
  expect(htmlText('&unknown; &EACUTE;')).toBe('&unknown; &EACUTE;')
  expect(htmlText('&valueOf; &toString;')).toBe('&valueOf; &toString;')
  expect(htmlText('&amp; &LT; &copy; &euro; &#233; &#x2192;')).toBe('& < © € é →')
})

test('HTML images retain nonempty alt text and omit the source', () => {
  expect(htmlText('<img src="https://a.b/c.png" alt="Architecture diagram">')).toBe('[image: Architecture diagram]')
  expect(htmlText("<a href='/map'><img ALT='A &amp; B'></a>")).toBe('[image: A & B] (/map)')
  expect(htmlText('<img alt=Map>')).toBe('[image: Map]')
  expect(htmlText('a<img alt=""><img alt="  "><img src="logo.png"><img data-alt="unused">b')).toBe('ab')
})

test('alt inside a quoted title is not an image description', () => {
  expect(htmlText('<img title="Use alt=wrong here">')).toBe('')
})

test('a real alt after a quoted title supplies the image description', () => {
  expect(htmlText('<img title="Use alt=wrong here" alt="Correct">')).toBe('[image: Correct]')
  expect(htmlText(`<img title='Use alt="wrong" here' loading=lazy ALT = 'A &amp; B'>`)).toBe('[image: A & B]')
})

test('image descriptions stay within the attribute scan limit', () => {
  expect(htmlText(`<img title="${'x'.repeat(2000)}" alt="too late">`)).toBe('')
})

test('details separate the summary, contents and surrounding text', () => {
  expect(htmlText('Before<details><summary>More</summary>text</details>After')).toBe('Before\n\nMore\ntext\nAfter')
})

test('a hostile page is read in linear time', async () => {
  const at = Date.now()
  for (const bit of ['<script', '<!--', '<a href="', '<', '&#x', '<script>x']) htmlText(bit.repeat(200_000))
  expect(Date.now() - at).toBeLessThan(3000)
})
