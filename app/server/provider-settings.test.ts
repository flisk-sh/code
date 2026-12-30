import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLAUDE_MODELS, contextOf, DEFAULT_PRE_PROMPT, defaultSettings, listModels, loadSettings, prePromptOf, PRE_PROMPT_MAX, PRESETS, saveSettings, tokenCeilings, validateProvider, validateSettings } from './provider-settings'

const COLUMN_LABEL: Record<string, string> = {
  flisk: 'Flisk inference',
  'opencode-go': 'OpenCode Go',
  openrouter: 'OpenRouter',
  nexus: 'Nexus (Fireworks)',
  'claude-local': 'Claude (this computer)',
}

describe('test-matrix.md covers every provider in the picker', () => {
  const matrixPath = join(import.meta.dir, '../../docs/test-matrix.md')
  const matrix = readFileSync(matrixPath, 'utf8')
  const sections = matrix.split(/^## /m)
  const providerSection = sections.find((s) => s.startsWith('Thread and right panel'))
  const headerLine = providerSection?.split('\n').find((l) => l.startsWith('| Check')) ?? ''

  for (const preset of PRESETS) {
    test(`${preset.label} has a column`, () => {
      const label = COLUMN_LABEL[preset.id] ?? preset.label
      expect(headerLine).toContain(label)
    })
  }

  test('connector table has the same provider columns', () => {
    const connectorSection = sections.find((s) => s.startsWith('Connectors'))
    const connectorHeader = connectorSection?.split('\n').find((l) => l.startsWith('| Connector')) ?? ''
    const providerColumns = headerLine.split('|').filter((c) => c.trim()).slice(1)
    const connectorColumns = connectorHeader.split('|').filter((c) => c.trim()).slice(1)
    expect(connectorColumns).toEqual(providerColumns)
  })
})

const base = defaultSettings()

describe('validateProvider', () => {
  test('keeps the current value for a missing field', () => {
    expect(validateProvider({ model: 'm2' }, base.providers.flisk)).toEqual({ ok: true, value: { baseUrl: 'https://inference.flisk.si', model: 'm2' } })
  })
  test('refuses plain http to a remote host and credentials in the URL', () => {
    expect(validateProvider({ baseUrl: 'http://example.com' }, base.providers.flisk).ok).toBe(false)
    expect(validateProvider({ baseUrl: 'https://user:pw@example.com' }, base.providers.flisk).ok).toBe(false)
  })
  test('accepts https and loopback http, strips the trailing slash', () => {
    expect(validateProvider({ baseUrl: 'https://opencode.ai/zen/go/' }, base.providers.flisk)).toEqual({ ok: true, value: { baseUrl: 'https://opencode.ai/zen/go', model: 'flisk-wolf-chat' } })
    expect(validateProvider({ baseUrl: 'http://127.0.0.1:8080' }, base.providers.flisk).ok).toBe(true)
  })
  test('the old OpenCode Go address moves to the documented one, and any other stays', () => {
    const at = (baseUrl: string, id: string) => (validateProvider({ baseUrl }, { baseUrl: '', model: '' }, id) as { value: { baseUrl: string } }).value.baseUrl
    for (const old of ['https://opencode.ai/zen/go', 'https://opencode.ai/zen/go/v1/']) expect(at(old, 'opencode-go')).toBe('https://opencode.ai/inference/go/openai/v1')
    expect(at('https://opencode.ai/inference/openai/v1', 'opencode-go')).toBe('https://opencode.ai/inference/openai/v1')
    expect(at('https://opencode.ai/zen/go', 'nexus')).toBe('https://opencode.ai/zen/go')
  })
  test('refuses a model id with spaces or quotes', () => {
    expect(validateProvider({ model: 'a b' }, base.providers.flisk).ok).toBe(false)
    expect(validateProvider({ model: '"x"' }, base.providers.flisk).ok).toBe(false)
  })
})

describe('validateSettings', () => {
  test('switches the active provider and rejects unknown ids', () => {
    const r = validateSettings({ active: 'opencode-go' }, base)
    expect(r.ok && r.value.active).toBe('opencode-go')
    expect(validateSettings({ active: 'nope' }, base).ok).toBe(false)
    expect(validateSettings({ providers: { nope: { model: 'x' } } }, base).ok).toBe(false)
  })
  test('updates one provider and leaves the other alone', () => {
    const r = validateSettings({ providers: { 'opencode-go': { model: 'big-model' } } }, base)
    expect(r.ok && r.value.providers['opencode-go'].model).toBe('big-model')
    expect(r.ok && r.value.providers.flisk).toEqual(base.providers.flisk)
  })
})

describe('defaultSettings', () => {
  test('launcher flags set the flisk provider only', () => {
    const s = defaultSettings({ baseUrl: 'http://127.0.0.1:9000', model: 'x-model' })
    expect(s.providers.flisk).toEqual({ baseUrl: 'http://127.0.0.1:9000', model: 'x-model' })
    expect(s.providers['opencode-go'].baseUrl).toBe('https://opencode.ai/inference/go/openai/v1')
  })
})

describe('settings file', () => {
  test('round-trips, falls back when missing, and stays free of keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-'))
    const path = join(dir, 'provider.json')
    expect(loadSettings(path, base)).toEqual(base)
    const next = { active: 'opencode-go', attribution: true, prePrompt: null, defaultMode: 'ask', factoryAutoStart: true, factoryMode: 'auto', autoUpdate: true, notify: true, providers: { ...base.providers, 'opencode-go': { baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'big-model' } } }
    saveSettings(path, next)
    expect(loadSettings(path, base)).toEqual(next)
    expect(statSync(path).mode & 0o077).toBe(0)
    expect(readFileSync(path, 'utf8')).not.toMatch(/key|token|secret/i)
  })
  test('one invalid provider entry is dropped; the other saved choices are kept', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-'))
    const path = join(dir, 'provider.json')
    const saved = { active: 'opencode-go', providers: { 'opencode-go': { baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: 'big-model' }, 'claude-local': { baseUrl: '', model: 'a-model-no-longer-listed' } } }
    writeFileSync(path, JSON.stringify(saved))
    const got = loadSettings(path, base)
    expect(got.active).toBe('opencode-go')
    expect(got.providers['opencode-go'].model).toBe('big-model')
    expect(got.providers['claude-local']).toEqual(base.providers['claude-local'])
  })
  test('the ChatGPT plan stays chosen only while its setting is on, also next to an invalid entry (ADR-182)', () => {
    const path = join(mkdtempSync(join(tmpdir(), 'ps-')), 'provider.json')
    const load = (chatgptPlan: boolean) => {
      writeFileSync(path, JSON.stringify({ active: 'chatgpt', chatgptPlan, providers: { 'claude-local': { model: 'a-model-no-longer-listed' } } }))
      return loadSettings(path, base)
    }
    expect(load(true)).toMatchObject({ active: 'chatgpt', chatgptPlan: true })
    expect(load(false)).toMatchObject({ active: 'flisk', unconfirmed: true })
  })
})

