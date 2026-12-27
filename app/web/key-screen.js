// First-run key paste screen: view-model and server calls only. No DOM access, no inner HTML.
// States are plain frozen objects. The key is sent once in the PUT body and is never stored in
// state, never echoed, and never placed in a message. Messages are fixed text from MESSAGES.
import { call } from './api.js'

export const KEY_STATES = Object.freeze(['no-key', 'saving', 'saved', 'error'])

// Mirrors saveKey() in packages/core/src/keystore.ts. The parity test in key-screen.test.ts reads that file.
export const KEY_PATTERN = /^(?!https?:)[\x21-\x7e]{8,4096}$/

export const MESSAGES = Object.freeze({
  noKey: 'No key saved yet. Paste your key to continue.',
  saving: 'Saving key...',
  saved: 'Key saved.',
  empty: 'Paste your key first. The field is empty.',
  malformed: 'That does not look like a valid key. Check for missing or extra characters and try again.',
  loadFailed: 'Could not check key status. Try again.',
  saveFailed: 'Could not save the key. Try again.',
})

export const ERROR_CODES = Object.freeze(['empty', 'malformed', 'loadFailed', 'saveFailed'])

const frozen = (o) => Object.freeze(o)

export function noKeyState() {
  return frozen({ state: 'no-key', code: null, message: MESSAGES.noKey })
}

export function savingState() {
  return frozen({ state: 'saving', code: null, message: MESSAGES.saving })
}

export function savedState() {
  return frozen({ state: 'saved', code: null, message: MESSAGES.saved })
}

export function errorState(code) {
  const known = ERROR_CODES.includes(code) ? code : 'saveFailed'
  return frozen({ state: 'error', code: known, message: MESSAGES[known] })
}

// Trims the pasted text and checks it against the server's key format. Returns the trimmed key only
// on success; failure carries a code, never the input.
export function validateKey(raw) {
  if (typeof raw !== 'string') return { ok: false, code: 'empty' }
  const key = raw.trim()
  if (key === '') return { ok: false, code: 'empty' }
  if (!KEY_PATTERN.test(key)) return { ok: false, code: 'malformed' }
  return { ok: true, key }
}

// Maps a GET /api/status result ({ ok, status, body } from api.js call) to a screen state.
export function statusToState(result) {
  if (!result?.ok || typeof result.body?.hasKey !== 'boolean') return errorState('loadFailed')
  return result.body.hasKey ? savedState() : noKeyState()
}

// Maps a PUT /api/key result to a screen state. The server answers { ok: true } on success and
// 400 for a rejected key; its error text is not shown, only the fixed message for the code.
export function saveResultToState(result) {
  if (result?.ok && result.body?.ok === true) return savedState()
  if (result?.status === 400) return errorState('malformed')
  return errorState('saveFailed')
}

// Controller for the screen. fetchImpl is injected so tests use fakes. Holds the current state only.
export function createKeyScreen(fetchImpl) {
  let current = noKeyState()

  async function refresh() {
    try {
      current = statusToState(await call(fetchImpl, '/api/status'))
    } catch {
      current = errorState('loadFailed')
    }
    return current
  }

  async function save(raw) {
    const checked = validateKey(raw)
    if (!checked.ok) {
      current = errorState(checked.code)
      return current
    }
    current = savingState()
    try {
      const result = await call(fetchImpl, '/api/key', {
        method: 'PUT',
        body: JSON.stringify({ key: checked.key }),
      })
      current = saveResultToState(result)
    } catch {
      current = errorState('saveFailed')
    }
    return current
  }

  return {
    refresh,
    save,
    getState: () => current,
  }
}
