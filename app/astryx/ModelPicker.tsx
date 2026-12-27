// @ts-nocheck
// Spec item 6: model picker. An Astryx Popover with a rail of providers beside an inline CommandPalette (search, arrows,
// Enter, Escape). A company mark on every row. Selector was not enough: its search matches the label only.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@astryxdesign/core/Button'
import { CommandPalette, CommandPaletteInput } from '@astryxdesign/core/CommandPalette'
import { Popover } from '@astryxdesign/core/Popover'
import { useToast } from '@astryxdesign/core/Toast'
import { ArrowTopRightOnSquareIcon, CheckIcon, ChevronDownIcon, ComputerDesktopIcon, CpuChipIcon, PlusIcon, Squares2X2Icon } from '@heroicons/react/24/outline'
import { DEMO, openApprovals } from './agent'
import { LOGOS } from './logos'
import { buildRows, companyOf, searchRows } from './models'
import { call } from '../web/api.js'
import { composing } from '../web/keyboard-wire.js'

const keyFetch = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })

function Mark({ company, kind }) {
  const logo = LOGOS[company]
  return (
    <span className={`fl-mark is-${kind}`} aria-hidden="true">
      {logo ? (
        <svg viewBox={logo.viewBox} width="16" height="16" className={company === 'flisk' ? 'is-line' : undefined} fillRule={logo.evenOdd ? 'evenodd' : undefined}>
          {logo.d.map((d, i) => <path key={i} d={d} />)}
        </svg>
      ) : <CpuChipIcon width="16" height="16" />}
      {kind === 'local' && <ComputerDesktopIcon width="10" height="10" className="fl-mark-badge" />}
    </span>
  )
}

