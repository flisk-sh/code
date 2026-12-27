// @ts-nocheck
// Scheduled routines (ADR-144): the Scheduled page, the dialog that makes or converts one, and the hint that
// offers it when the same prompt keeps coming back. Calls go through api.js; this file only draws and holds state.
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Badge } from '@astryxdesign/core/Badge'
import { Banner } from '@astryxdesign/core/Banner'
import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Dialog, DialogHeader } from '@astryxdesign/core/Dialog'
import { EmptyState } from '@astryxdesign/core/EmptyState'
import { Icon } from '@astryxdesign/core/Icon'
import { Selector } from '@astryxdesign/core/Selector'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Switch } from '@astryxdesign/core/Switch'
import { Text, Heading } from '@astryxdesign/core/Text'
import { TextArea } from '@astryxdesign/core/TextArea'
import { TextInput } from '@astryxdesign/core/TextInput'
import { useToast } from '@astryxdesign/core/Toast'
import { CalendarIcon } from '@heroicons/react/24/outline'
import { createRoutine, deleteRoutine, dismissRepeat, listMessages, listRoutines, runRoutine, updateRoutine } from '../web/api.js'
import { buildSchedule, describeSchedule, draftOf, findRepeat, hintQuote, repeatTasks, stripAttachments, lastRunLabel, nameProblem, nextRunLabel, scheduleFields, skippedLabel, WEEKDAYS } from '../web/routines.js'
import { describeError } from '../web/dom.js'
import { readableTitle } from '../web/model.js'
import { DEMO } from './agent'
import { BabysitRows } from './Babysit'
import { SetAside } from './SetAside'

const REFRESH_MS = 10_000
const fetchImpl = (url, init = {}) => fetch(url, { ...init, credentials: 'same-origin' })

// The saved routines, kept fresh while the page is open. A failure to load is shown, never thrown.
export function useRoutines() {
  const [state, setState] = useState({ routines: [], dismissed: [], holder: undefined, error: '' })
  const load = useCallback(async () => {
    if (DEMO) return
    try {
      const got = await listRoutines(fetchImpl)
      setState({ routines: got.routines ?? [], dismissed: got.dismissed ?? [], holder: got.holder, error: '' })
    } catch (err) {
      setState((s) => ({ ...s, error: describeError(err) }))
    }
  }, [])
  useEffect(() => {
    load()
    const timer = setInterval(() => { if (!document.hidden) load() }, REFRESH_MS)
    return () => clearInterval(timer)
  }, [load])
  // Every change reloads, so the page shows what the server holds. A refusal comes back as a sentence.
  const act = useCallback(async (change) => {
    try {
      await change()
      await load()
      return ''
    } catch (err) {
      return describeError(err)
    }
  }, [load])
  return {
    ...state,
    load,
    create: (routine) => act(() => createRoutine(fetchImpl, routine)),
    update: (id, patch) => act(() => updateRoutine(fetchImpl, id, patch)),
    remove: (id) => act(() => deleteRoutine(fetchImpl, id)),
    run: (id) => act(() => runRoutine(fetchImpl, id)),
    dismiss: (key) => act(() => dismissRepeat(fetchImpl, key)),
  }
}

// The dialog's start for a task: its first real message, read from the transcript, with attachments cut off.
export const draftFor = async (task) => draftOf(task, await listMessages(fetchImpl, String(task.id)).catch(() => []))

// The prompt the person keeps sending, from the first message of each task. Tasks a routine made do not count.
export function useRepeat(rawTasks, routines, dismissed) {
  return useMemo(
    () => findRepeat(repeatTasks(rawTasks).map((t) => stripAttachments(t.goal?.text)), { dismissed, routines }),
    [rawTasks, routines, dismissed],
  )
}

const EVERY = [
  { value: 'minutes', label: 'Every few minutes' },
  { value: 'hour', label: 'Every hour' },
  { value: 'day', label: 'Every day' },
  { value: 'week', label: 'Every week' },
]

