// What the model picker lists, built from /api/status, /api/catalog and each keyed provider's own model list. No React
// here, so the grouping, the company behind each model and the search are tested on their own.

export const LOCAL = 'On this computer'
export const FLISK_PROVIDER_LABEL = 'Free with Flisk'
export const FREE = FLISK_PROVIDER_LABEL
export const KEYED = 'Needs your API key'

/** Map a raw model id to its catalog display label when known, so Settings and the picker share one name (#132). */
export function modelOption(model: string, catalog: readonly CatalogModel[] = []): string | { value: string; label: string } {
  const match = catalog.find((entry) => entry.model === model)
  return match ? { value: model, label: match.name } : model
}

// Settings only offers the models Flisk actually serves for chat. Its /v1/models endpoint also exposes the
// specialised service models (flisk-wolf, flisk-wolf-large, flisk-wolf-vision), which are not chat models.
export function settingsModelOptions(provider: string, models: readonly string[] = [], catalog: readonly CatalogModel[] = [], current: string = ''): Array<string | { value: string; label: string }> {
  const listed = provider === 'flisk'
    ? catalog.filter((entry) => entry.free).map((entry) => entry.model)
    : [...models]
  const ids = current && !listed.includes(current) ? [...listed, current] : listed
  return ids.map((model) => (provider === 'flisk' ? modelOption(model, catalog) : model))
}

// Why a provider's model list is missing, from the status it answered with (none: it could not be reached).
export function listProblem(provider: string, status?: number): string {
  if (provider === 'flisk') return 'Could not load the list of models.'
  if (provider === 'chatgpt' && (status === 401 || status === 403)) return `OpenAI did not open this plan to Flisk Code (${status}). Sign in again, or check your plan at chatgpt.com.`
  if (status === 403) return 'The provider does not let this key in (403). Check that your plan and region include it, or paste another key.'
  if (status === 401) return `The provider refused the saved key (${status}). Paste a new key.`
  if (status === 402) return 'The provider asks for payment (402): its account needs credit or a payment method. Check billing on the provider\'s site.'
  if (status === 404) return 'There is no list of models at this address (404). Check the base URL.'
  if (status) return `The provider could not send its list of models (${status}). Try again later.`
  return 'Could not reach the provider to list its models. Check the base URL and your connection.'
}

// Company id -> the words a person may search it by. The first is the name shown.
const COMPANIES: Record<string, string[]> = {
  flisk: ['Flisk'],
  anthropic: ['Anthropic', 'Claude'],
  openai: ['OpenAI', 'ChatGPT'],
  amazon: ['Amazon', 'AWS', 'Bedrock'],
  opencode: ['OpenCode', 'Zen'],
  nexus: ['Nexus', 'Fireworks'],
  openrouter: ['OpenRouter'],
  deepseek: ['DeepSeek'],
  qwen: ['Qwen', 'Alibaba'],
  moonshot: ['Moonshot', 'Kimi'],
  zai: ['Z.ai', 'Zhipu', 'GLM'],
  minimax: ['MiniMax'],
  google: ['Google', 'Gemini', 'Gemma'],
  mistral: ['Mistral'],
  meta: ['Meta', 'Llama'],
  xai: ['xAI', 'Grok'],
}

// The maker of a model, read from its id. A reseller (OpenCode, Bedrock) lists other companies' models.
const MAKERS: Array<[RegExp, string]> = [
  [/^claude/, 'anthropic'], [/^(gpt|o\d)/, 'openai'], [/^deepseek/, 'deepseek'], [/^qwen/, 'qwen'], [/^(kimi|moonshot)/, 'moonshot'],
  [/^glm/, 'zai'], [/^minimax/, 'minimax'], [/^(gemini|gemma)/, 'google'], [/^(mistral|devstral|codestral)/, 'mistral'], [/^llama/, 'meta'],
  [/^grok/, 'xai'], [/^amazon\./, 'amazon'], [/^flisk/, 'flisk'],
]
const PROVIDER_MARK: Record<string, string> = { chatgpt: 'openai', bedrock: 'amazon', 'opencode-go': 'opencode' }

export function companyOf(model: string, provider: string): string {
  const id = (model.split('/').pop() ?? '').toLowerCase()
  return MAKERS.find(([re]) => re.test(id))?.[1] ?? PROVIDER_MARK[provider] ?? provider
}

export const companyName = (id: string) => COMPANIES[id]?.[0] ?? id

export interface Row {
  id: string
  label: string
  /** Logo id of the model's maker. */
  company: string
  group: string
  /** Who serves it, for the provider rail. */
  provider: string
  providerName: string
  kind: 'local' | 'use' | 'key' | 'settings'
  /** Short text at the end of the row: the price tier, or what is missing. */
  meta?: string
  /** A login that is off: picking it asks to turn it on. */
  off?: boolean
  model?: string
  search: string
}

