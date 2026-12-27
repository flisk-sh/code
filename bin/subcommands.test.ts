import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { USAGE } from './args'
import { EXIT, SUBCOMMAND_USAGE, dispatch, readVersion } from './subcommands'

describe('dispatch default and start', () => {
  test('empty argv starts the launcher with no args', () => {
    expect(dispatch([])).toEqual({ kind: 'start', argv: [] })
  })
  test('a leading flag keeps the old start behaviour', () => {
    expect(dispatch(['--port', '7777', '--open'])).toEqual({ kind: 'start', argv: ['--port', '7777', '--open'] })
  })
  test('explicit start passes the rest through', () => {
    expect(dispatch(['start', '--port=8080'])).toEqual({ kind: 'start', argv: ['--port=8080'] })
  })
  test('bare start has no args', () => {
    expect(dispatch(['start'])).toEqual({ kind: 'start', argv: [] })
  })
  test('--help with no command reaches the start parser', () => {
    expect(dispatch(['--help'])).toEqual({ kind: 'start', argv: ['--help'] })
  })
})

describe('dispatch doctor', () => {
  test('doctor with no args', () => {
    expect(dispatch(['doctor'])).toEqual({ kind: 'doctor', argv: [] })
  })
  test('doctor passes --port through to its parser', () => {
    expect(dispatch(['doctor', '--port', '9000'])).toEqual({ kind: 'doctor', argv: ['--port', '9000'] })
  })
})

describe('dispatch version', () => {
  test('version word', () => {
    expect(dispatch(['version'])).toEqual({ kind: 'version' })
  })
  test('--version and -v alias version when alone', () => {
    expect(dispatch(['--version'])).toEqual({ kind: 'version' })
    expect(dispatch(['-v'])).toEqual({ kind: 'version' })
  })
  test('version with extra arguments is a usage error', () => {
    const r = dispatch(['version', 'now'])
    expect(r.kind).toBe('usage')
    if (r.kind === 'usage') expect(r.error).toContain('version takes no arguments')
  })
})

describe('dispatch unknown words', () => {
  test('unknown command word is a usage error naming it', () => {
    expect(dispatch(['serve'])).toEqual({ kind: 'usage', error: 'unknown command: serve' })
  })
  test('command words are case sensitive', () => {
    expect(dispatch(['Doctor']).kind).toBe('usage')
  })
})

describe('nearby command hints', () => {
  test.each([
    ['docter', 'doctor'], ['verison', 'version'], ['hep', 'help'], ['sttart', 'start'],
  ])('suggests a nearby command for %s', (word, command) => {
    expect(dispatch([word])).toEqual({ kind: 'usage', error: `unknown command: ${word}. Did you mean ${command}?` })
  })
  test('preserves distant unknown commands and paths', () => {
    expect(dispatch(['serve'])).toEqual({ kind: 'usage', error: 'unknown command: serve' })
    expect(dispatch(['doc'])).toEqual({ kind: 'usage', error: 'unknown command: doc' })
    expect(dispatch(['docter'], () => true)).toEqual({ kind: 'start', argv: ['docter'] })
    expect(dispatch(['./docter'])).toEqual({ kind: 'start', argv: ['./docter'] })
  })
})

describe('exit codes', () => {
  test('ok is 0, check failure is 1, usage is 2', () => {
    expect(EXIT).toEqual({ ok: 0, fail: 1, usage: 2 })
  })
})

describe('readVersion', () => {
  const fake = (text: string) => (path: string) => {
    expect(path).toBe('/repo/package.json')
    return text
  }

  test('reads the version field through the injected reader', () => {
    expect(readVersion(fake('{"name":"x","version":"1.2.3"}'), '/repo/package.json')).toEqual({
      ok: true,
      version: '1.2.3',
    })
  })
  test('unreadable file is an error, not a throw', () => {
    const r = readVersion(() => {
      throw new Error('ENOENT')
    }, '/repo/package.json')
    expect(r).toEqual({ ok: false, error: 'cannot read version from /repo/package.json' })
  })
  test('invalid JSON is an error', () => {
    expect(readVersion(fake('{not json'), '/repo/package.json').ok).toBe(false)
  })
  test('missing version field is an error that names the fix', () => {
    expect(readVersion(fake('{"name":"x"}'), '/repo/package.json')).toEqual({
      ok: false,
      error: 'no version field in /repo/package.json; add "version" to the root package.json',
    })
  })
  test('empty or non-string version is an error', () => {
    expect(readVersion(fake('{"version":""}'), '/repo/package.json').ok).toBe(false)
    expect(readVersion(fake('{"version":2}'), '/repo/package.json').ok).toBe(false)
  })
  test('JSON null or a bare number is an error, not a crash', () => {
    expect(readVersion(fake('null'), '/repo/package.json').ok).toBe(false)
    expect(readVersion(fake('5'), '/repo/package.json').ok).toBe(false)
  })
})

describe('the version this repo reports', () => {
  test('the root package.json carries a semver the launcher can print', () => {
    const pkgPath = fileURLToPath(new URL('../package.json', import.meta.url))
    const r = readVersion((p) => readFileSync(p, 'utf8'), pkgPath)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.version).toMatch(/^\d+\.\d+\.\d+(?:[-+].+)?$/)
  })
})

describe('dispatch start with dir and new flags', () => {
  test('dir, --no-open, --base-url and --model pass through to start', () => {
    const argv = ['proj', '--no-open', '--base-url', 'http://localhost:1', '--model', 'm']
    expect(dispatch(['start', ...argv])).toEqual({ kind: 'start', argv })
  })
})

describe('dispatch path-like first argument', () => {
  test('dot, slash and tilde starts dispatch as start with the argv kept', () => {
    for (const p of ['./proj', '../proj', '.hidden', '/abs/dir', '~/proj', '~']) {
      expect(dispatch([p, '--port', '0'])).toEqual({ kind: 'start', argv: [p, '--port', '0'] })
    }
  })
  test('an existing directory dispatches as start, but never shadows a command', () => {
    const isDir = () => true
    expect(dispatch(['proj', '--no-open'], isDir)).toEqual({ kind: 'start', argv: ['proj', '--no-open'] })
    expect(dispatch(['doctor'], isDir).kind).toBe('doctor')
  })
  test('a plain word that is not a directory still errors', () => {
    expect(dispatch(['proj'], () => false)).toEqual({ kind: 'usage', error: 'unknown command: proj' })
  })
})

describe('help command and unified usage (#110)', () => {
  test('help dispatches to help', () => {
    expect(dispatch(['help'])).toEqual({ kind: 'help' })
  })
  test('help with extra arguments is a usage error naming the first argument', () => {
    expect(dispatch(['help', 'extra'])).toEqual({ kind: 'usage', error: 'help takes no arguments, got: extra' })
    expect(dispatch(['help', '--extra', 'another'])).toEqual({ kind: 'usage', error: 'help takes no arguments, got: --extra' })
  })
  test('USAGE lists every subcommand and shares the usage header with SUBCOMMAND_USAGE', () => {
    expect(USAGE.split('\n')[0]).toBe(SUBCOMMAND_USAGE.split('\n')[0])
    for (const cmd of ['start', 'doctor', 'version', 'help']) {
      expect(USAGE).toContain(cmd)
    }
  })
})