// Makes a routine from `draft` ({ name, prompt }). A converted task arrives with both filled in. A saved routine (it has an
// `id`) is edited in the same form.
export function ScheduleDialog({ draft, onClose, onSave }) {
  const [form, setForm] = useState({ name: '', prompt: '', ...scheduleFields(undefined) })
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const editing = !!draft?.id
  const blank = () => setForm({ name: '', prompt: '', ...scheduleFields(undefined) })
  // What was typed over a saved routine never turns up in the next new one.
  const close = () => { if (editing) blank(); onClose() }
  useEffect(() => {
    // New routine opens with what was typed before Escape or the X closed it. Cancel and Create start over.
    if (draft && (draft.name || draft.prompt)) setForm({ name: draft.name ?? '', prompt: draft.prompt ?? '', ...scheduleFields(draft.schedule) })
    setError('')
  }, [draft])
  const set = (patch) => { setForm((f) => ({ ...f, ...patch })); setError('') }
  const badName = nameProblem(form.name)
  const schedule = buildSchedule(form)
  const ready = form.prompt.trim() !== '' && schedule !== null && !badName && !busy
  const save = async () => {
    if (!ready) return
    setBusy(true)
    // The server counts the next run from now when it gets a schedule, so an unchanged one is left out.
    const same = editing && JSON.stringify(schedule) === JSON.stringify(buildSchedule(scheduleFields(draft.schedule)))
    const failed = await onSave({ name: form.name.trim() || (editing ? form.prompt.trim().slice(0, 60) : undefined), prompt: form.prompt.trim(), ...(same ? {} : { schedule }) })
    setBusy(false)
    if (failed) setError(failed)
    else { blank(); onClose() }
  }
  return (
    <Dialog isOpen={draft !== null} onOpenChange={close} purpose="form" width={520}>
      <DialogHeader title={editing ? 'Edit routine' : 'Make a scheduled routine'} onOpenChange={close} hasDivider />
      <VStack gap={3} className="fl-dialog-body">
        <TextInput label="Name" value={form.name} onChange={(name) => set({ name })} placeholder="Short name for the list" isOptional status={badName ? { type: 'error', message: badName } : undefined} />
        <TextArea label="Prompt" description="This is sent as a new task every time the routine runs." rows={4} value={form.prompt} onChange={(prompt) => set({ prompt })} />
        <HStack gap={3} wrap="wrap" vAlign="end">
          <Selector label="Repeat" value={form.every} onChange={(every) => set({ every, time: every === 'minutes' ? '5' : every === 'hour' ? '0' : '09:00' })} options={EVERY} width={200} />
          {form.every === 'week' && <Selector label="Day" value={form.weekday} onChange={(weekday) => set({ weekday })} options={WEEKDAYS} width={160} />}
          <TextInput
            label={form.every === 'minutes' ? 'Minutes between runs (5 to 720)' : form.every === 'hour' ? 'Minutes past the hour (0 to 59)' : 'Time (24 hours, like 09:30)'}
            value={form.time}
            onChange={(time) => set({ time })}
            status={schedule === null ? { type: 'error', message: form.every === 'minutes' ? 'Enter a number from 5 to 720.' : form.every === 'hour' ? 'Enter a number from 0 to 59.' : 'Enter a time like 09:30.' } : undefined}
            width={form.every === 'hour' || form.every === 'minutes' ? 240 : 190}
          />
        </HStack>
        <Text type="supporting" color="secondary">Times are on this computer. Routines run only while Flisk Code is open, and every change the task wants still waits for your approval.</Text>
        {error && <Text color="error">{error}</Text>}
        <HStack gap={2} hAlign="end">
          <Button label="Cancel" variant="ghost" onClick={() => { blank(); onClose() }} />
          <Button label={editing ? 'Save' : 'Create routine'} variant="primary" isDisabled={!ready} onClick={save} />
        </HStack>
      </VStack>
    </Dialog>
  )
}

function RoutineCard({ r, now, onOpen, onRun, onToggle, onEdit, onDelete }) {
  return (
    <Card padding={3}>
      <VStack gap={2} hAlign="stretch">
        <HStack gap={2} vAlign="center" hAlign="between">
          <HStack gap={2} vAlign="center">
            <Text type="label" weight="semibold">{r.name}</Text>
            {r.running && <Badge label="Starting" />}
            {!r.running && r.active && <Badge label={r.waiting ? 'Waiting for your approval' : 'Task still working'} />}
          </HStack>
          <Switch label={r.enabled ? 'On' : 'Off'} value={r.enabled} onChange={(on) => onToggle(r, on)} />
        </HStack>
        {r.prompt.trim() !== r.name && <Text type="supporting" color="secondary" maxLines={2}>{r.prompt}</Text>}
        <Text type="supporting" color="secondary">{describeSchedule(r.schedule)} · {lastRunLabel(r.lastRun, now)} · {nextRunLabel(r, now)}</Text>
        {r.lastError && <Text type="supporting" color="error">Last run did not finish: {r.lastError}</Text>}
        {skippedLabel(r, now) && <Text type="supporting" color="secondary">{skippedLabel(r, now)}</Text>}
        <HStack gap={2} hAlign="end">
          {onOpen && <Button label={r.waiting ? 'Open the waiting task' : 'Open last task'} size="sm" variant={r.waiting ? 'primary' : 'ghost'} onClick={onOpen} />}
          <Button label="Run now" size="sm" variant="secondary" isDisabled={r.running || r.active} onClick={() => onRun(r)} />
          <Button label="Edit" size="sm" variant="ghost" onClick={() => onEdit(r)} />
          <Button label="Delete" size="sm" variant="ghost" onClick={() => onDelete(r)} />
        </HStack>
      </VStack>
    </Card>
  )
}

