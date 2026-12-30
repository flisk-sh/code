import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('./App.tsx', import.meta.url), 'utf8')

test('the window opens ready to type, except on a touch screen', () => {
  const composer = app.slice(app.indexOf('function Composer('))
  expect(composer).toContain("useEffect(() => { if (!matchMedia('(pointer: coarse)').matches) focusBox() }, [])")
})
