/** The providers a person connects with one click: no key to make or paste (ADR-170, ADR-190). */
export const SIGN_INS: Record<string, { at: string; name: string; title: string; button: string; about: string; wait: string; hosted?: boolean }> = {
  flisk: { at: '/api/flisk-login', name: 'Flisk', title: 'Flisk account', button: 'Sign in with Flisk', about: 'Free. No key to copy.', wait: 'Tick "Flisk AI" on the page in your browser, then press Allow.' },
  // OpenCode asks for no address to come back to, so it also works on a cloud machine.
  'opencode-go': { at: '/api/opencode-login', name: 'OpenCode', title: 'OpenCode account', button: 'Continue with OpenCode', about: 'No key to copy. Uses the Go plan of the workspace you pick.', wait: 'Confirm the code on the page in your browser.', hosted: true },
  openrouter: { at: '/api/openrouter-login', name: 'OpenRouter', title: 'OpenRouter account', button: 'Continue with OpenRouter', about: 'No key to copy. Has free models.', wait: 'Allow Flisk Code on the page in your browser.' },
}