describe('listModels', () => {
  test('returns ids, sends the key only as a bearer header, and refuses redirects', async () => {
    let sent: any = null
    const f = (async (url: string, init: any) => {
      sent = { url, init }
      return Response.json({ data: [{ id: 'a' }, { id: 'b c' }, { id: 'z' }] })
    }) as unknown as typeof fetch
    expect(await listModels('https://opencode.ai/zen/go', 'sk-test-123456', f)).toEqual(['a', 'z'])
    expect(sent.url).toBe('https://opencode.ai/zen/go/v1/models')
    expect(sent.init.headers.authorization).toBe('Bearer sk-test-123456')
    expect(sent.init.redirect).toBe('error')
  })
  test('a saved base URL that already ends in /v1 does not get a second one', async () => {
    let url = ''
    const f = (async (u: string) => { url = u; return Response.json({ data: [{ id: 'a' }] }) }) as unknown as typeof fetch
    expect(await listModels('https://opencode.ai/inference/openai/v1', 'sk-test-123456', f)).toEqual(['a'])
    expect(url).toBe('https://opencode.ai/inference/openai/v1/models')
  })
  test('a provider error throws without the key', async () => {
    const f = (async () => new Response('nope', { status: 401 })) as unknown as typeof fetch
    await expect(listModels('https://x.example', 'sk-test-123456', f)).rejects.toThrow('provider answered 401')
  })
})

