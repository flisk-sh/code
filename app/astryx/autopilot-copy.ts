// @ts-nocheck
// The words that say what Autopilot does, in one place so the mode menu and the approvals card cannot drift apart.
// ADR-148: Autopilot answers every call with allow, except Claude's own WebFetch and WebSearch (ADR-130), which still get a card.
export const AUTOPILOT_SUB = "Runs changes and commands without asking. Claude's web fetch and search still ask."
export const AUTOPILOT_CARD_LEAD = "Tasks you switch to Autopilot change files and run commands without asking you. Claude's web fetch and search still ask. Commands are not sandboxed: they can read and send anything your account can. It stays on after a restart or crash, and tasks left in Autopilot stay in it, until you switch them back to Co-pilot or turn Autopilot off in Settings, Profile."
/** "Autopilot is on since 14 Dec 2026". `since` is when the person confirmed it (ms). */
export const autopilotSince = (since) => `Autopilot is on${typeof since === 'number' ? ` since ${new Date(since).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}` : ''}`