export function ScheduledPage({ status, routines, babysit, tasks = [], onOpen, onNew, onEdit, onDelete }) {
  const toast = useToast()
  const [, tick] = useState(0)
  // Labels such as "Next run in 5m" move on without a request.
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 30_000)
    return () => clearInterval(timer)
  }, [])
  const now = Date.now()
  const say = (failed, ok) => toast({ body: failed || ok, uniqueID: 'routine' })
  return (
    <VStack gap={4} hAlign="stretch" className="fl-scheduled" style={{ height: '100%', overflow: 'auto', padding: 24 }}>
      <HStack gap={3} vAlign="center" hAlign="between">
        <VStack gap={1}>
          <Heading level={1} type="display-2">Scheduled</Heading>
          <Text color="secondary">Routines start a new task on a schedule, while Flisk Code is open.</Text>
        </VStack>
        <Button label="New routine" variant="primary" onClick={onNew} />
      </HStack>
      <SetAside status={status} only="routines.json" />
      {routines.holder && <Banner status="info" title="Another Flisk Code window runs the timer" description={`Routines, Babysit and Factory of this window wait until that one (process ${routines.holder}) is closed.`} />}
      {routines.error && <Banner status="error" title="Could not load routines" description={routines.error} />}
      {routines.routines.length === 0 && babysit.watches.length === 0 && !routines.error && (
        <EmptyState icon={<Icon icon={CalendarIcon} size="md" />} title="No scheduled routines yet" description="Use Convert to Scheduled on a task you run again and again, or make a new routine here." />
      )}
      {babysit.watches.length > 0 && (
        <VStack gap={2} hAlign="stretch">
          <Heading level={2} type="heading-2">Babysit</Heading>
          <Text color="secondary">Watches on pull requests. Each one waits for Start; nothing is checked before.</Text>
          <BabysitRows babysit={babysit} watches={babysit.watches} titleOf={(id) => readableTitle(tasks.find((t) => String(t.id) === String(id))?.title) || 'Open task'} onOpen={onOpen} />
        </VStack>
      )}
      {routines.routines.map((r) => (
        <RoutineCard
          key={r.id}
          r={r}
          now={now}
          onOpen={r.lastTask && tasks.some((t) => String(t.id) === r.lastTask) ? () => onOpen(r.lastTask) : undefined}
          onRun={async (x) => say(await routines.run(x.id), 'Started. The task shows up in your list.')}
          onToggle={async (x, enabled) => say(await routines.update(x.id, { enabled }), enabled ? 'Routine turned on.' : 'Routine paused.')}
          onEdit={onEdit}
          onDelete={onDelete}
        />
      ))}
    </VStack>
  )
}

// A small hint that never blocks: it can be closed for now, or dismissed for good.
export function RepeatHint({ repeat, idle = true, onConvert, onNever }) {
  const [closed, setClosed] = useState(null)
  if (!repeat || !idle || closed === repeat.key) return null
  return (
    <Banner
      status="info"
      title="You keep asking this. Make it a Scheduled routine?"
      description={`"${hintQuote(repeat.prompt)}" came up in ${repeat.count} tasks.`}
      isDismissable
      onDismiss={() => setClosed(repeat.key)}
      endContent={
        <HStack gap={2} style={{ flexWrap: 'wrap' }}>
          <Button label="Make it scheduled" size="sm" variant="primary" onClick={() => onConvert(repeat)} />
          <Button label="Do not ask again" size="sm" variant="ghost" onClick={() => onNever(repeat)} />
        </HStack>
      }
    />
  )
}