describe('nexus preset', () => {
  test('is Fireworks behind Nexus, with its own key file and no default model', () => {
    expect(PRESETS.find((p) => p.id === 'nexus')).toMatchObject({ label: 'Nexus (Fireworks)', baseUrl: 'https://api.fireworks.ai/inference', model: '', keyFile: 'nexus-key' })
    expect(base.providers.nexus).toEqual({ baseUrl: 'https://api.fireworks.ai/inference', model: '' })
    expect(validateProvider({ model: 'accounts/fireworks/models/llama-v3p3-70b-instruct' }, base.providers.nexus, 'nexus')).toEqual({ ok: true, value: { baseUrl: 'https://api.fireworks.ai/inference', model: 'accounts/fireworks/models/llama-v3p3-70b-instruct' } })
  })
})

describe('claude-local preset', () => {
  test('has no URL and takes its models from the connector file', () => {
    expect(base.providers['claude-local']).toEqual({ baseUrl: '', model: 'sonnet' })
    expect(CLAUDE_MODELS).toEqual(['sonnet', 'opus', 'haiku'])
  })
  test('accepts only a listed model and drops a bridge URL saved by the old chat-only provider', () => {
    const cur = base.providers['claude-local']
    expect(validateProvider({ baseUrl: 'http://127.0.0.1:17821', model: 'opus' }, cur, 'claude-local')).toEqual({ ok: true, value: { baseUrl: '', model: 'opus' } })
    for (const model of ['gpt-4', '--dangerously', '']) expect(validateProvider({ model }, cur, 'claude-local').ok).toBe(false)
  })
})

describe('attribution setting', () => {
  test('is on by default, must be a boolean, and can be turned off', () => {
    expect(base.attribution).toBe(true)
    expect(validateSettings({ attribution: 'no' }, base).ok).toBe(false)
    const off = validateSettings({ attribution: false }, base)
    expect(off.ok && off.value.attribution).toBe(false)
    const kept = off.ok ? validateSettings({ active: 'flisk' }, off.value) : off
    expect(kept.ok && kept.value.attribution).toBe(false)
  })
  test('an old file without it reads as on, an invalid value keeps the rest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'attr-'))
    const file = join(dir, 'provider.json')
    writeFileSync(file, JSON.stringify({ active: 'opencode-go', providers: {} }))
    const old = loadSettings(file, base)
    expect(old.attribution).toBe(true)
    expect(old.active).toBe('opencode-go')
    writeFileSync(file, JSON.stringify({ active: 'opencode-go', attribution: 'maybe' }))
    const bad = loadSettings(file, base)
    expect([bad.attribution, bad.active]).toEqual([true, 'opencode-go'])
    writeFileSync(file, JSON.stringify({ active: 'opencode-go', attribution: false }))
    expect(loadSettings(file, base).attribution).toBe(false)
  })
})

describe('default mode setting', () => {
  test('saves and reads each of the five values; Co-pilot when nothing is saved', () => {
    expect(base.defaultMode).toBe('ask')
    const dir = mkdtempSync(join(tmpdir(), 'dm-'))
    for (const mode of ['ask', 'autopilot', 'babysit', 'factory-co', 'factory-auto']) {
      const v = validateSettings({ defaultMode: mode }, base)
      expect(v.ok && v.value.defaultMode).toBe(mode)
      const file = join(dir, `${mode}.json`)
      if (v.ok) saveSettings(file, v.value)
      expect(loadSettings(file, base).defaultMode).toBe(mode)
    }
  })
  test('an update of another setting keeps the saved default mode', () => {
    const saved = validateSettings({ defaultMode: 'babysit' }, base)
    const next = saved.ok ? validateSettings({ attribution: false, active: 'opencode-go' }, saved.value) : saved
    expect(next.ok && next.value.defaultMode).toBe('babysit')
  })
  test('refuses an unknown value and a non-string', () => {
    for (const bad of ['yolo', '', 3, null, {}, true]) expect(validateSettings({ defaultMode: bad }, base).ok).toBe(false)
  })
  test('a file without it reads as ask; a bad saved value falls back without resetting the rest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dm-'))
    const file = join(dir, 'provider.json')
    writeFileSync(file, JSON.stringify({ active: 'opencode-go' }))
    expect(loadSettings(file, base).defaultMode).toBe('ask')
    writeFileSync(file, JSON.stringify({ active: 'opencode-go', attribution: false, defaultMode: 'yolo' }))
    const bad = loadSettings(file, base)
    expect([bad.defaultMode, bad.active, bad.attribution]).toEqual(['ask', 'opencode-go', false])
  })
})

