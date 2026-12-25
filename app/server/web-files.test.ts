import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APPROVAL_FILES, FILES, serveFile } from './static'
import { WEB_FILES } from './web-files'

test('every served UI file is embedded and readable', async () => {
  for (const name of [...FILES.values(), ...APPROVAL_FILES.values()]) {
    expect(WEB_FILES[name]).toBeDefined()
    const res = await serveFile(name, {})
    expect(res.status).toBe(200)
    expect((await res.text()).length).toBeGreaterThan(0)
  }
})

test('unknown names are 404', async () => {
  expect((await serveFile('nope.js', {})).status).toBe(404)
})

// The Mac app is one packed program, and the files above are page assets in it: server code that imports one of them
// works from a checkout and stops the release build. That build runs on main only, so this shows it in every pull request.
test('the program still packs into one file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'packed-'))
  const got = Bun.spawnSync([process.execPath, 'build', '--target=bun', join(import.meta.dir, '../../bin/flisk-code.ts'), '--outdir', dir])
  rmSync(dir, { recursive: true, force: true })
  expect(got.stderr.toString()).toBe('')
  expect(got.exitCode).toBe(0)
})
