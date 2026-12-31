import { describe, expect, test } from 'bun:test'
import { checkBaseUrl, expandHome, openNotice, parseArgs, parseLaunchArgs, USAGE } from './args'
import { dispatch } from './subcommands'

const ok = (argv: string[]) => {
  const r = parseArgs(argv)
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`)
  return r.args
}
const fail = (argv: string[]) => {
  const r = parseArgs(argv)
  if (r.ok) throw new Error('expected an error')
  return r.error
}

describe('parseArgs defaults', () => {
  test('empty argv gives port 0, no open, no help', () => {
    expect(ok([])).toEqual({ port: 0, open: false, help: false })
  })
})

describe('parseArgs --port', () => {
  test('space form', () => expect(ok(['--port', '7777']).port).toBe(7777))
  test('equals form', () => expect(ok(['--port=8080']).port).toBe(8080))
  test('0 means OS-chosen per-launch port', () => expect(ok(['--port', '0']).port).toBe(0))
  test('65535 is the upper bound', () => expect(ok(['--port=65535']).port).toBe(65535))
  test('last --port wins', () => expect(ok(['--port', '1', '--port', '2']).port).toBe(2))
  test('rejects 65536', () => expect(fail(['--port', '65536'])).toContain('invalid port'))
  test('rejects negative', () => expect(fail(['--port=-1'])).toContain('invalid port'))
  test('rejects non-numeric', () => expect(fail(['--port', 'abc'])).toContain('invalid port'))
  test('rejects decimals and exponent forms', () => {
    expect(fail(['--port', '80.5'])).toContain('invalid port')
    expect(fail(['--port', '1e3'])).toContain('invalid port')
  })
  test('rejects leading zeros and whitespace', () => {
    expect(fail(['--port', '0080'])).toContain('invalid port')
    expect(fail(['--port', ' 80'])).toContain('invalid port')
  })
  test('rejects six digits', () => expect(fail(['--port', '100000'])).toContain('invalid port'))
  test('missing value at end is an error', () => expect(fail(['--port'])).toBe('--port needs a value'))
  test('empty equals value is an error', () => expect(fail(['--port='])).toBe('--port needs a value'))
  test('next token that is a flag is not a value', () => {
    expect(fail(['--port', '--open'])).toBe('--port needs a value')
  })
})

describe('parseArgs --open and --help', () => {
  test('--open turns browser opening on', () => expect(ok(['--open']).open).toBe(true))
  test('browser is not opened without the flag', () => expect(ok(['--port', '0']).open).toBe(false))
  test('--help sets help', () => expect(ok(['--help']).help).toBe(true))
  test('-h is an alias for --help', () => expect(ok(['-h']).help).toBe(true))
  test('flags combine in any order', () => {
    expect(ok(['--open', '--port=9000', '-h'])).toEqual({ port: 9000, open: true, help: true })
  })
})

describe('parseArgs rejects unknown input', () => {
  test('unknown flag', () => expect(fail(['--verbose'])).toBe('unexpected argument: --verbose'))
  test('stray positional word', () => expect(fail(['serve'])).toBe('unexpected argument: serve'))
  test('a token in argv is rejected, not silently accepted', () => {
    expect(fail(['--token', 'abc'])).toBe('unexpected argument: --token')
  })
  test('--port=0 style with extra text is not a number', () => {
    expect(fail(['--port=0x10'])).toContain('invalid port')
  })
})

describe('USAGE', () => {
  test('documents every supported flag', () => {
    for (const flag of ['--port', '--open', '--help']) expect(USAGE).toContain(flag)
  })
})

const launch = (argv: string[], defaultOpen = true, env: Record<string, string | undefined> = {}) =>
  parseLaunchArgs(argv, { defaultOpen, env })
const launchOk = (argv: string[], defaultOpen = true, env: Record<string, string | undefined> = {}) => {
  const r = launch(argv, defaultOpen, env)
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`)
  return r.args
}
const launchFail = (argv: string[], env: Record<string, string | undefined> = {}) => {
  const r = launch(argv, true, env)
  if (r.ok) throw new Error('expected an error')
  return r.error
}