describe('pre-prompt setting (ADR-152)', () => {
  test('nothing saved: the default session-naming text is used', () => {
    expect(base.prePrompt).toBeNull()
    expect(prePromptOf(base)).toBe(DEFAULT_PRE_PROMPT.trim())
    expect(prePromptOf(base)).toStartWith('## Session naming')
    // Flisk Code has no rename tool, so the default must not send the model looking for one.
    expect(prePromptOf(base)).toContain('no rename tool')
  })
  test('edited text is used, cleared text sends nothing, null brings the default back', () => {
    const edited = validateSettings({ prePrompt: 'Answer in French.' }, base)
    expect(edited.ok && prePromptOf(edited.value)).toBe('Answer in French.')
    const cleared = validateSettings({ prePrompt: '' }, base)
    expect(cleared.ok && prePromptOf(cleared.value)).toBe('')
    const reset = cleared.ok ? validateSettings({ prePrompt: null }, cleared.value) : cleared
    expect(reset.ok && prePromptOf(reset.value)).toBe(DEFAULT_PRE_PROMPT.trim())
    // Other changes keep it.
    const kept = edited.ok ? validateSettings({ attribution: false }, edited.value) : edited
    expect(kept.ok && kept.value.prePrompt).toBe('Answer in French.')
    expect(validateSettings({ prePrompt: 3 }, base).ok).toBe(false)
    expect(validateSettings({ prePrompt: 'x'.repeat(PRE_PROMPT_MAX + 1) }, base).ok).toBe(false)
  })
  test('survives a restart; an old file reads as the default; a bad value keeps the rest', () => {
    const dir = mkdtempSync(join(tmpdir(), 'pre-'))
    const file = join(dir, 'provider.json')
    for (const prePrompt of ['Mine.', '']) {
      const v = validateSettings({ prePrompt }, base)
      if (v.ok) saveSettings(file, v.value)
      expect(loadSettings(file, base).prePrompt).toBe(prePrompt)
    }
    writeFileSync(file, JSON.stringify({ active: 'opencode-go' }))
    expect(loadSettings(file, base).prePrompt).toBeNull()
    writeFileSync(file, JSON.stringify({ active: 'opencode-go', prePrompt: 42 }))
    const bad = loadSettings(file, base)
    expect([bad.prePrompt, bad.active]).toEqual([null, 'opencode-go'])
  })
})

describe('listModels', () => {
  test('filters out embedding and reranker models (#130)', async () => {
    const fakeFetch = (async () =>
      new Response(
        JSON.stringify({
          data: [
            { id: 'kimi-k3' },
            { id: 'glm-5p3' },
            { id: 'qwen3-embedding-8b' },
            { id: 'qwen3-reranker-8b' },
            { id: 'accounts/fireworks/models/custom-v1', supports_chat: false },
            { id: 'accounts/fireworks/models/embed-model', type: 'embedding' },
          ],
        }),
        { status: 200 },
      )) as unknown as typeof fetch
    const models = await listModels('https://api.fireworks.ai/inference', 'k', fakeFetch)
    expect(models).toEqual(['kimi-k3', 'glm-5p3'])
  })
  test('leaves out what cannot chat, keeps ids with @ or +, and reads the context from limit', async () => {
    const f = (async () => Response.json({ data: [{ id: '@cf/meta/llama', type: 'chat', limit: { context: 131072 } }, { id: 'a+b' }, ...['image', 'video', 'speech', 'realtime', 'transcription', 'decision'].map((type) => ({ id: `x-${type}`, type }))] })) as unknown as typeof fetch
    expect(await listModels('https://x.example', 'k', f)).toEqual(['@cf/meta/llama', 'a+b'])
    expect(contextOf('https://x.example', '@cf/meta/llama')).toBe(131072)
    expect(validateProvider({ model: '@cf/meta/llama' }, { baseUrl: 'https://x.example', model: '' }).ok).toBe(true)
  })
  test('a refusal carries the status, so the page can say why', async () => {
    const fakeFetch = (async () => new Response('{}', { status: 402 })) as unknown as typeof fetch
    await expect(listModels('https://api.fireworks.ai/inference', 'k', fakeFetch)).rejects.toMatchObject({ status: 402 })
  })
})

