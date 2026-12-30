import { describe, expect, spyOn, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from './index'
import { type AppUpdateView, createAppUpdate, createSelfUpdate, INSTALL_LINE, INSTALLER_URL, isNewer, QUIET_INSTALL_LINE, readRelease, RELAUNCH_LINE, shouldUpdate } from './self-update'

const idle = { enabled: true, newer: true, runs: [{ state: 'done' }, { state: 'stopped' }], working: false }

describe('shouldUpdate', () => {
  test('a newer main and idle runs update', () => expect(shouldUpdate(idle)).toBe(true))
  test('switch off does not', () => expect(shouldUpdate({ ...idle, enabled: false })).toBe(false))
  test('no newer main does not', () => expect(shouldUpdate({ ...idle, newer: false })).toBe(false))
  test('a working task does not', () => expect(shouldUpdate({ ...idle, working: true })).toBe(false))
  for (const state of ['planning', 'asking', 'approval', 'running', 'paused']) {
    test(`a ${state} run does not`, () => expect(shouldUpdate({ ...idle, runs: [{ state }] })).toBe(false))
  }
})

describe('createSelfUpdate', () => {
  const repoDir = import.meta.dir + '/../..'
  const make = (over: { enabled?: boolean; states?: string[]; working?: boolean }) => {
    const calls: string[] = []
    const said: string[] = []
    const exec = async (argv: string[]) => {
      calls.push(argv.join(' '))
      const out = argv[1] === 'rev-parse' ? 'main\n' : argv[1] === 'rev-list' ? '2\n' : ''
      return { code: 0, out, err: '' }
    }
    const u = createSelfUpdate({ exec, repo: repoDir, enabled: () => over.enabled ?? true, runs: async () => (over.states ?? []).map((state) => ({ state })), working: async () => over.working ?? false, announce: (l) => said.push(l) })
    return { u, calls, said }
  }
  test('idle with a newer main rebuilds and asks the app to relaunch', async () => {
    const t = make({})
    expect(await t.u.tick()).toBe('rebuilt')
    expect(t.said).toEqual([RELAUNCH_LINE])
    expect(t.calls).toContain('bun install')
    expect(await t.u.tick()).toBe('relaunch')
  })
  test('switch off does nothing', async () => {
    const t = make({ enabled: false })
    expect(await t.u.tick()).toBe('idle')
    expect(t.calls).toEqual([])
  })
  test('a busy run does nothing', async () => {
    const t = make({ states: ['running'] })
    expect(await t.u.tick()).toBe('idle')
    expect(t.calls).toEqual([])
  })
  test('a working task does nothing', async () => {
    const t = make({ working: true })
    expect(await t.u.tick()).toBe('idle')
    expect(t.said).toEqual([])
  })
})

describe('the installed app (ADR-180)', () => {
  const zip = new TextEncoder().encode('the published zip')
  const sum = createHash('sha256').update(zip).digest('hex')
  const make = (over: { script?: string; body?: Uint8Array; fails?: string; version?: string; idle?: boolean; enabled?: boolean; terminal?: boolean; bundle?: string; offline?: boolean } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), 'app-update-'))
    const [asked, ran, said] = [[] as string[], [] as string[], [] as string[]]
    const at = { now: 1000, idle: over.idle ?? true, enabled: over.enabled ?? true, terminal: over.terminal ?? false }
    const u = createAppUpdate({
      bundle: over.bundle ?? join(dir, 'Flisk Code.app'), current: '0.4.0', folder: join(dir, 'update'), enabled: () => at.enabled, idle: async () => at.idle, terminalBusy: async () => at.terminal, announce: (l) => said.push(l), now: () => at.now,
      exec: async (argv) => {
        ran.push(argv[0]!.split('/').pop()!)
        const out = argv.includes('CFBundleIdentifier') ? 'sh.flisk.code\n' : argv.includes('CFBundleShortVersionString') ? `${over.version ?? '0.5.0'}\n` : ''
        return { code: over.fails && argv[0]!.endsWith(over.fails) ? 1 : 0, out, err: '' }
      },
      fetch: async (url) => {
        asked.push(url)
        if (over.offline) throw new Error('no network')
        return new Response(url === INSTALLER_URL ? over.script ?? `version=0.5.0\nsha256=${sum}\nrm -rf /\n` : over.body ?? zip)
      },
    })
    const settled = async () => { for (let i = 0; i < 200 && u.view().step === 'downloading'; i++) await Bun.sleep(5) }
    return { u, dir, asked, ran, said, at, settled }
  }

  test('the version and checksum are read from the real installer, and only in their exact form', () => {
    const real = readRelease(readFileSync(import.meta.dir + '/../../website/public/site/install.sh', 'utf8'))
    expect(real?.version).toMatch(/^\d+\.\d+\.\d+$/)
    expect(readRelease(`version=1.2.3/../x\nsha256=${sum}`)).toBe(null)
    expect(readRelease('version=1.2.3\nsha256=abc')).toBe(null)
    expect([isNewer('0.10.0', '0.9.9'), isNewer('0.4.0', '0.4.0'), isNewer('0.3.9', '0.4.0')]).toEqual([true, false, false])
  })
  const DAY = 24 * 60 * 60 * 1000
  test('switched on, a newer version is installed with no click, and the app is told that nobody clicked', async () => {
    const t = make({ idle: false, terminal: true })
    await t.u.tick()
    await t.settled()
    expect(t.u.view()).toMatchObject({ latest: '0.5.0', step: 'waiting', auto: true })
    await t.u.tick()
    t.at.idle = true
    await t.u.tick()
    expect(t.said).toEqual([])
    t.at.terminal = false
    await t.u.tick()
    expect(t.said).toEqual([QUIET_INSTALL_LINE])
    t.u.install()
    await Bun.sleep(5)
    expect(t.said).toEqual([QUIET_INSTALL_LINE, INSTALL_LINE])
  })
  test('switched off before it was installed, the copy goes away and nothing is installed', async () => {
    const t = make({ idle: false })
    await t.u.tick()
    await t.settled()
    Object.assign(t.at, { enabled: false, idle: true })
    await t.u.tick()
    expect(t.said).toEqual([])
    expect(t.u.view().step).toBeUndefined()
    expect(existsSync(join(t.dir, 'update'))).toBe(false)
  })
  test('a failed update is tried again after a day, also when the app was started again', async () => {
    const t = make({ body: new TextEncoder().encode('swapped') })
    const downloads = () => t.asked.filter((u) => u !== INSTALLER_URL).length
    await t.u.tick()
    await t.settled()
    await t.u.tick()
    expect(downloads()).toBe(1)
    expect(readFileSync(join(t.dir, 'update-failed'), 'utf8')).toBe('1000')
    t.at.now += DAY
    await t.u.tick()
    await t.settled()
    expect(downloads()).toBe(2)
    const after = make()
    writeFileSync(join(after.dir, 'update-failed'), '1000')
    await after.u.tick()
    expect(after.asked).toEqual([INSTALLER_URL])
    expect(after.u.view().step).toBeUndefined()
  })
  test('without a newer version it asks once a day', async () => {
    const t = make({ script: `version=0.4.0\nsha256=${sum}` })
    await t.u.tick()
    await t.u.tick()
    expect(t.asked).toEqual([INSTALLER_URL])
    t.at.now += DAY
    await t.u.tick()
    expect(t.asked).toHaveLength(2)
  })
  test('switched off it makes no request, and the button still checks', async () => {
    const t = make({ enabled: false })
    await t.u.tick()
    expect(t.asked).toEqual([])
    expect((await t.u.check()).latest).toBe('0.5.0')
  })
  test('the same version is no offer, and no network is said', async () => {
    const same = make({ script: `version=0.4.0\nsha256=${sum}` })
    expect(await same.u.check()).toEqual({ current: '0.4.0' })
    expect(same.u.install().step).toBeUndefined()
    expect((await make({ offline: true }).u.check()).problem).toBe('Could not check for updates: no network.')
  })
  test('after the click it checks the download, waits until nothing works, and then asks the app, again on each tick', async () => {
    const t = make({ idle: false })
    await t.u.check()
    expect(t.u.install().step).toBe('downloading')
    await t.settled()
    expect(t.u.view().step).toBe('waiting')
    expect(t.ran).toEqual(['ditto', 'codesign', 'plutil', 'plutil'])
    await t.u.tick()
    expect(t.said).toEqual([])
    t.at.idle = true
    await t.u.tick()
    await t.u.tick()
    expect(t.said).toEqual([INSTALL_LINE, INSTALL_LINE])
  })
  const bad: [string, Parameters<typeof make>[0], string][] = [
    ['another file', { body: new TextEncoder().encode('swapped') }, 'the download is not the published file'],
    ['a broken signature', { fails: 'codesign' }, 'macOS says that the signature of the new app is not valid'],
    ['another version', { version: '0.4.9' }, 'the download is not Flisk Code 0.5.0'],
    ['a folder it cannot write to', { bundle: '/nowhere/Flisk Code.app' }, 'you cannot write to /nowhere'],
    ['an app macOS runs from a hidden copy', { bundle: '/private/var/AppTranslocation/x/Flisk Code.app' }, 'move Flisk Code to the Applications folder first'],
  ]
  for (const [name, over, why] of bad) {
    test(`${name}: nothing is installed, nothing is left, and it says why`, async () => {
      const t = make(over)
      await t.u.check()
      t.u.install()
      await t.settled()
      await t.u.tick()
      expect(t.u.view().problem).toBe(`The update was not installed: ${why}. Nothing was changed.`)
      expect(t.said).toEqual([])
      expect(existsSync(join(t.dir, 'update'))).toBe(false)
      if (name === 'another file') expect(t.ran).toEqual([])
    })
  }

  test('in the running server: the click ends at the line for the app, so the server can tell that nothing works', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'app-update-server-'))
    const before = [process.env.FLISK_APP_BUNDLE, process.env.FLISK_APP_VERSION]
    Object.assign(process.env, { FLISK_APP_BUNDLE: join(dir, 'Flisk Code.app'), FLISK_APP_VERSION: '0.4.0' })
    const said: string[] = []
    const log = spyOn(console, 'log').mockImplementation((line) => { said.push(String(line)) })
    const s = start(0, {
      dataDir: join(dir, 'data'), keyPath: join(dir, 'key'), projectRoot: dir, keepThreads: true,
      exec: async (argv) => ({ code: 0, out: argv.includes('CFBundleIdentifier') ? 'sh.flisk.code' : argv.includes('CFBundleShortVersionString') ? '0.5.0' : '', err: '' }),
      fetch: (async (url: string) => new Response(url === INSTALLER_URL ? `version=0.5.0\nsha256=${sum}\n` : zip)) as unknown as typeof fetch,
    })
    const update = async (action?: string) => ((await (await fetch(`${s.url}/api/app-update`, { method: action ? 'POST' : 'GET', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json', origin: s.url }, body: action && JSON.stringify({ action }) })).json()) as { update: AppUpdateView }).update
    try {
      expect((await update('check')).latest).toBe('0.5.0')
      await update('install')
      for (let i = 0; i < 400 && !said.includes(INSTALL_LINE) && !(await update()).problem; i++) await Bun.sleep(5)
      expect(await update()).toMatchObject({ step: 'waiting' })
      expect((await update()).problem).toBeUndefined()
      expect(said).toContain(INSTALL_LINE)
    } finally {
      log.mockRestore()
      s.server.stop(true)
      await s.shutdown()
      for (const [i, k] of ['FLISK_APP_BUNDLE', 'FLISK_APP_VERSION'].entries()) if (before[i] === undefined) delete process.env[k]; else process.env[k] = before[i]
    }
  })
})