describe('parseLaunchArgs defaults', () => {
  test('no args: current directory, platform default for open, no overrides', () => {
    expect(launchOk([])).toEqual({ port: 0, open: true, help: false, dir: null, baseUrl: null, model: null, keyFile: null, aiLogin: null, terminal: false, agentApi: false, mcp: null })
    expect(launchOk([], false).open).toBe(false)
  })
  test('--no-open disables the default, --open re-enables it, last one wins', () => {
    expect(launchOk(['--no-open']).open).toBe(false)
    expect(launchOk(['--no-open', '--open'], false).open).toBe(true)
    expect(launchOk(['--open', '--no-open']).open).toBe(false)
  })
  test('--open and --no-open take no value', () => {
    expect(launchFail(['--no-open=yes'])).toBe('--no-open takes no value')
  })
})

describe('parseLaunchArgs project directory', () => {
  test('one positional folder becomes dir, as typed', () => {
    expect(launchOk(['./proj']).dir).toBe('./proj')
    expect(launchOk(['--no-open', '/abs/dir']).dir).toBe('/abs/dir')
  })
  test('a second positional is rejected', () => {
    expect(launchFail(['a', 'b'])).toBe('unexpected argument: b')
  })
  test('an empty folder argument is rejected', () => {
    expect(launchFail([''])).toBe('project directory is empty')
  })
  test('unknown flags are still rejected', () => {
    expect(launchFail(['--token', 'x'])).toBe('unexpected argument: --token')
  })
  test('launcher folder paths dispatch to start, bare words stay unknown commands', () => {
    expect(dispatch(['./proj', '--no-open'])).toEqual({ kind: 'start', argv: ['./proj', '--no-open'] })
    expect(dispatch(['/abs/dir'])).toEqual({ kind: 'start', argv: ['/abs/dir'] })
    expect(dispatch(['..'])).toEqual({ kind: 'start', argv: ['..'] })
    expect(dispatch(['proj']).kind).toBe('usage')
  })
})

describe('parseLaunchArgs --model', () => {
  test('accepts a plain model id', () => {
    expect(launchOk(['--model', 'flisk-wolf-chat']).model).toBe('flisk-wolf-chat')
    expect(launchOk(['--model=org/model:1.2']).model).toBe('org/model:1.2')
  })
  test('rejects a missing value and an id with spaces or quotes', () => {
    expect(launchFail(['--model'])).toBe('--model needs a value')
    expect(launchFail(['--model', '--no-open'])).toBe('--model needs a value')
    expect(launchFail(['--model', 'a b'])).toBe('invalid model: a b')
  })
})

describe('parseLaunchArgs --base-url and FLISK_INFERENCE_URL', () => {
  test('flag wins over the env var, env is used when no flag', () => {
    const env = { FLISK_INFERENCE_URL: 'https://env.example.com' }
    expect(launchOk([], true, env).baseUrl).toBe('https://env.example.com')
    expect(launchOk(['--base-url', 'https://flag.example.com/v1/'], true, env).baseUrl).toBe('https://flag.example.com/v1')
  })
  test('neither set gives null, so the server default applies', () => {
    expect(launchOk([], true, { FLISK_INFERENCE_URL: undefined }).baseUrl).toBeNull()
  })
  test('plain http is refused for a remote host, allowed on loopback', () => {
    expect(launchFail(['--base-url', 'http://example.com'])).toContain('use https')
    expect(launchOk(['--base-url', 'http://localhost:8080']).baseUrl).toBe('http://localhost:8080')
    expect(launchOk(['--base-url=http://127.0.0.1:9000']).baseUrl).toBe('http://127.0.0.1:9000')
  })
  test('credentials, query and fragment are refused, and the value is not echoed', () => {
    const r = launchFail(['--base-url', 'https://user:secret@example.com'])
    expect(r).toContain('no credentials')
    expect(r).not.toContain('secret')
    expect(launchFail(['--base-url', 'https://example.com/?key=1'])).toContain('no credentials')
  })
  test('a bad env value names the env var and does not echo the value', () => {
    const r = launchFail([], { FLISK_INFERENCE_URL: 'https://u:p@x.com' })
    expect(r).toContain('from FLISK_INFERENCE_URL')
    expect(r).not.toContain('u:p')
  })
  test('checkBaseUrl rejects non-URLs and other schemes', () => {
    expect(checkBaseUrl('not a url').ok).toBe(false)
    expect(checkBaseUrl('ftp://example.com').ok).toBe(false)
    expect(checkBaseUrl('https://example.com/api').ok).toBe(true)
  })
})

