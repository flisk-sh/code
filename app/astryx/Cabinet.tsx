// @ts-nocheck
// Settings, Cabinet (ADR-188): the MCP servers kept from mcps.flisk.si. A switch here only asks; the card on the approval
// page turns a server on. Off and out need no card.
import { useEffect, useMemo, useState } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Switch } from '@astryxdesign/core/Switch'
import { Text, Heading } from '@astryxdesign/core/Text'
import { TextInput } from '@astryxdesign/core/TextInput'
import { call } from '../web/api.js'
import { DEMO, openApprovals } from './agent'
import { about, matching } from './cabinet-text'

const send = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })
const FEW = 5
// A sign-in comes back to the computer the app runs on, which in the browser version is not the person's.
const HERE = /^(127\.0\.0\.1|localhost)$/.test(location.hostname)
const web = (url) => typeof url === 'string' && url.startsWith('https://') && window.open(url, '_blank', 'noopener')

export const cabinetCall = async (body) => {
  const r = await call(send, '/api/cabinet', body && { method: 'POST', body: JSON.stringify(body) }).catch(() => null)
  return r?.ok ? r.body : { error: r?.body?.error ?? 'Flisk Code did not answer. Try again.' }
}

function Kept({ s, busy, act }) {
  const [open, setOpen] = useState(false)
  const [key, setKey] = useState(null) // null: the field is closed
  const out = !s.cannot && s.access !== 'open' && !s.account // needs an account and has none
  const signIn = async () => { const got = await act({ action: 'login', id: s.id }); web(got?.servers?.find((x) => x.id === s.id)?.login) }
  const saveKey = async () => { if (await act({ action: 'key', id: s.id, key })) setKey(null) }
  return (
    <Card padding={3}>
      <VStack gap={1} hAlign="stretch">
        <HStack gap={2} vAlign="center" hAlign="between">
          <HStack gap={2} vAlign="center">
            <Text weight="semibold">{s.name}</Text>
            {s.fresh && <Badge label="New" />}
          </HStack>
          <Switch label={`Use ${s.name}`} isLabelHidden value={s.state === 'on'} isDisabled={busy || ((!!s.cannot || out) && s.state === 'off')} onChange={() => act({ action: s.state === 'off' ? 'on' : 'off', id: s.id })} />
        </HStack>
        {s.text && <Text type="supporting" color="secondary">{s.text}</Text>}
        {s.cannot && <Text type="supporting" color="secondary">{s.cannot}</Text>}
        {s.problem && <Text type="supporting" color="error">{s.problem}</Text>}
        {s.loginError && <Text type="supporting" color="error">{s.loginError}</Text>}
        {s.login ? (
          <HStack gap={2} vAlign="center" hAlign="between">
            <Text type="supporting">Finish signing in to {s.name} in your browser.</Text>
            <HStack gap={1}>
              <Button label="Open the page again" size="sm" variant="ghost" onClick={() => web(s.login)} />
              <Button label="Cancel" aria-label={`Cancel the sign-in to ${s.name}`} size="sm" variant="ghost" isDisabled={busy} onClick={() => act({ action: 'cancel', id: s.id })} />
            </HStack>
          </HStack>
        ) : key !== null ? (
          <VStack gap={2} hAlign="stretch">
            <TextInput label={`Key for ${s.name}`} description="It stays on this computer and goes only to this server." type="password" value={key} onChange={setKey} autoComplete="off" hasAutoFocus />
            <HStack gap={1}>
              <Button label="Save key" size="sm" variant="primary" isDisabled={busy || !key.trim()} onClick={saveKey} />
              <Button label="Cancel" size="sm" variant="ghost" onClick={() => setKey(null)} />
            </HStack>
          </VStack>
        ) : !s.cannot && s.access !== 'open' && (
          <HStack gap={1}>
            {HERE && s.access === 'sign-in' && s.account !== 'key' && <Button label={s.account ? 'Sign in again' : 'Sign in'} aria-label={`Sign in to ${s.name}`} size="sm" variant={out ? 'primary' : 'ghost'} isDisabled={busy} onClick={signIn} />}
            {s.account !== 'sign-in' && <Button label={s.account ? 'Change key' : 'Paste a key'} aria-label={`Paste a key for ${s.name}`} size="sm" variant={out && (s.access === 'key' || !HERE) ? 'primary' : 'ghost'} isDisabled={busy} onClick={() => setKey('')} />}
            {s.account && <Button label={s.account === 'key' ? 'Delete key' : 'Sign out'} aria-label={`${s.account === 'key' ? 'Delete the key for' : 'Sign out of'} ${s.name}`} size="sm" variant="ghost" isDisabled={busy} onClick={() => act({ action: 'logout', id: s.id })} />}
          </HStack>
        )}
        <HStack gap={2} vAlign="center" hAlign="between">
          <Text type="supporting" color="secondary">{about(s)}</Text>
          <HStack gap={1}>
            {s.state === 'pending' && openApprovals && <Button label="Open approvals" size="sm" variant="secondary" onClick={openApprovals} />}
            {s.tools.length > 0 && <Button label={open ? 'Hide tools' : 'Show tools'} size="sm" variant="ghost" onClick={() => setOpen(!open)} />}
            <Button label="Take out" aria-label={`Take out ${s.name}`} size="sm" variant="ghost" isDisabled={busy} onClick={() => act({ action: 'remove', id: s.id })} />
          </HStack>
        </HStack>
        {open && s.tools.map((t) => <Text key={t.name} type="supporting" color="secondary"><b>{t.name}</b>{t.readOnly ? ' (it says it only reads)' : ''}{t.text ? `: ${t.text}` : ''}</Text>)}
      </VStack>
    </Card>
  )
}

