// Provider settings: which provider is active, and each provider's base URL and model. This file holds no secrets.
// Each provider keeps its key in its own 0600 key file (ADR-106), named by `keyFile` below.
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { checkBaseUrl } from '../../bin/args'
import { readDefinition } from '../../packages/core/src/claude-code'
import claudeLocal from '../connectors/claude-local.json'

export interface ProviderPreset {
  id: string
  label: string
  baseUrl: string
  model: string
  /** Key file name, next to the flisk inference key file. Empty for an outside agent, which has no key here. */
  keyFile: string
  /** True for a program on this computer that runs the whole turn itself. Off unless the launcher turns it on. */
  agent?: boolean
}

/** The models of "Claude (this computer)", from its connector file. */
export const CLAUDE_MODELS: readonly string[] = readDefinition(claudeLocal).models

export const PRESETS: readonly ProviderPreset[] = [
  { id: 'flisk', label: 'Flisk inference', baseUrl: 'https://inference.flisk.si', model: 'flisk-wolf-chat', keyFile: 'key' },
  // Nexus routes Claude Code and other tools to Fireworks models; its key is a Fireworks API key (ADR-130).
  { id: 'nexus', label: 'Nexus (Fireworks)', baseUrl: 'https://api.fireworks.ai/inference', model: '', keyFile: 'nexus-key' },
  { id: 'opencode-go', label: 'OpenCode Go', baseUrl: 'https://opencode.ai/zen/go', model: '', keyFile: 'opencode-key' },
  // The person's own Claude Code and its own login (ADR-125). No URL and no key: Flisk Code starts the program.
  { id: 'claude-local', label: 'Claude (this computer)', baseUrl: '', model: CLAUDE_MODELS[0], keyFile: '', agent: true },
]

export const AGENT_NOTE = 'Your own Claude Code, with its own sign-in. It reads and changes files in this project and runs commands; you approve every change and every command, unless you switch the task to Autopilot. What it reads goes to Anthropic under your own account.'

export interface ProviderState {
  baseUrl: string
  model: string
}

export interface Settings {
  active: string
  providers: Record<string, ProviderState>
}

const MODEL_PATTERN = /^[\w./:-]{0,120}$/

export function presetOf(id: unknown): ProviderPreset | null {
  return PRESETS.find((p) => p.id === id) ?? null
}

export function defaultSettings(launch: { baseUrl?: string; model?: string } = {}): Settings {
  const providers: Record<string, ProviderState> = {}
  for (const p of PRESETS) providers[p.id] = { baseUrl: p.baseUrl, model: p.model }
  // The launcher's flags set the first provider only (the flisk inference default), as before.
  if (launch.baseUrl) providers.flisk = { ...providers.flisk, baseUrl: launch.baseUrl }
  if (launch.model) providers.flisk = { ...providers.flisk, model: launch.model }
  return { active: PRESETS[0].id, providers }
}

/** Checks one provider's fields. Missing fields keep the current value. */
export function validateProvider(input: { baseUrl?: unknown; model?: unknown }, current: ProviderState, id?: string): { ok: true; value: ProviderState } | { ok: false; error: string } {
  const baseUrl = input.baseUrl === undefined ? current.baseUrl : String(input.baseUrl).trim()
  const model = input.model === undefined ? current.model : String(input.model).trim()
  // An outside agent has no URL. Whatever was sent or saved before is dropped.
  if (presetOf(id)?.agent) {
    return CLAUDE_MODELS.includes(model) ? { ok: true, value: { baseUrl: '', model } } : { ok: false, error: `model must be one of: ${CLAUDE_MODELS.join(', ')}` }
  }
  const url = checkBaseUrl(baseUrl)
  if (!url.ok) return { ok: false, error: url.error }
  if (!MODEL_PATTERN.test(model)) return { ok: false, error: 'invalid model id' }
  return { ok: true, value: { baseUrl: url.value, model } }
}

/** Checks a whole update: the active provider and any provider fields. */
export function validateSettings(input: { active?: unknown; providers?: Record<string, { baseUrl?: unknown; model?: unknown }> }, current: Settings): { ok: true; value: Settings } | { ok: false; error: string } {
  const active = input.active === undefined ? current.active : String(input.active)
  if (!presetOf(active)) return { ok: false, error: 'unknown provider' }
  const providers = { ...current.providers }
  for (const [id, fields] of Object.entries(input.providers ?? {})) {
    if (!presetOf(id)) return { ok: false, error: 'unknown provider' }
    const checked = validateProvider(fields ?? {}, providers[id], id)
    if (!checked.ok) return checked
    providers[id] = checked.value
  }
  return { ok: true, value: { active, providers } }
}

export function loadSettings(path: string, fallback: Settings): Settings {
  if (!existsSync(path)) return fallback
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as { active?: unknown; providers?: Record<string, { baseUrl?: unknown; model?: unknown }> }
    const checked = validateSettings(v, fallback)
    return checked.ok ? checked.value : fallback
  } catch {
    return fallback
  }
}

export function saveSettings(path: string, value: Settings): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

// The provider's model ids. The key goes only as a bearer header; redirects are refused; the reply carries ids only.
export async function listModels(baseUrl: string, key: string, f: typeof fetch = fetch): Promise<string[]> {
  const res = await f(`${baseUrl}/v1/models`, {
    headers: { authorization: `Bearer ${key}` },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw new Error(`provider answered ${res.status}`)
  const body = (await res.json()) as { data?: Array<{ id?: unknown }> }
  return (body.data ?? []).map((m) => String(m.id ?? '')).filter((id) => /^[\w./:-]{1,120}$/.test(id)).slice(0, 500)
}

export interface CatalogEntry { id: string; name: string; provider: string; providerName: string; description: string; price: string; free: boolean; model: string }

// flisk-inference's public model catalog. No key is sent: paid entries run on the user's own provider key,
// saved on inference.flisk.si, so Flisk Code only lists them. Text fields are capped; anything odd is dropped.
export async function listCatalog(baseUrl: string, f: typeof fetch = fetch): Promise<CatalogEntry[]> {
  const res = await f(`${baseUrl}/v1/catalog`, { redirect: 'error', signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`catalog answered ${res.status}`)
  const body = (await res.json()) as { data?: Array<Record<string, unknown>> }
  const s = (v: unknown, n: number) => String(v ?? '').slice(0, n)
  return (body.data ?? [])
    .map((m) => ({ id: s(m.id, 120), name: s(m.name, 80), provider: s(m.provider, 40), providerName: s(m.providerName, 40), description: s(m.description, 240), price: s(m.price, 8), free: m.free === true, model: s(m.model, 120) }))
    .filter((m) => /^[\w./:-]{1,120}$/.test(m.id) && m.name !== '')
    .slice(0, 200)
}
