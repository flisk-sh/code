import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CLAUDE_MODELS, defaultSettings, listModels, loadSettings, PRESETS, saveSettings, validateProvider, validateSettings } from './provider-settings'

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
    expect(s.providers['opencode-go'].baseUrl).toBe('https://opencode.ai/zen/go')
  })
})

describe('settings file', () => {
  test('round-trips, falls back when missing, and stays free of keys', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ps-'))
    const path = join(dir, 'provider.json')
    expect(loadSettings(path, base)).toEqual(base)
    const next = { active: 'opencode-go', providers: { ...base.providers, 'opencode-go': { baseUrl: 'https://opencode.ai/zen/go', model: 'big-model' } } }
    saveSettings(path, next)
    expect(loadSettings(path, base)).toEqual(next)
    expect(statSync(path).mode & 0o077).toBe(0)
    expect(readFileSync(path, 'utf8')).not.toMatch(/key|token|secret/i)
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