describe('parseLaunchArgs port and help', () => {
  test('--port uses the same rules as parseArgs', () => {
    expect(launchOk(['--port', '7777']).port).toBe(7777)
    expect(launchFail(['--port=65536'])).toContain('invalid port')
    expect(launchFail(['--port'])).toBe('--port needs a value')
  })
  test('-h and --help set help', () => {
    expect(launchOk(['-h']).help).toBe(true)
  })
})

describe('doctor keeps the strict parser', () => {
  test('parseArgs still rejects a folder and the launch-only flags', () => {
    expect(fail(['./proj'])).toBe('unexpected argument: ./proj')
    expect(fail(['--no-open'])).toBe('unexpected argument: --no-open')
    expect(fail(['--model', 'x'])).toBe('unexpected argument: --model')
  })
})

describe('USAGE documents the launch flags', () => {
  test('lists the new flags and the folder argument', () => {
    for (const flag of ['--no-open', '--base-url', '--model', 'dir']) expect(USAGE).toContain(flag)
  })
})

describe('path-first launch argv', () => {
  test('dispatch passes a path-first argv to parseLaunchArgs with the dir set', () => {
    const d = dispatch(['./proj', '--no-open'])
    expect(d.kind).toBe('start')
    const r = parseLaunchArgs(d.kind === 'start' ? d.argv : [], { defaultOpen: true })
    expect(r.ok && r.args.dir).toBe('./proj')
  })
})

describe('--key-file and FLISK_KEY_FILE', () => {
  test('flag wins over env; env alone works; a value is required', () => {
    expect(launchOk(['--key-file', '~/k'], true, { FLISK_KEY_FILE: '/e' }).keyFile).toBe('~/k')
    expect(launchOk([], true, { FLISK_KEY_FILE: '/e' }).keyFile).toBe('/e')
    expect(launchFail(['--key-file'])).toBe('--key-file needs a value')
    expect(USAGE).toContain('--key-file')
  })
  test('expandHome expands a leading ~ only', () => {
    expect(expandHome('~/.flisk-code/k', '/h')).toBe('/h/.flisk-code/k')
    expect(expandHome('/a/~/k', '/h')).toBe('/a/~/k')
  })
})

describe('--ai-login', () => {
  test('is off by default, accepts claude only', () => {
    expect(launchOk(['--ai-login', 'claude']).aiLogin).toBe('claude')
    expect(launchOk(['--ai-login=claude', 'dir']).aiLogin).toBe('claude')
    expect(parseLaunchArgs(['--ai-login', 'codex'], { defaultOpen: false }).ok).toBe(false)
    expect(parseLaunchArgs(['--ai-login'], { defaultOpen: false }).ok).toBe(false)
  })
})

describe('--mcp', () => {
  test('needs --ai-login claude, in either order and with = forms', () => {
    expect(launchFail(['--mcp', 'foo'])).toBe('--mcp needs --ai-login claude')
    expect(launchFail(['--mcp=foo', '--no-open'])).toBe('--mcp needs --ai-login claude')
    expect(launchFail(['dir', '--mcp', 'foo'])).toBe('--mcp needs --ai-login claude')
    expect(launchOk(['--ai-login', 'claude', '--mcp', 'foo']).mcp).toBe('foo')
    expect(launchOk(['--mcp=foo', '--ai-login=claude']).mcp).toBe('foo')
  })
  test('still validates the name when the login is set', () => {
    expect(launchFail(['--ai-login', 'claude', '--mcp', 'bad name'])).toBe('invalid --mcp name')
    expect(launchFail(['--ai-login', 'claude', '--mcp'])).toBe('--mcp needs a value')
  })
})

describe('openNotice', () => {
  test('says the link is used up when the browser was opened, and how to keep it', () => {
    expect(openNotice(true)).toContain('works once')
    expect(openNotice(true)).toContain('--no-open')
  })
  test('tells the person to open the link when no browser was opened', () => {
    expect(openNotice(false)).toBe('open the launch link above in your browser to continue')
  })
})