/** `shown`: false while hidden. It reads again each time this changes. */
export function CabinetPanel({ shown }) {
  const [state, setState] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [text, setText] = useState('')
  const act = async (body) => {
    setBusy(body?.id ?? 'add')
    const got = await cabinetCall(body)
    setBusy('')
    setError(got.error ?? '')
    if (!got.error) setState(got)
    else if (body) await look()
    return got.error ? null : got
  }
  const look = async () => {
    const got = DEMO ? { servers: [], more: [], toolsOn: 0, mostTools: 40 } : await cabinetCall()
    if (!got.error) setState(got)
    else setError(got.error)
  }
  useEffect(() => { if (shown) void look() }, [shown])
  // The answer comes on the approval page or in the browser, so it is asked for while one waits.
  const waits = shown && state?.servers.some((s) => s.state === 'pending' || s.login || s.opening)
  useEffect(() => {
    if (!waits) return
    const t = setInterval(look, 1500)
    return () => clearInterval(t)
  }, [waits])
  const found = useMemo(() => matching(state?.more ?? [], text), [state, text])
  if (!state) return <Text color="secondary">{error || 'Loading…'}</Text>
  return (
    <VStack gap={3} hAlign="stretch">
      <Text color="secondary">Tools your tasks can use, from mcps.flisk.si. {state.toolsOn} of {state.mostTools} tools on.</Text>
      {error && <Banner status="error" title={error} />}
      {state.unread && <Banner status="warning" title="mcps.flisk.si could not be reached" description="Servers that are on keep working. Try again later to add more." />}
      {state.servers.map((s) => <Kept key={s.id} s={s} busy={busy !== ''} act={act} />)}
      {state.servers.length === 0 && <Text color="secondary">Nothing here yet. Add a server below, or keep some on mcps.flisk.si and press “Open in Flisk Code” there.</Text>}
      <Heading level={3}>Add more</Heading>
      <TextInput label="Search servers" isLabelHidden placeholder="Search servers" value={text} onChange={setText} />
      {(text.trim() ? found : found.slice(0, FEW)).map((s) => (
        <HStack key={s.id} gap={3} vAlign="center" hAlign="between">
          <VStack gap={0} style={{ minWidth: 0 }}>
            <Text weight="semibold">{s.name}</Text>
            <Text type="supporting" color="secondary">{s.text}{s.access === 'open' ? '' : ' Needs your account.'}</Text>
          </VStack>
          <Button label="Add" aria-label={`Add ${s.name}`} size="sm" variant="secondary" isDisabled={busy !== ''} onClick={() => act({ action: 'add', ids: [s.id] })} />
        </HStack>
      ))}
      {!text.trim() && found.length > FEW && <Text type="supporting" color="secondary">{found.length - FEW} more. Type to search them.</Text>}
      {text.trim() && found.length === 0 && <Text type="supporting" color="secondary">No server matches that.</Text>}
      <Text type="supporting" color="secondary">In Co-pilot every call asks you first. In Autopilot servers without an account are used without asking; servers with your account still ask. What a server answers goes to the model.</Text>
    </VStack>
  )
}
