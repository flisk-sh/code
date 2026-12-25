import { describeError } from './dom.js'
import { describeTurnError } from './api.js'

// Start a task from the composer text. Returns true only when the task was created, so the caller may clear the
// composer. A failed create keeps the typed text. A failed first turn (429, offline) shows the error and hands the
// text back through onFailed so it is not lost. The first turn runs in the background.
export async function startNewTask(text, { create, select, deliver, onNotice, onRunning, onDone, onFailed }) {
  const goal = String(text).trim()
  if (goal === '') return false
  let created
  try {
    created = await create(goal)
  } catch (err) {
    onNotice(describeError(err))
    return false
  }
  select(created.id)
  onRunning(true)
  deliver(String(created.id), goal)
    .catch((err) => {
      onNotice(describeTurnError(err))
      // A failed turn (502) keeps the message in the transcript.
      if (err?.status !== 502) onFailed(goal, created.id, err)
    })
    .finally(() => {
      onRunning(false)
      return onDone()
    })
    .catch(() => {})
  return true
}

// Put lost text back without throwing away what the person typed meanwhile.
export function mergeDraft(current, lost) {
  const cur = String(current ?? '')
  if (cur === '') return lost
  if (cur === lost || cur.split('\n').includes(lost)) return cur
  return `${lost}\n${cur}`
}
