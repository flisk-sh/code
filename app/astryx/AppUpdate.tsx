// @ts-nocheck
// The installed Mac app offers the published release and installs it by itself (ADR-191) or after a click (ADR-180). A checkout shows none of this.
import { useEffect, useState } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { HStack } from '@astryxdesign/core/Stack'
import { call } from '../web/api.js'

const send = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })
const LATER = 'fl-update-later'
const later = () => { try { return localStorage.getItem(LATER) } catch { return null } }

/** The words of the offer, or null when there is nothing to say. `asked`: the person looks at Settings, so every answer counts. */
export function updateText(u, { put = null, asked = false } = {}) {
  if (!u) return null
  // Nobody clicked, so a download is only worth a line where the person looks for it.
  if (u.auto && u.step === 'downloading' && !asked) return null
  if (u.auto && u.step === 'waiting') return !asked && put === u.latest ? null : { title: `Flisk Code ${u.latest} is ready`, text: 'It is installed by itself when nothing is working and you are not using the app.', button: 'Restart now' }
  if (u.step === 'downloading') return { title: `Downloading Flisk Code ${u.latest}`, text: 'You can keep working.' }
  if (u.step === 'waiting') return { title: `Flisk Code ${u.latest} is ready`, text: 'It is installed and the app restarts when no task or Factory run is working and no message waits to be sent.' }
  if (u.latest && u.problem) return { title: u.problem, text: '', error: true, button: 'Try again' }
  if (u.latest) return !asked && put === u.latest ? null : { title: `Flisk Code ${u.latest} is out`, text: `You have ${u.current}. The older copy goes to the Trash.`, button: `Update to ${u.latest}` }
  if (!asked) return null
  return u.problem ? { title: u.problem, text: '', error: true } : { title: `Flisk Code ${u.current} is the newest version`, text: '' }
}

export function useAppUpdate() {
  const [update, setUpdate] = useState(null)
  const read = async (body) => {
    const r = await call(send, '/api/app-update', body && { method: 'POST', body: JSON.stringify(body) }).catch(() => null)
    if (r?.ok) setUpdate(r.body.update)
    return r?.ok === true
  }
  const busy = Boolean(update?.step)
  useEffect(() => {
    const look = () => { if (!document.hidden) void read() }
    look()
    const t = setInterval(look, busy ? 3000 : 10 * 60_000)
    return () => clearInterval(t)
  }, [busy])
  return { update, check: () => read({ action: 'check' }), install: () => read({ action: 'install' }) }
}

/** Over the composer. Later puts this version away; Settings still offers it. */
export function AppUpdate() {
  const { update, install } = useAppUpdate()
  const [put, setPut] = useState(later)
  const say = updateText(update, { put })
  if (!say) return null
  const close = () => { try { localStorage.setItem(LATER, update.latest) } catch { /* shown again after a reload */ } setPut(update.latest) }
  return (
    <Banner status={say.error ? 'error' : 'info'} title={say.title} description={say.text || undefined} endContent={say.button && (
      <HStack gap={1}>
        <Button label="What is new" variant="ghost" size="sm" onClick={() => window.open(update.notes, '_blank', 'noopener')} />
        {!say.error && <Button label="Later" variant="ghost" size="sm" onClick={close} />}
        <Button label={say.button} variant="secondary" size="sm" onClick={install} />
      </HStack>
    )} />
  )
}
