import { describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { browserCommand, desktopPlatform, folderCommand } from '../packages/core/src/desktop-open'

describe('desktop openers', () => {
  const url = 'http://127.0.0.1:8765/index.html#one-time-token&value'
  const folder = '/home/me/my & project'
  const converted = '\\\\wsl.localhost\\Ubuntu\\home\\me\\my & project'
  const native = 'C:\\Users\\me\\my & project'
  test('recognises WSL from either its environment or its kernel, but not on native Windows', () => {
    expect(desktopPlatform('linux', { WSL_DISTRO_NAME: 'Ubuntu' }, 'generic')).toBe('wsl')
    expect(desktopPlatform('linux', {}, '6.6.87.2-microsoft-standard-WSL2')).toBe('wsl')
    expect(desktopPlatform('linux', {}, '6.6.87-generic')).toBe('linux')
    expect(desktopPlatform('win32', { WSL_DISTRO_NAME: 'Ubuntu' }, 'Microsoft')).toBe('win32')
    expect(desktopPlatform('darwin', {}, 'Darwin')).toBe('darwin')
    expect(desktopPlatform('freebsd', {}, '')).toBe('unknown')
  })
  test('keeps browser URLs and folder paths as single arguments, without a shell', () => {
    expect(browserCommand('darwin', url)).toEqual(['open', url])
    expect(browserCommand('linux', url)).toEqual(['xdg-open', url])
    expect(browserCommand('win32', url, 'D:\\Windows')).toEqual(['D:\\Windows\\System32\\rundll32.exe', 'url.dll,FileProtocolHandler', url])
    expect(browserCommand('wsl', url)).toEqual(['rundll32.exe', 'url.dll,FileProtocolHandler', url])
    expect(browserCommand('unknown', url)).toBeNull()
    expect(folderCommand('darwin', folder)).toEqual(['open', folder])
    expect(folderCommand('linux', folder)).toEqual(['xdg-open', folder])
    expect(folderCommand('win32', native, null, 'D:\\Windows')).toEqual(['D:\\Windows\\explorer.exe', native])
    expect(folderCommand('wsl', folder, converted)).toEqual(['explorer.exe', converted])
    expect(folderCommand('wsl', folder)).toBeNull()
    expect(folderCommand('unknown', folder)).toBeNull()
    expect(browserCommand('win32', url, '.')).toEqual(['C:\\Windows\\System32\\rundll32.exe', 'url.dll,FileProtocolHandler', url])
  })
})

const ROOT = resolve(import.meta.dir, '..')
const record = '#!/bin/sh\nprintf "%s\\0" "$@" > "$CAPTURE"\nprintf "" > "$CAPTURE.done"\n'
async function waitFor(check: () => boolean) {
  const until = Date.now() + 8000
  while (!check() && Date.now() < until) await Bun.sleep(25)
  return check()
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'flisk-open-'))
  const bin = join(root, 'bin'), project = join(root, 'project')
  mkdirSync(bin); mkdirSync(project)
  const file = join(root, 'argv')
  const env = { HOME: root, PATH: bin, FLISK_CODE_DATA_DIR: join(root, 'data'), WSL_DISTRO_NAME: 'Ubuntu', CAPTURE: file }
  return {
    project, file, env,
    command(name: string, script: string) { writeFileSync(join(bin, name), script, { mode: 0o700 }) },
    cleanup() { rmSync(root, { recursive: true, force: true }) },
    argv() { return readFileSync(file, 'utf8').split('\0').slice(0, -1) },
  }
}

async function launch(mock?: string) {
  const f = fixture()
  if (mock !== undefined) f.command('rundll32.exe', mock)
  let stdout = ''
  const p = Bun.spawn([process.execPath, join(ROOT, 'bin', 'flisk-code.ts'), f.project], {
    cwd: ROOT, env: f.env, stdin: 'ignore', stdout: 'pipe', stderr: 'ignore',
  })
  const read = (async () => {
    const decoder = new TextDecoder()
    for await (const chunk of p.stdout) stdout += decoder.decode(chunk, { stream: true })
    stdout += decoder.decode()
  })()
  const failed = mock !== record
  try {
    const seen = await waitFor(() => p.exitCode !== null || (failed ? stdout.includes('could not open a browser;') : existsSync(f.file + '.done')))
    p.kill('SIGKILL')
    await p.exited
    await read
    // The isolated server has stopped before the assertion, so its one-time URL is no longer usable.
    const printed = /one-time launch link[^\n]*: (http:\/\/[^\s]+)/.exec(stdout)?.[1]
    const args = existsSync(f.file) ? f.argv() : []
    expect(seen).toBe(true)
    expect(printed).toMatch(/\/index\.html#[^\s]+$/)
    if (!failed) expect(args).toEqual(['url.dll,FileProtocolHandler', printed])
    else expect(stdout).toContain(`could not open a browser; open ${printed} yourself`)
  } finally {
    p.kill('SIGKILL')
    await p.exited
    await read
    f.cleanup()
  }
}

describe('WSL opener entry points (mock Windows executables on Linux)', () => {
  test.skipIf(process.platform !== 'linux')('launcher uses the Windows opener by default and preserves the actual launch token', () => launch(record), 15000)
  test.skipIf(process.platform !== 'linux')('launcher prints the same usable link when the opener is missing', () => launch(), 15000)
  test.skipIf(process.platform !== 'linux')('launcher also reports a nonzero opener exit', () => launch(record + 'exit 9\n'), 15000)
  test.skipIf(process.platform !== 'linux')('worktree opener converts a WSL folder and passes it to Explorer verbatim', async () => {
    const f = fixture()
    const folder = f.project + ' with & spaces'
    const converted = '\\\\wsl.localhost\\Ubuntu\\my & project '
    f.command('wslpath', '#!/bin/sh\n[ "$#" = 2 ] && [ "$1" = -w ] && [ "$2" = "$MOCK_FOLDER" ] || exit 1\nprintf "%s\\n" "$MOCK_WINDOWS_FOLDER"\n')
    f.command('explorer.exe', record)
    try {
      const p = Bun.spawn([process.execPath, '-e', `import { openFolder } from './app/server/worktrees'; openFolder(${JSON.stringify(folder)})`],
        { cwd: ROOT, env: { ...f.env, MOCK_FOLDER: folder, MOCK_WINDOWS_FOLDER: converted }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })
      expect(await p.exited).toBe(0)
      expect(await waitFor(() => existsSync(f.file + '.done'))).toBe(true)
      expect(f.argv()).toEqual([converted])
    } finally { f.cleanup() }
  }, 15000)
})
