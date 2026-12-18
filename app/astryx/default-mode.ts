// @ts-nocheck
// The saved default mode for new tasks: what a new task page starts on, with no React so it is tested on its own.
// A pick in the mode menu changes only the task it is made in; nothing here writes the setting.
export const DEFAULT_MODES = ['ask', 'autopilot', 'babysit', 'factory-co', 'factory-auto']

/** Where a new task starts for a saved default. `confirm` is true while Autopilot (also under Babysit) is picked but not
 * yet confirmed this launch (ADR-126): the mode is then not applied, and the confirmation is asked first. */
export function startMode(saved, autopilotOn) {
  const value = DEFAULT_MODES.includes(saved) ? saved : 'ask'
  const autopilot = value === 'autopilot' || value === 'babysit'
  return {
    value,
    mode: autopilot ? 'autopilot' : 'ask',
    babysit: value === 'babysit',
    factory: value.startsWith('factory-') ? value.slice(8) : null,
    confirm: autopilot && !autopilotOn,
  }
}

/** Babysit's choices after a task is made from the new task page: the task takes the choice made for it (only when it was
 * Babysit), and the page goes back to the saved default, whatever the one-task pick was. */
export const afterCreate = (chosen, made, saved) => ({
  ...chosen,
  '': startMode(saved, true).babysit,
  ...(chosen[''] ? { [made]: true } : {}),
})