test('token ceilings are whole numbers from 0, kept when saved, with defaults (ADR-166)', () => {
  const base = defaultSettings()
  expect(tokenCeilings(base)).toEqual({ warn: 25_000_000, stop: 75_000_000 })
  const run = validateSettings({ factoryTokens: 5_000_000 }, base)
  expect(run.ok && run.value.factoryTokens).toBe(5_000_000)
  expect(validateSettings({ factoryTokens: -1 }, base).ok).toBe(false)
  const set = validateSettings({ tokenWarn: 0, tokenStop: 5000 }, base)
  expect(set.ok && tokenCeilings(set.value)).toEqual({ warn: 0, stop: 5000 })
  for (const bad of [-1, 1.5, '100', null]) expect(validateSettings({ tokenStop: bad }, base).ok).toBe(false)
  const path = join(mkdtempSync(join(tmpdir(), 'fc-set-')), 'provider.json')
  if (set.ok) saveSettings(path, set.value)
  expect(tokenCeilings(loadSettings(path, base))).toEqual({ warn: 0, stop: 5000 })
})

describe('factoryAutoStart setting', () => {
  test('on by default, saved when switched off, refused when not a boolean', () => {
    expect(base.factoryAutoStart).not.toBe(false)
    const off = validateSettings({ factoryAutoStart: false }, base)
    expect(off.ok && off.value.factoryAutoStart).toBe(false)
    const kept = off.ok ? validateSettings({ attribution: false }, off.value) : off
    expect(kept.ok && kept.value.factoryAutoStart).toBe(false)
    const file = join(mkdtempSync(join(tmpdir(), 'fa-')), 'provider.json')
    if (off.ok) saveSettings(file, off.value)
    expect(loadSettings(file, base).factoryAutoStart).toBe(false)
    for (const bad of ['no', 0, null]) expect(validateSettings({ factoryAutoStart: bad }, base).ok).toBe(false)
  })
})

describe('factoryMode setting', () => {
  test('defaults to auto, accepts auto and co, rejects the rest, and survives a save and load', () => {
    expect(validateSettings({}, base).ok && (validateSettings({}, base) as any).value.factoryMode).toBe('auto')
    const co = validateSettings({ factoryMode: 'co' }, base)
    expect(co.ok && co.value.factoryMode).toBe('co')
    const kept = co.ok ? validateSettings({}, co.value) : co
    expect(kept.ok && kept.value.factoryMode).toBe('co')
    for (const bad of ['both', 1, null]) expect(validateSettings({ factoryMode: bad }, base).ok).toBe(false)
    const file = join(mkdtempSync(join(tmpdir(), 'fm-')), 's.json')
    writeFileSync(file, JSON.stringify({ factoryMode: 'co' }))
    expect(loadSettings(file, base).factoryMode).toBe('co')
  })
})

describe.each(['autoUpdate', 'notify'] as const)('%s setting', (key) => {
  test('is on by default, checked, kept and loaded', () => {
    const d = validateSettings({}, base)
    expect(d.ok && d.value[key]).toBe(true)
    const off = validateSettings({ [key]: false }, base)
    expect(off.ok && off.value[key]).toBe(false)
    const kept = validateSettings({ active: 'flisk' }, (off as any).value)
    expect(kept.ok && kept.value[key]).toBe(false)
    for (const bad of ['yes', 1, null]) expect(validateSettings({ [key]: bad }, base).ok).toBe(false)
    const file = join(mkdtempSync(join(tmpdir(), 'fl-au-')), 's.json')
    writeFileSync(file, JSON.stringify({ [key]: false }))
    expect(loadSettings(file, base)[key]).toBe(false)
  })
})
