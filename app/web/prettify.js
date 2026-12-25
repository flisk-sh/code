import { describeError } from './dom.js'

// Prettify prompt for the composer. `box` is the textarea. One undo step: the text typed before the rewrite.
// Returns { run, undo, canUndo }. A rewrite replaces the text only if the person has not typed meanwhile.
export function createPrettify({ box, enhance, onStatus, onBusy, onUndoChange }) {
  let before = null
  let busy = false
  const setBefore = (v) => {
    before = v
    onUndoChange(v !== null)
  }
  return {
    canUndo: () => before !== null,
    async run() {
      const typed = box.value
      if (busy || typed.trim() === '') {
        if (!busy) onStatus('Type a prompt first.')
        return false
      }
      busy = true
      onBusy(true)
      onStatus('Improving your prompt...')
      try {
        const improved = String(await enhance(typed)).trim()
        if (box.value !== typed) {
          onStatus('You kept typing, so the prompt was not replaced.')
          return false
        }
        if (improved === '' || improved === typed.trim()) {
          onStatus('The prompt already looks good.')
          return false
        }
        box.value = improved
        setBefore(typed)
        onStatus('Prompt improved. Review it, or undo.')
        return true
      } catch (err) {
        onStatus(describeError(err))
        return false
      } finally {
        busy = false
        onBusy(false)
      }
    },
    undo() {
      if (before === null) return false
      box.value = before
      setBefore(null)
      onStatus('')
      box.focus?.() // the Undo button hides itself, which would drop keyboard focus to the page
      return true
    },
    // Sending or typing makes the saved text stale.
    forget() {
      if (before === null) return
      setBefore(null)
      onStatus('')
    },
  }
}
