import { expect, test } from 'bun:test'
import { checkUrl, isDeniedIp, MAX_REDIRECTS, pinTarget, type Resolver } from './net'

// Resolver that returns one canned answer per call and counts lookups.
function scripted(...answers: string[][]): Resolver & { calls: number } {
  const fn = (async () => {
    fn.calls++
    return answers[Math.min(fn.calls - 1, answers.length - 1)]
  }) as Resolver & { calls: number }
  fn.calls = 0
  return fn
}

test.each([
  ['0.0.0.0', true],
  ['10.1.2.3', true],
  ['127.0.0.1', true],
  ['127.255.255.254', true],
  ['169.254.169.254', true],
  ['172.16.0.1', true],
  ['172.31.255.255', true],
  ['172.32.0.1', false],
  ['172.15.255.255', false],
  ['192.168.1.1', true],
  ['100.64.0.1', true],
  ['100.127.255.255', true],
  ['100.128.0.1', false],
  ['224.0.0.1', true],
  ['239.255.255.255', true],
  ...['192.0.0.1', '198.18.0.1', '198.19.255.255', '192.88.99.1', '192.0.2.1', '198.51.100.7', '203.0.113.1', '240.0.0.1', '255.255.255.255'].map((ip): [string, boolean] => [ip, true]),
  ['198.20.0.1', false],
  ['192.0.1.1', false],
  ['8.8.8.8', false],
  ['1.1.1.1', false],
  ['93.184.216.34', false],
  ['11.0.0.1', false],
])('IPv4 %s denied=%p', (ip, denied) => {
  expect(isDeniedIp(ip)).toBe(denied)
})

test.each([
  ['::', true],
  ['::1', true],
  ['0:0:0:0:0:0:0:1', true],
  ['fe80::1', true],
  ['FE80::1', true],
  ['febf::1', true],
  ['fec0::1', true], // site-local
  ['fc00::1', true],
  ['fd12:3456::1', true],
  ['fe00::1', true], // no public unicast
  ['ff02::1', true],
  ['2001:db8::1', true],
  ['2606:4700:4700::1111', false],
  ['2001:4860:4860::8888', false],
  ['2a00:1450:4001::1', false],
  ['2002:a9fe:a9fe::1', true], // 6to4 around the metadata address
  ['2001:0:4136:e378:8000:63bf:3fff:fdd2', true], // Teredo
  ['64:ff9b:1::7f00:1', true], // local-use NAT64
  ['3fff::1', true],
  ['::ffff:127.0.0.1', true],
  ['::ffff:7f00:1', true],
  ['::ffff:10.0.0.5', true],
  ['::ffff:169.254.169.254', true],
  ['::ffff:a9fe:a9fe', true],
  ['::ffff:8.8.8.8', false],
  ['::8.8.8.8', true], // compatible form, no longer in use
  ['::127.0.0.1', true],
  ['64:ff9b::7f00:1', true], // NAT64 embedding loopback
  ['64:ff9b::808:808', false],
  ['fe80::1%en0', true], // zone id ignored
  ['[::1]', true], // brackets tolerated
])('IPv6 %s denied=%p', (ip, denied) => {
  expect(isDeniedIp(ip)).toBe(denied)
})

test.each(['not-an-ip', '', '999.1.1.1', '1.2.3', '::g', '1:2:3:4:5:6:7:8:9', '1::2::3'])(
  'malformed %p fails closed',
  (ip) => {
    expect(isDeniedIp(ip)).toBe(true)
  },
)

test('checkUrl accepts plain http and https', () => {
  expect(checkUrl('https://example.com/a?b=1').hostname).toBe('example.com')
  expect(checkUrl('http://example.com').protocol).toBe('http:')
  expect(checkUrl('https://example.com:443/').port).toBe('') // default port is fine
})

test.each([
  'file:///etc/passwd',
  'ftp://example.com/',
  'gopher://example.com/',
  'javascript:alert(1)',
  'https://user:pw@example.com/',
  'https://user@example.com/',
  'https://example.com:8443/',
  'http://example.com:8080/',
  'https://example.com:80/',
  'not a url',
])('checkUrl rejects %p', (raw) => {
  expect(() => checkUrl(raw)).toThrow()
})

test('pinTarget pins the resolved public IP and looks up once', async () => {
  const resolve = scripted(['93.184.216.34'])
  const pinned = await pinTarget('https://example.com/x', resolve)
  expect(pinned.ip).toBe('93.184.216.34')
  expect(pinned.url.hostname).toBe('example.com')
  expect(resolve.calls).toBe(1)
})

test('DNS rebinding: public answer first, loopback second, exactly one lookup and pinned public', async () => {
  // A second lookup would return 127.0.0.1. Only one lookup happens, so the pin stays public.
  const resolve = scripted(['93.184.216.34'], ['127.0.0.1'])
  const pinned = await pinTarget('https://rebind.example/', resolve)
  expect(resolve.calls).toBe(1)
  expect(pinned.ip).toBe('93.184.216.34')
})

test('rebinding answer that mixes public and loopback in one lookup is denied', async () => {
  const resolve = scripted(['93.184.216.34', '127.0.0.1'])
  await expect(pinTarget('https://rebind.example/', resolve)).rejects.toThrow('denied target address: 127.0.0.1')
  expect(resolve.calls).toBe(1)
})

test.each([
  [['127.0.0.1']],
  [['169.254.169.254']],
  [['10.0.0.7']],
  [['::1']],
  [['fd00::5']],
  [['::ffff:127.0.0.1']],
  [['0.0.0.0']],
  [[]],
])('pinTarget denies resolver answer %p without connecting', async (answer) => {
  await expect(pinTarget('https://example.com/', scripted(answer))).rejects.toThrow()
})

test('redirect hop to the metadata address is denied when re-pinned', async () => {
  // A redirect's Location is pinned again as a new hop. The hop to 169.254.169.254 fails the whole fetch.
  const hop1 = await pinTarget('https://example.com/start', scripted(['93.184.216.34']))
  expect(hop1.ip).toBe('93.184.216.34')
  const location = 'http://169.254.169.254/latest/meta-data/'
  await expect(pinTarget(new URL(location, hop1.url).href, scripted(['169.254.169.254']))).rejects.toThrow(
    'denied target address',
  )
})

test('IP literals skip DNS and are checked directly', async () => {
  const resolve = scripted(['8.8.8.8'])
  await expect(pinTarget('http://127.0.0.1/', resolve)).rejects.toThrow('denied target address')
  await expect(pinTarget('http://[::1]/', resolve)).rejects.toThrow('denied target address')
  await expect(pinTarget('http://[::ffff:169.254.169.254]/', resolve)).rejects.toThrow('denied target address')
  expect(resolve.calls).toBe(0)
  expect((await pinTarget('http://[2606:4700:4700::1111]/', resolve)).ip).toBe('2606:4700:4700::1111')
  expect(resolve.calls).toBe(0)
})

test('URL normalisation of hostile hosts is checked after parsing', async () => {
  // WHATWG parsing turns 0x7f.1 into 127.0.0.1 and dotted or hex forms into one IPv4 address.
  await expect(pinTarget('http://0x7f.1/', scripted(['8.8.8.8']))).rejects.toThrow('denied target address')
  await expect(pinTarget('http://2130706433/', scripted(['8.8.8.8']))).rejects.toThrow('denied target address')
})

test('no-address answer is rejected', async () => {
  await expect(pinTarget('https://example.com/', scripted([]))).rejects.toThrow('no address')
})

test('redirect cap is 5 hops', () => {
  expect(MAX_REDIRECTS).toBe(5)
})