export function ModelPicker({ label, onChanged, onOpenSettings, openSignal = 0 }) {
  const toast = useToast()
  const [isOpen, setOpen] = useState(false)
  const [status, setStatus] = useState(null)
  const [catalog, setCatalog] = useState(null)
  // Each keyed provider's own model list (OpenCode Go, Nexus), by provider id.
  const [providerModels, setProviderModels] = useState({})
  // The providers asked for their list since the picker was opened.
  const asked = useRef(new Set())
  const [rail, setRail] = useState('all')
  const search = useRef(null)
  // The composer's /model command opens this picker.
  useEffect(() => { if (openSignal) setOpen(true) }, [openSignal])
  // The search field takes the focus, not the first provider in the rail.
  useEffect(() => {
    if (!isOpen) { setRail('all'); return }
    const frame = requestAnimationFrame(() => search.current?.focus())
    return () => cancelAnimationFrame(frame)
  }, [isOpen])
  const loadStatus = () => {
    if (!DEMO) call(keyFetch, '/api/status').then((r) => { if (r?.ok) setStatus(r.body) }).catch(() => {})
  }
  useEffect(loadStatus, [label])
  useEffect(() => { if (isOpen) loadStatus() }, [isOpen])
  // The public model list is fetched when the picker opens, or at once when the closed button needs a Flisk model's name.
  useEffect(() => {
    if (DEMO || !(isOpen || status?.active === 'flisk')) return
    if (!catalog?.length) call(keyFetch, '/api/catalog').then((r) => setCatalog(r?.ok && Array.isArray(r.body?.models) ? r.body.models : [])).catch(() => setCatalog([]))
  }, [isOpen, status?.active])
  const providers = status?.providers ?? []
  // A provider with a saved key lists its models from its own /v1/models; Flisk's list comes from the catalog.
  const keyed = providers.filter((p) => p.hasKey && !p.agent && p.id !== 'flisk')
  useEffect(() => {
    if (!isOpen) { asked.current.clear(); return }
    for (const p of keyed) {
      // A list that did not load is asked for again the next time the picker opens.
      if (providerModels[p.id]?.length || asked.current.has(p.id)) continue
      asked.current.add(p.id)
      const save = (models) => setProviderModels((m) => ({ ...m, [p.id]: models }))
      call(keyFetch, `/api/models?provider=${encodeURIComponent(p.id)}`).then((r) => save(r?.ok && Array.isArray(r.body?.models) ? r.body.models : [])).catch(() => save([]))
    }
  }, [isOpen, providers])

  const rows = useMemo(() => buildRows(providers, catalog ?? [], providerModels), [status, catalog, providerModels])
  const value = status ? `${status.active}/${status.model}` : ''
  const current = rows.find((r) => r.id === value)
  const name = current?.label ?? status?.model ?? label ?? 'Model'
  // OpenAI asks that a person always sees when their own plan is in use (ADR-182).
  const currentLabel = providers.find((p) => p.id === status?.active)?.plan && status?.model ? `ChatGPT plan: ${name}` : name
  const local = providers.find((p) => p.agent)

  const source = useMemo(() => {
    const items = (list) => list.map((r) => ({ id: r.id, label: r.label, auxiliaryData: { group: r.group, row: r } }))
    const shown = rail === 'all' ? rows : rows.filter((r) => r.provider === rail)
    // A search always looks through every provider.
    return { bootstrap: () => items(shown), search: (q) => items(searchRows(q.trim() ? rows : shown, q)) }
  }, [rows, rail])

  // A login that is off is turned on by the person on the approvals page (ADR-125), never from here. Once it is, the
  // model they picked is selected.
  const [wanted, setWanted] = useState(null)
  const say = (body, type) => toast({ body, type, uniqueID: 'model' })
  const select = async (r) => {
    const p = providers.find((x) => x.id === r.provider)
    const res = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ active: r.provider, providers: { [r.provider]: { model: r.model } } }) }).catch(() => null)
    if (!res?.ok) { console.error('model switch failed', res); say(res?.body?.error ? `Could not switch model: ${res.body.error}` : `Could not switch model (${res?.status ?? 'network'}). Try again.`, 'error'); return }
    loadStatus()
    onChanged()
  }
  useEffect(() => {
    if (!wanted) return
    const timer = setInterval(async () => {
      const res = await call(keyFetch, '/api/status').catch(() => null)
      const p = res?.ok && res.body.providers.find((x) => x.id === wanted.provider)
      if (!p || p.pending) return
      setWanted(null)
      if (p.off) { setStatus(res.body); say(`${p.label} stays off.`) } else void select(wanted)
    }, 1000)
    return () => clearInterval(timer)
  }, [wanted])
  const turnOn = async (r) => {
    const res = await call(keyFetch, '/api/ai-login', { method: 'POST' }).catch(() => null)
    if (!res?.ok) { say('Could not ask to turn it on. Try again.', 'error'); return }
    setWanted(r)
    openApprovals?.()
    say(`To turn on Claude, confirm it on the approvals page ${openApprovals ? '(⇧⌘A).' : '(the “approvals:” link in your terminal).'}`)
    loadStatus()
  }

  const choose = async (next) => {
    const r = rows.find((x) => x.id === next)
    if (!r) return
    if (r.off) return turnOn(r)
    if (r.kind === 'key') { window.open('https://inference.flisk.si/?section=model', '_blank', 'noopener'); return }
    if (r.kind === 'settings') { onOpenSettings?.(); return }
    await select(r)
  }

  const missing = keyed.filter((p) => providerModels[p.id]?.length === 0).map((p) => p.label)
  const notice = catalog === null || keyed.some((p) => providerModels[p.id] === undefined) ? 'Loading models…' : missing.length ? `Could not load the models of ${missing.join(' and ')}. Settings says why.` : !catalog.length ? 'Could not load the model list.' : ''
  const rails = [...new Map(rows.map((r) => [r.provider, r])).values()]
  const palette = (
    <CommandPalette
      isInline isOpen={isOpen} onOpenChange={setOpen} label="Models" width="100%" maxHeight="min(400px, calc(100vh - 96px))"
      className="fl-mp" searchSource={source} value={value} onValueChange={choose} emptySearchText="No model or company matches."
      emptyBootstrapText={notice || 'No models.'}
      input={<CommandPaletteInput ref={search} placeholder="Search models or companies" onChange={(e) => { if (e.target.value && rail !== 'all') setRail('all') }} />}
      renderItem={(item, isSelected) => {
        const r = item.auxiliaryData.row
        return (
          <span className={`fl-mp-row is-${r.kind}`}>
            <Mark company={r.company} kind={r.kind} />
            <span className="fl-mp-name">{r.label}</span>
            {r.meta && <span className="fl-mp-meta">{r.meta}</span>}
            {r.kind === 'key' && <ArrowTopRightOnSquareIcon width="14" height="14" className="fl-mp-end" aria-label="opens inference.flisk.si" />}
            {isSelected && <CheckIcon width="16" height="16" className="fl-mp-check" aria-label="current" />}
          </span>
        )
      }}
      footer={
        <div className="fl-mp-foot">
          <Button label="Add a provider" variant="ghost" size="sm" icon={<PlusIcon width="14" height="14" />} onClick={() => { setOpen(false); onOpenSettings?.() }} />
          {notice && rows.length > 0 && <span className="fl-mp-meta" role="status">{notice}</span>}
          {local && <Button label="About the login on this computer" variant="ghost" size="sm" tooltip={local.note} onClick={() => say(local.note)} icon={<ComputerDesktopIcon width="14" height="14" />}>About my login</Button>}
        </div>
      }
    />
  )

  // The palette highlights nothing after typing, so Enter would do nothing: it takes the first match.
  const takeFirst = (e) => {
    const box = search.current
    if (e.key !== 'Enter' || composing(e) || e.target !== box || !box.value.trim() || box.getAttribute('aria-activedescendant')) return
    e.preventDefault()
    e.currentTarget.querySelector('[role="option"]')?.click()
  }
  const pick = (id) => { setRail(id); search.current?.focus() }
  const railButton = (id, name, mark) => (
    <button key={id} type="button" aria-pressed={rail === id} title={name} onClick={() => pick(id)}>{mark}<span className="fl-mp-rail-name">{name}</span></button>
  )

  return (
    <Popover
      label="Choose model" placement="above" alignment="end" padding={0} hasCloseButton={false} isOpen={isOpen} onOpenChange={setOpen} hasAutoFocus={false}
      width="min(540px, calc(100vw - 24px))"
      content={!isOpen ? null : (
        <div className="fl-mp-split" onKeyDownCapture={takeFirst}>
          <div className="fl-mp-rail" role="group" aria-label="Providers">
            {railButton('all', 'All', <span className="fl-mark"><Squares2X2Icon width="16" height="16" /></span>)}
            {rails.map((r) => railButton(r.provider, r.providerName, <Mark company={r.kind === 'local' ? r.company : companyOf('', r.provider)} kind={r.kind} />))}
          </div>
          {palette}
        </div>
      )}
    >
      <Button label={`Model: ${currentLabel}`} title={`Model: ${currentLabel}`} variant="ghost" size="sm" className="fl-mp-btn"
        icon={status ? <Mark company={current?.company ?? companyOf(status.model, status.active)} kind={current?.kind ?? 'use'} /> : undefined}
        endContent={<ChevronDownIcon width="12" height="12" />}>
        <span className="fl-mp-long">{currentLabel}</span><span className="fl-mp-short">{currentLabel.replace(/^(Claude|Flisk) /, '')}</span>
      </Button>
    </Popover>
  )
}
