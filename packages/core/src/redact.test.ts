import { expect, test } from 'bun:test'
import { maskOwnLinks, redact } from './redact'

const GHP = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8'
const PAT = 'github_pat_' + 'B'.repeat(40)
const AKIA = 'AKIA' + 'ABCDEFGHIJKLMNOP'
const FI = 'fi-' + 'x'.repeat(24)
const PEM = '-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----'

test('masks each known token shape to the marker', () => {
  for (const s of [GHP, PAT, AKIA, FI]) {
    expect(redact(`token=${s} end`)).toBe('token=[redacted] end')
  }
})

test('masks a token glued to other characters without boundary checks', () => {
  expect(redact(`x${GHP}-y`)).toBe('x[redacted]-y')
  expect(redact(`(${AKIA}),`)).toBe('([redacted]),')
})

test('masks complete and truncated PEM private key blocks', () => {
  expect(redact(`before\n${PEM}\nafter`)).toBe('before\n[redacted]\nafter')
  expect(redact('head\n-----BEGIN OPENSSH PRIVATE KEY-----\nabc def')).toBe('head\n[redacted]')
})

test('masks bearer tokens and keeps the scheme word', () => {
  expect(redact('Authorization: Bearer abc.def-ghi_123=')).toBe('Authorization: Bearer [redacted]')
  expect(redact('authorization: bearer abcdefgh12345678')).toBe('authorization: bearer [redacted]')
})

test('masks exact known keys everywhere and leaves other text alone', () => {
  expect(redact('key sk-local-12345678 and sk-local-12345678', ['sk-local-12345678'])).toBe(
    'key [redacted] and [redacted]',
  )
  expect(redact('nothing here', [])).toBe('nothing here')
  expect(redact('plain fi-short text')).toBe('plain fi-short text')
})

test('treats known keys as literal text, not patterns', () => {
  expect(redact('a.b*c', ['a.b*c'])).toBe('[redacted]')
  expect(redact('aXbbc', ['a.b*c'])).toBe('aXbbc')
})

test('masks the longer of two overlapping known keys whole', () => {
  expect(redact('abcdef', ['abc', 'abcdef'])).toBe('[redacted]')
})

test('masks repeated occurrences of the same token', () => {
  expect(redact(`${GHP} ${GHP} ${GHP}`)).toBe('[redacted] [redacted] [redacted]')
})

test('keeps unicode text byte-identical around secrets', () => {
  expect(redact(`naïve 🔑 ${GHP} 日本語`)).toBe('naïve 🔑 [redacted] 日本語')
  expect(redact('ключ пароль-123 здесь', ['пароль-123'])).toBe('ключ [redacted] здесь')
})

test('is idempotent on ordinary, adversarial and boundary inputs', () => {
  const inputs: Array<[string, string[]]> = [
    [`${GHP} ${PAT} ${AKIA} ${FI} ${PEM}`, []],
    [`Bearer ${GHP} and key-secret-99`, ['key-secret-99']],
    ['x' + GHP, []],
    // The key "x[" only appears once the first secret is replaced by the marker.
    [`x${AKIA}`, ['x[']],
    ['plain text with no secrets', ['nope-nope-nope']],
  ]
  for (const [text, keys] of inputs) {
    const once = redact(text, keys)
    expect(redact(once, keys)).toBe(once)
  }
})

test('rejects keys that would match the marker or are empty', () => {
  expect(() => redact('text', ['red'])).toThrow()
  expect(() => redact('text', ['[redacted]'])).toThrow()
  expect(() => redact('text', [''])).toThrow()
})

test('does not match near-miss shapes', () => {
  const nearMisses = ['AKIA' + 'ABCDEFGHIJKLMNO', 'ghp_' + 'a'.repeat(19), 'github_pat_' + 'b'.repeat(19)]
  for (const s of nearMisses) expect(redact(s)).toBe(s)
})

test('does not join a token split across whitespace (documented residual)', () => {
  const split = 'ghp_' + 'a'.repeat(10) + '\n' + 'a'.repeat(10)
  expect(redact(split)).toBe(split)
})

test('masks more token shapes, and leaves typed assignments alone without guessing', () => {
  const found = ['gho_' + 'a'.repeat(36), 'AIza' + 'b'.repeat(35), 'xoxb-1234567890-abcdef', `eyJ${'a'.repeat(12)}.eyJ${'b'.repeat(12)}.${'c'.repeat(20)}`]
  for (const s of found) expect(redact(`got ${s}.`, [], { guess: false })).toBe('got [redacted].')
  expect(redact('postgres://app:hunter2pw@db:5432/x')).toBe('postgres://app:[redacted]@db:5432/x')
  const code = 'token: string; and password: validatePassword(input)'
  expect(redact(code, [], { guess: false })).toBe(code)
})

test('masks Flisk Code own links, typed or printed, and leaves other links alone', () => {
  const secret = 'a1'.repeat(24)
  for (const link of ['http://127.0.0.1:56651/#', 'http://localhost:7777/astryx.html#', 'http://127.0.0.1:56650/#']) {
    expect(maskOwnLinks(`open ${link}${secret} now`)).toBe(`open ${link}[redacted] now`)
    expect(redact(link + secret, [], { guess: false })).toBe(`${link}[redacted]`)
  }
  const other = `https://github.com/a/b/blob/${secret}#L1 http://127.0.0.1:3000/docs#install`
  expect(maskOwnLinks(other)).toBe(other)
})

test('masks Stripe restricted, Azure, SendGrid, GitLab and Hugging Face tokens and Basic auth (issue 294)', () => {
  // Joined here, so that no whole token shape stands in the repository.
  const tail = 'abcdefghijklmnopqrstuv'
  for (const s of [`rk_${'live'}_51H8${tail}`, `SG${'.'}${tail}.${tail}0123456789`, `glpat${'-'}${tail}`, `hf${'_'}${tail}ABCDEFGH`]) expect(redact(`x ${s} y`)).toBe('x [redacted] y')
  expect(redact(`AccountName=a;AccountKey=${tail}0123456789+/==;EndpointSuffix=b`)).toBe('AccountName=a;AccountKey=[redacted];EndpointSuffix=b')
  expect(redact('Authorization: Basic dXNlcjpwYXNzd29yZDEyMzQ1Ng==')).toBe('Authorization: Basic [redacted]')
  expect(redact('Basic understanding of hf_models')).toBe('Basic understanding of hf_models')
})
