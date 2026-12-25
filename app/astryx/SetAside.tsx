// @ts-nocheck
// What Flisk Code could not read (ADR-172): settings that need a new choice, a key file others can read, and state files
// that were set aside. Shown over the composer, and on Usage and Scheduled for the file that page is about.
import { useState } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { useToast } from '@astryxdesign/core/Toast'
import { call } from '../web/api.js'
import { setAsideNote } from '../web/model.js'

const keyFetch = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })
const KEY = 'fl-set-aside-seen'
const seenNow = () => { try { return JSON.parse(localStorage.getItem(KEY)) ?? [] } catch { return [] } }

/** `only`: the one file name this page shows. Without it, every file, until the person closes the note. */
export function SetAside({ status, only, onPicked }) {
  const toast = useToast()
  const [seen, setSeen] = useState(seenNow)
  const files = (status.setAside ?? []).filter((f) => (only ? f.file === only : !seen.includes(f.copy)))
  const close = () => {
    const all = status.setAside.map((f) => f.copy)
    try { localStorage.setItem(KEY, JSON.stringify(all)) } catch { /* shown again after a reload */ }
    setSeen(all)
  }
  // The model shown is the default. This says yes to it, which the model menu cannot: there it is already picked.
  const use = async () => {
    const r = await call(keyFetch, '/api/settings', { method: 'PUT', body: JSON.stringify({ active: status.provider }) }).catch(() => null)
    if (r?.ok) onPicked()
    else toast({ body: 'Could not save the choice. Try again.', type: 'error' })
  }
  return (
    <>
      {!only && status.unconfirmed && <Banner status="warning" title="Pick your provider again" description={status.unconfirmed} endContent={<Button label={`Use ${status.model}`} variant="secondary" size="sm" onClick={use} />} />}
      {!only && status.keyProblem && <Banner status="error" title="Your key file is not used" description={status.keyProblem} />}
      {files.length > 0 && <Banner status="warning" title="Some saved data could not be read" description={setAsideNote(files)} {...(only ? {} : { isDismissable: true, onDismiss: close })} />}
    </>
  )
}
