import { expect, test } from 'bun:test'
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

// The Mac app is one built program. A server file that imports from an embedded page file runs in dev but does not build.
test('the program builds', async () => {
  const built = await Bun.build({ entrypoints: [`${import.meta.dir}/../../bin/flisk-code.ts`], target: 'bun', throw: false })
  expect(built.logs.map(String)).toEqual([])
  expect(built.success).toBe(true)
})
