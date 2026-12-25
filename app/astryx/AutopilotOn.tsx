// @ts-nocheck
// Autopilot stays on after a restart (ADR-163), so the app says so when it opens, and Settings can take it back.
// Turning it on still happens only on the approvals page (ADR-105).
import { useState } from 'react'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Text } from '@astryxdesign/core/Text'
import { withdrawAutopilot } from '../web/api.js'
import { autopilotSince } from './autopilot-copy'

const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })

function useWithdraw(onDone) {
  const [note, setNote] = useState('')
  const withdraw = () => withdrawAutopilot(fetchImpl).then(() => { setNote(''); onDone() }, () => setNote('Could not turn it off. Try again.'))
  return [note, withdraw]
}

/** Over the composer, once per launch: only when the "on" comes from an earlier launch. */
export function AutopilotKept({ status, onChanged }) {
  const [closed, setClosed] = useState(false)
  const [note, withdraw] = useWithdraw(onChanged)
  if (closed || !status.autopilot?.kept) return null
  return (
    <Banner status="info" title={autopilotSince(status.autopilot.since)} description={note || 'You confirmed it in an earlier launch. Tasks left in Autopilot change files and run commands without asking.'}
      isDismissable onDismiss={() => setClosed(true)} endContent={<Button label="Turn off" size="sm" variant="secondary" onClick={withdraw} />} />
  )
}

export function AutopilotCard({ status, onChanged }) {
  const [note, withdraw] = useWithdraw(onChanged)
  const on = status?.autopilot
  return (
    <Card variant="muted" padding={3}>
      <HStack gap={3} vAlign="center" hAlign="between" style={{ width: '100%' }}>
        <VStack gap={1}>
          <Text type="label" weight="semibold">{on ? autopilotSince(on.since) : 'Autopilot is off'}</Text>
          <Text type="supporting" color="secondary">{on ? 'It stays on after a restart. Turning it off moves every task to Co-pilot, and the next time you pick Autopilot asks again on the approvals page.' : 'Pick Autopilot in the mode menu to turn it on. It is confirmed once on the approvals page.'}</Text>
          {note && <Text type="supporting" color="error">{note}</Text>}
        </VStack>
        {on && <div style={{ flex: 'none' }}><Button label="Turn off Autopilot" size="sm" variant="secondary" onClick={withdraw} /></div>}
      </HStack>
    </Card>
  )
}