export interface Provider { id: string; label: string; plan?: boolean; agent?: boolean; hasKey?: boolean; models?: string[]; note?: string; baseUrl?: string; off?: boolean; pending?: boolean; canTurnOff?: boolean; signIn?: boolean }
export interface CatalogModel { id: string; name: string; provider: string; providerName: string; price: string; free: boolean; model: string }

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

/** `providerModels` holds each keyed provider's model list, fetched from its own `/v1/models`, by provider id. */
export function buildRows(providers: Provider[], catalog: CatalogModel[], providerModels: Record<string, string[]> = {}): Row[] {
  const rows: Row[] = []
  const add = (r: Omit<Row, 'search'>) => {
    const words = [r.label, r.model ?? '', r.providerName, r.group, r.kind === 'local' ? 'login local' : '', ...(COMPANIES[r.company] ?? [r.company]), ...(COMPANIES[PROVIDER_MARK[r.provider] ?? r.provider] ?? [])]
    rows.push({ ...r, search: words.join(' ').toLowerCase() })
  }
  // `agent` marks a program on this computer, with its own sign-in. Its models come from the connector file.
  for (const p of providers.filter((x) => x.agent)) {
    const short = p.label.replace(/ \(.*\)$/, '')
    for (const m of p.models ?? []) {
      add({ id: `${p.id}/${m}`, label: `${short} ${capital(m)}`, company: companyOf(short.toLowerCase(), p.id), group: LOCAL, provider: p.id, providerName: 'This computer', kind: 'local', model: m, off: p.off, meta: p.hasKey === false ? 'not installed' : p.pending ? 'waiting for you' : p.off ? 'off · turn on' : undefined })
    }
  }
  for (const m of catalog.filter((x) => x.free)) {
    add({ id: `flisk/${m.model}`, label: m.name, company: companyOf(m.model, 'flisk'), group: FREE, provider: 'flisk', providerName: 'Flisk', kind: 'use', model: m.model })
  }
  // Every other provider keeps its key here and lists its own models (OpenCode Go, Nexus). Flisk's list comes from its catalog.
  const keyed = providers.filter((x) => !x.agent && x.id !== 'flisk')
  for (const p of keyed.filter((x) => x.hasKey)) {
    // Fireworks ids are paths ("accounts/fireworks/models/..."); the last part is the name a person reads. The same
    // name can appear twice under different paths ("auto" and "accounts/fireworks/models/auto"), so the first wins.
    const seen = new Set<string>()
    for (const m of providerModels[p.id] ?? []) {
      const label = m.slice(m.lastIndexOf('/') + 1)
      if (seen.has(label)) continue
      seen.add(label)
      add({ id: `${p.id}/${m}`, label, company: companyOf(m, p.id), group: p.label, provider: p.id, providerName: p.label, kind: 'use', model: m })
    }
  }
  for (const m of catalog.filter((x) => !x.free)) {
    // A catalog entry with no model stands for "whatever else this provider has".
    const label = m.model ? m.name.replace(/ \([^)]*\)$/, '') : `More ${m.providerName} models`
    add({ id: `key/${m.provider}/${m.id}`, label, company: companyOf(m.model, m.provider), group: KEYED, provider: m.provider, providerName: m.providerName, kind: 'key', meta: m.model ? m.price : undefined })
  }
  for (const p of keyed.filter((x) => !x.hasKey)) {
    add({ id: `add/${p.id}`, label: p.label, company: companyOf('', p.id), group: KEYED, provider: p.id, providerName: p.label, kind: 'settings', meta: p.plan || p.signIn ? 'sign in in Settings' : 'add in Settings' })
  }
  return rows
}

/** Every word of the query must appear in the row's name, model id, company or group. */
export function searchRows(rows: Row[], query: string): Row[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  return rows.filter((r) => words.every((w) => r.search.includes(w)))
}

/** The composer command `/model`, whole message only: `null` when the text is something else. */
export function modelCommand(text: string): { target: string } | null {
  const hit = /^\/model(?:\s(.*))?$/i.exec(text.trim())
  return hit ? { target: (hit[1] ?? '').trim() } : null
}

/** The provider a person meant: its id, or one of its label's words ("nexus", "fireworks", "opencode"). */
export function providerFor(providers: Provider[], word: string): Provider | null {
  const q = word.trim().toLowerCase()
  if (!q) return null
  return (
    providers.find((p) => p.id.toLowerCase() === q) ??
    providers.find((p) => p.label.toLowerCase().split(/[^a-z0-9]+/).includes(q)) ??
    providers.find((p) => p.label.toLowerCase().includes(q)) ??
    null
  )
}

export function liveMessage(a: { running?: boolean; notice?: string; waiting?: string; failed?: string; title?: string }) {
  if (a.notice) return { text: a.notice, urgent: true }
  if (a.failed) return { text: a.failed, urgent: true }
  if (a.waiting) return { text: `Waiting for you: ${a.waiting.replace(/[.?!]$/, '')}. Decide on the approvals page.`, urgent: true }
  return { text: a.running ? `Working${a.title ? ` on ${a.title}` : ''}` : '', urgent: false }
}
