// Provider settings: which provider is active, and each provider's base URL and model. This file holds no secrets.
// Each provider keeps its key in its own 0600 key file (ADR-106), named by `keyFile` below.
import { chmodSync, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { checkBaseUrl } from '../../bin/args'
import { readState } from '../../packages/core/src/journal'
import { envNameRefusal } from '../../packages/core/src/env'
import { readDefinition } from '../../packages/core/src/claude-code'
import { apiUrl, clientHeaders } from '../../packages/core/src/provider'
import claudeLocal from '../connectors/claude-local.json'
import DEFAULT_PRE_PROMPT from './pre-prompt.txt'
import { FLISK_PROVIDER_LABEL } from '../astryx/models'
import { FLISK_AI_URL } from './flisk-login'

export { DEFAULT_PRE_PROMPT }
export const PRE_PROMPT_MAX = 8000

export interface ProviderPreset {
  id: string
  label: string
  baseUrl: string
  model: string
  /** Key file name, next to the flisk inference key file. Empty for an outside agent, which has no key here. */
  keyFile: string
  /** True for a program on this computer that runs the whole turn itself. Off unless the launcher turns it on. */
  agent?: boolean
  /** The person's own ChatGPT plan (ADR-182): a sign-in instead of a key, a fixed address, and the Responses API. */
  plan?: boolean
  /** One of the person's AI accounts, which Flisk Inference keeps (ADR-190). It has no key and no address of its own here. */
  account?: boolean
}

/** Where Flisk Inference sends calls on to one of the person's AI accounts. The Flisk key goes there, and no other key. */
export const accountUrl = (id: string) => `${FLISK_AI_URL}/providers/${id}/v1`
export const isAccountUrl = (url: string) => url.startsWith(`${FLISK_AI_URL}/providers/`)
/** Inference's name for a provider of this app. Nexus is a Fireworks key (ADR-136). */
export const accountId = (id: string) => (id === 'nexus' ? 'fireworks' : id)

/** The models of "Claude (this computer)", from its connector file. */
export const CLAUDE_MODELS: readonly string[] = readDefinition(claudeLocal).models

export const PRESETS: readonly ProviderPreset[] = [
  { id: 'flisk', label: FLISK_PROVIDER_LABEL, baseUrl: 'https://inference.flisk.si', model: 'flisk-wolf-chat', keyFile: 'key' },
  // Nexus routes Claude Code and other tools to Fireworks models; its key is a Fireworks API key (ADR-130).
  { id: 'nexus', label: 'Nexus (Fireworks)', baseUrl: 'https://api.fireworks.ai/inference', model: '', keyFile: 'nexus-key' },
  // Its chat completions address, which serves every Go model, also those that speak another API: opencode.ai/docs/console/harnesses.
  { id: 'opencode-go', label: 'OpenCode Go', baseUrl: 'https://opencode.ai/inference/go/openai/v1', model: '', keyFile: 'opencode-key' },
  // Only as an AI account (ADR-190). "openrouter/free" picks a free model that can do what the request needs.
  { id: 'openrouter', label: 'OpenRouter', baseUrl: accountUrl('openrouter'), model: 'openrouter/free', keyFile: 'key', account: true },
  { id: 'chatgpt', label: 'ChatGPT plan', baseUrl: 'https://api.openai.com/v1', model: '', keyFile: 'chatgpt-key', plan: true },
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
  /** Say Flisk Code made the commits, pull requests and issues it writes. On unless turned off. */
  attribution: boolean
  /** Text added to every task's instructions (ADR-152). null: the default from pre-prompt.txt; '' sends nothing. */
  prePrompt: string | null
  /** Tokens at which a task is warned, and stopped (ADR-166). Absent: the default; 0: off. */
  tokenWarn?: number
  tokenStop?: number
  /** The token cap of a new Factory run. Unset or 0: Factory's own (ADR-177). */
  factoryTokens?: number
  /** The most history one request may carry, in tokens. Unset or 0: what the model takes (ADR-174). */
  historyTokens?: number
  /** Names of environment variables that commands may see, besides the built-in list (ADR-175). */
  allowEnv?: string[]
  /** The mode a new task starts in. Absent or unknown: Co-pilot ('ask'). */
  defaultMode: DefaultMode
  /** An Auto-Factory run starts its own plan. Absent: on. */
  factoryAutoStart?: boolean
  /** The mode a goal proposed without one (the agent API) is planned in. Absent: auto. */
  factoryMode?: 'auto' | 'co'
  /** Rebuild from a newer main and relaunch while nothing is working. Absent: on. */
  autoUpdate?: boolean
  /** Desktop notifications, on a Mac. Absent: on. */
  notify?: boolean
  /** Offers "Continue with ChatGPT" (ADR-182). Absent: off, because no sign-in with a real plan was ever seen working. */
  chatgptPlan?: true
  /** The saved file was damaged, so `active` is only the default: nothing is sent until the person picks a provider (ADR-172). */
  unconfirmed?: true
}

export const DEFAULT_MODES = ['ask', 'autopilot', 'babysit', 'factory-co', 'factory-auto'] as const
export type DefaultMode = (typeof DEFAULT_MODES)[number]

const MODEL_PATTERN = /^[\w./:@+-]{0,120}$/

// Providers that this version does not name, but Flisk Inference offers. A new one there needs no new release here.
let offered: ProviderPreset[] = []
/** Takes over the providers of Inference's list that this app does not know by itself. */
export function offerAccounts(rows: readonly { provider: string; name: string }[]): void {
  offered = rows.filter((r) => !PRESETS.some((p) => accountId(p.id) === r.provider)).map((r) => ({ id: r.provider, label: r.name, baseUrl: accountUrl(r.provider), model: '', keyFile: 'key', account: true }))
}
export const allPresets = (): readonly ProviderPreset[] => [...PRESETS, ...offered]

export function presetOf(id: unknown): ProviderPreset | null {
  return allPresets().find((p) => p.id === id) ?? null
}

export function defaultSettings(launch: { baseUrl?: string; model?: string } = {}): Settings {
  const providers: Record<string, ProviderState> = {}
  for (const p of PRESETS) providers[p.id] = { baseUrl: p.baseUrl, model: p.model }
  // The launcher's flags set the first provider only (the flisk inference default), as before.
  if (launch.baseUrl) providers.flisk = { ...providers.flisk, baseUrl: launch.baseUrl }
  if (launch.model) providers.flisk = { ...providers.flisk, model: launch.model }
  return { active: PRESETS[0].id, providers, attribution: true, prePrompt: null, defaultMode: 'ask' }
}

export const tokenCeilings = (s: Pick<Settings, 'tokenWarn' | 'tokenStop'>) => ({ warn: s.tokenWarn ?? 25_000_000, stop: s.tokenStop ?? 75_000_000 })

/** Checks one provider's fields. Missing fields keep the current value. */
export function validateProvider(input: { baseUrl?: unknown; model?: unknown }, current: ProviderState, id?: string): { ok: true; value: ProviderState } | { ok: false; error: string } {
  const baseUrl = input.baseUrl === undefined ? current.baseUrl : String(input.baseUrl).trim()
  const model = input.model === undefined ? current.model : String(input.model).trim()
  // An outside agent has no URL. Whatever was sent or saved before is dropped.
  if (presetOf(id)?.agent) {
    return CLAUDE_MODELS.includes(model) ? { ok: true, value: { baseUrl: '', model } } : { ok: false, error: `model must be one of: ${CLAUDE_MODELS.join(', ')}` }
  }
  // A sign-in is only ever sent to the service it came from. An AI account has one address, at Inference.
  const url = checkBaseUrl(presetOf(id)?.plan || presetOf(id)?.account ? presetOf(id)!.baseUrl : baseUrl)
  if (!url.ok) return { ok: false, error: url.error }
  if (isAccountUrl(url.value) && url.value !== accountUrl(accountId(String(id)))) return { ok: false, error: 'that address belongs to another provider' }
  if (!MODEL_PATTERN.test(model)) return { ok: false, error: 'invalid model id' }
  // The Go address that Flisk Code saved up to 0.6.0. OpenCode's docs no longer name it.
  const old = id === 'opencode-go' && /^https:\/\/opencode\.ai\/zen\/go(?:\/v1)?$/.test(url.value)
  return { ok: true, value: { baseUrl: old ? presetOf(id)!.baseUrl : url.value, model } }
}

/** Checks a whole update: the active provider and any provider fields. */
export function validateSettings(input: { active?: unknown; attribution?: unknown; prePrompt?: unknown; defaultMode?: unknown; factoryAutoStart?: unknown; factoryMode?: unknown; autoUpdate?: unknown; notify?: unknown; tokenWarn?: unknown; tokenStop?: unknown; factoryTokens?: unknown; historyTokens?: unknown; allowEnv?: unknown; chatgptPlan?: unknown; providers?: Record<string, { baseUrl?: unknown; model?: unknown }> }, current: Settings): { ok: true; value: Settings } | { ok: false; error: string } {
  const active = input.active === undefined ? current.active : String(input.active)
  if (input.chatgptPlan !== undefined && typeof input.chatgptPlan !== 'boolean') return { ok: false, error: 'chatgptPlan must be true or false' }
  const chatgptPlan = input.chatgptPlan ?? current.chatgptPlan === true
  const chosen = presetOf(active)
  if (!chosen || (chosen.plan && !chatgptPlan)) return { ok: false, error: 'unknown provider' }
  if (input.attribution !== undefined && typeof input.attribution !== 'boolean') return { ok: false, error: 'attribution must be true or false' }
  const attribution = input.attribution ?? current.attribution !== false
  if (input.prePrompt !== undefined && input.prePrompt !== null && (typeof input.prePrompt !== 'string' || input.prePrompt.length > PRE_PROMPT_MAX)) return { ok: false, error: `prePrompt must be text of at most ${PRE_PROMPT_MAX} characters, or null for the default` }
  const prePrompt = input.prePrompt === undefined ? current.prePrompt ?? null : (input.prePrompt as string | null)
  if (input.defaultMode !== undefined && !DEFAULT_MODES.includes(input.defaultMode as DefaultMode)) return { ok: false, error: `defaultMode must be one of: ${DEFAULT_MODES.join(', ')}` }
  const defaultMode = (input.defaultMode as DefaultMode | undefined) ?? current.defaultMode ?? 'ask'
  if (input.factoryAutoStart !== undefined && typeof input.factoryAutoStart !== 'boolean') return { ok: false, error: 'factoryAutoStart must be true or false' }
  const factoryAutoStart = input.factoryAutoStart ?? current.factoryAutoStart !== false
  if (input.factoryMode !== undefined && input.factoryMode !== 'auto' && input.factoryMode !== 'co') return { ok: false, error: 'factoryMode must be auto or co' }
  const factoryMode: 'auto' | 'co' = (input.factoryMode as 'auto' | 'co' | undefined) ?? (current.factoryMode === 'co' ? 'co' : 'auto')
  if (input.autoUpdate !== undefined && typeof input.autoUpdate !== 'boolean') return { ok: false, error: 'autoUpdate must be true or false' }
  const autoUpdate = input.autoUpdate ?? current.autoUpdate !== false
  if (input.notify !== undefined && typeof input.notify !== 'boolean') return { ok: false, error: 'notify must be true or false' }
  const notify = input.notify ?? current.notify !== false
  const providers = { ...current.providers }
  for (const [id, fields] of Object.entries(input.providers ?? {})) {
    if (!presetOf(id)) return { ok: false, error: 'unknown provider' }
    const checked = validateProvider(fields ?? {}, providers[id] ?? { baseUrl: presetOf(id)!.baseUrl, model: presetOf(id)!.model }, id)
    if (!checked.ok) return checked
    providers[id] = checked.value
  }
  const ceilings: Pick<Settings, 'tokenWarn' | 'tokenStop' | 'factoryTokens' | 'historyTokens'> = {}
  for (const key of ['tokenWarn', 'tokenStop', 'factoryTokens', 'historyTokens'] as const) {
    const v = input[key] === undefined ? current[key] : input[key]
    if (v === undefined) continue
    if (!Number.isSafeInteger(v) || (v as number) < 0) return { ok: false, error: `${key} must be a whole number of tokens, 0 for off` }
    ceilings[key] = v as number
  }
  const allowEnv = input.allowEnv ?? current.allowEnv ?? []
  if (!Array.isArray(allowEnv) || allowEnv.length > 50 || !allowEnv.every((n) => typeof n === 'string')) return { ok: false, error: 'allowEnv must be a list of at most 50 variable names' }
  const refused = allowEnv.map(envNameRefusal).find(Boolean)
  if (refused) return { ok: false, error: refused }
  return { ok: true, value: { active, providers, attribution, prePrompt, defaultMode, factoryAutoStart, factoryMode, autoUpdate, notify, ...ceilings, ...(chatgptPlan ? { chatgptPlan: true as const } : {}), ...(allowEnv.length ? { allowEnv: [...new Set(allowEnv as string[])] } : {}), ...(current.unconfirmed && input.active === undefined ? { unconfirmed: true } : {}) } }
}

/** The saved settings. A damaged file is set aside, and then `unconfirmed` holds until the person picks a provider. */
export function loadSettings(path: string, fallback: Settings): Settings {
  const had = existsSync(path)
  const got = readState(path, (v) => (v && typeof v === 'object' && !Array.isArray(v) ? settingsFrom(v, fallback) : undefined))
  if (got || !had) return got ?? fallback
  const lost: Settings = { ...fallback, unconfirmed: true }
  // Saved, so that a restart does not forget it.
  try { saveSettings(path, lost) } catch { /* said again by the next start */ }
  return lost
}

function settingsFrom(v: { unconfirmed?: unknown; active?: unknown; attribution?: unknown; prePrompt?: unknown; defaultMode?: unknown; factoryAutoStart?: unknown; factoryMode?: unknown; autoUpdate?: unknown; notify?: unknown; tokenWarn?: unknown; tokenStop?: unknown; factoryTokens?: unknown; historyTokens?: unknown; allowEnv?: unknown; chatgptPlan?: unknown; providers?: Record<string, { baseUrl?: unknown; model?: unknown }> }, fallback: Settings): Settings {
  if (v.unconfirmed === true) fallback = { ...fallback, unconfirmed: true }
  const checked = validateSettings(v.unconfirmed === true ? { ...v, active: undefined } : v, fallback)
  if (checked.ok) return checked.value
  // One bad entry (a model a newer version no longer lists, a hand edit) must not reset every provider.
  let kept = fallback
  for (const [id, fields] of Object.entries(v.providers ?? {})) {
    const one = validateSettings({ providers: { [id]: fields } }, kept)
    if (one.ok) kept = one.value
  }
  const plan = validateSettings({ chatgptPlan: v.chatgptPlan }, kept)
  if (plan.ok) kept = plan.value
  const active = validateSettings({ active: v.active }, kept)
  // The chosen provider is not one this version knows: the default must not take its place unseen.
  kept = active.ok ? active.value : { ...kept, unconfirmed: true }
  const flag = validateSettings({ attribution: v.attribution }, kept)
  if (flag.ok) kept = flag.value
  for (const one of [{ prePrompt: v.prePrompt }, { defaultMode: v.defaultMode }, { factoryAutoStart: v.factoryAutoStart }, { factoryMode: v.factoryMode }, { autoUpdate: v.autoUpdate }, { notify: v.notify }, { tokenWarn: v.tokenWarn }, { tokenStop: v.tokenStop }, { factoryTokens: v.factoryTokens }, { historyTokens: v.historyTokens }, { allowEnv: v.allowEnv }]) {
    const next = validateSettings(one, kept)
    if (next.ok) kept = next.value
  }
  return kept
}

/** The text that reaches the model: the person's own, or the default. Empty means nothing is added. */
export function prePromptOf(s: Pick<Settings, 'prePrompt'>): string {
  return (s.prePrompt ?? DEFAULT_PRE_PROMPT).trim()
}

export function saveSettings(path: string, value: Settings): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

const isFreeId = (id: string) => id === 'openrouter/free' || id.endsWith(':free')

const NON_CHAT_MODEL_RE = /(?:^|[-_/:])(embed(?:ding)?|rerank(?:er)?)(?:[-_/:]|$)/i

function isChatModel(m: { id?: unknown; supports_chat?: unknown; type?: unknown }): boolean {
  const id = String(m.id ?? '')
  if (!/^[\w./:@+-]{1,120}$/.test(id)) return false
  if (m.supports_chat === false) return false
  if (typeof m.type === 'string' && /^(embed|rerank|image|video|audio|speech|realtime|transcri|moderation|decision)/i.test(m.type)) return false
  return !NON_CHAT_MODEL_RE.test(id)
}

// The provider's model ids. The key goes only as a bearer header; redirects are refused; the reply carries ids only.
// The context window each model reported in its provider's list, by base URL and model id. Providers name it differently.
const contexts = new Map<string, number>()
const CONTEXT_FIELDS = ['context_length', 'context_window', 'max_context_length', 'max_model_len', 'max_input_tokens']
export const contextOf = (baseUrl: string, model: string): number | undefined => contexts.get(`${baseUrl} ${model}`)

export async function listModels(baseUrl: string, key: string, f: typeof fetch = fetch): Promise<string[]> {
  const res = await f(apiUrl(baseUrl, 'models'), {
    headers: { authorization: `Bearer ${key}`, ...clientHeaders(baseUrl) },
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
  })
  if (!res.ok) throw Object.assign(new Error(`provider answered ${res.status}`), { status: res.status })
  const raw = (await res.json()) as { data?: Array<{ id?: unknown; supports_chat?: unknown; type?: unknown }>; models?: Array<{ slug?: unknown; visibility?: unknown }> }
  // A ChatGPT plan lists `models` with a `slug`; those not for a picker say so.
  const body = raw.models && !raw.data ? { data: raw.models.filter((m) => m.visibility === 'list').map((m) => ({ ...m, id: m.slug }) as NonNullable<typeof raw.data>[number]) } : raw
  for (const m of body.data ?? []) {
    const all = m as Record<string, unknown>
    // OpenCode puts it under `limit`.
    const size = [...CONTEXT_FIELDS.map((f) => all[f]), (all.limit as { context?: unknown } | undefined)?.context].find((v) => Number.isSafeInteger(v) && (v as number) > 0)
    if (size) contexts.set(`${baseUrl} ${String(m.id)}`, size as number)
  }
  const ids = (body.data ?? []).filter(isChatModel).map((m) => String(m.id))
  // OpenRouter lists hundreds: the free ones come first.
  if (baseUrl === accountUrl('openrouter')) ids.sort((a, b) => Number(isFreeId(b)) - Number(isFreeId(a)))
  return ids.slice(0, 500)
}

export interface CatalogEntry { id: string; name: string; provider: string; providerName: string; description: string; price: string; free: boolean; model: string }

// flisk-inference's public model catalog. No key is sent: paid entries run on the user's own provider key,
// saved on inference.flisk.si, so Flisk Code only lists them. Text fields are capped; anything odd is dropped.
export async function listCatalog(baseUrl: string, f: typeof fetch = fetch): Promise<CatalogEntry[]> {
  const res = await f(apiUrl(baseUrl, 'catalog'), { redirect: 'error', signal: AbortSignal.timeout(15000) })
  if (!res.ok) throw new Error(`catalog answered ${res.status}`)
  const body = (await res.json()) as { data?: Array<Record<string, unknown>> }
  const s = (v: unknown, n: number) => String(v ?? '').slice(0, n)
  return (body.data ?? [])
    .map((m) => ({ id: s(m.id, 120), name: s(m.name, 80), provider: s(m.provider, 40), providerName: s(m.providerName, 40), description: s(m.description, 240), price: s(m.price, 8), free: m.free === true, model: s(m.model, 120) }))
    .filter((m) => /^[\w./:@+-]{1,120}$/.test(m.id) && m.name !== '')
    .slice(0, 200)
}
