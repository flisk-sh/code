// Attached text files go to the model as text inside the message, so every provider gets them the same way.
// Images go as image parts beside the text (ADR-141): the message names them, the bytes travel separately.
import { redact } from '../../packages/core/src/redact'
import { imageKind } from '../../packages/core/src/image-kind'

// The server's limit for one message (MAX_MESSAGE_CHARS in routes-agent.ts).
export const MESSAGE_LIMIT = 20_000
// The server's image caps (MAX_IMAGES and MAX_IMAGE_CHARS in routes-agent.ts).
export const IMAGE_LIMIT = 4
const IMAGE_BYTES = 4 * 1024 * 1024
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

// A pasted image on its way to the provider: the type, and base64 without the data: prefix.
export type PastedImage = { name: string; mediaType: string; base64: string }
export type Attached = { name: string; text: string } | { name: string; image: PastedImage }

const isImage = (f: Attached): f is { name: string; image: PastedImage } => 'image' in f

// A fence longer than any run of backticks in the file, so the file cannot close its own block.
function block(file: Attached): string {
  if (isImage(file)) return `Attached image: ${file.name}`
  const fence = '`'.repeat(Math.max(2, ...(file.text.match(/`+/g) ?? []).map((run) => run.length)) + 1)
  return `Attached file: ${file.name}\n${fence}\n${file.text}\n${fence}`
}

export const withFiles = (message: string, files: readonly Attached[]): string => [message.trim(), ...files.map(block)].join('\n\n')

// The composer box never holds more than this. Pastes and typing stop at MESSAGE_LIMIT (more cannot be sent); text the
// app puts back itself (a failed send, terminal output) may go over it to be trimmed, but not past this ceiling.
// Without a cap 30 pastes of 1000 words made every keystroke re-read and re-render a megabyte (WebKit: 265 ms a key).
export const DRAFT_CEILING = MESSAGE_LIMIT * 2

/**
 * Text from a flisk-code://new?q= link. Any web page or app can make such a link, so it only ever fills the box: the
 * person reads it and sends it. Control and invisible format characters go, so what is read is what is sent, and a
 * leading / or ! is dropped, so a link cannot pre-type a command.
 */
export const fromLink = (text: unknown): string =>
  typeof text !== 'string' ? '' : text.slice(0, MESSAGE_LIMIT * 2).replace(/\r\n?|[\u2028\u2029]/g, '\n').replace(/(?![\n\t])[\p{Cc}\p{Cf}]/gu, '').replace(/^[\s/!]+/, '').slice(0, MESSAGE_LIMIT).trimEnd()

/** Cuts text the app puts in the box itself at DRAFT_CEILING. */
export const clampDraft = (text: string): string => (text.length > DRAFT_CEILING ? text.slice(0, DRAFT_CEILING) : text)

/**
 * The paste and typing gate. `size` is the message as it is now (text and files), `replaced` the selected characters the
 * new text replaces, `added` the new characters. Returns null when it fits, else the note to show.
 */
export function overLimit(size: number, replaced: number, added: number): string | null {
  const next = size - replaced + added
  if (added === 0 || next <= MESSAGE_LIMIT) return null
  return `That would make the message ${next.toLocaleString('en')} characters. One message holds ${MESSAGE_LIMIT.toLocaleString('en')}: paste a shorter part, or send it in pieces.`
}

/** A message that did not get through, back as a draft: its images attached again, not only named in the text. */
export function takeBack(content: string, images: readonly PastedImage[] = []): Draft {
  const text = images.reduce((t, i) => t.replace(`\n\nAttached image: ${i.name}`, ''), content)
  return { text, files: images.map((image) => ({ name: image.name, image })) }
}

/** The images among the attachments, in the shape the message route takes. */
export const imagesOf = (files: readonly Attached[]): PastedImage[] => files.filter(isImage).map((f) => f.image)

function base64Of(bytes: Uint8Array): string {
  let bin = ''
  // A chunk at a time: String.fromCharCode(...bytes) would overflow the call stack on a screenshot.
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(bin)
}

/**
 * One more attachment. Browsers call every pasted picture image.png and give a file only its base name, so a different
 * file under a taken name gets a number. The same file again stays once.
 */
export function putFile(files: readonly Attached[], next: Attached): Attached[] {
  const same = (f: Attached) => (isImage(f) ? isImage(next) && f.image.base64 === next.image.base64 : !isImage(next) && f.text === next.text)
  const dot = next.name.lastIndexOf('.')
  const [stem, ext] = dot > 0 ? [next.name.slice(0, dot), next.name.slice(dot)] : [next.name, '']
  let name = next.name
  for (let n = 2; ; n++) {
    const twin = files.find((f) => f.name === name)
    if (!twin) break
    if (same(twin)) return [...files]
    name = `${stem} (${n})${ext}`
  }
  return [...files, isImage(next) ? { name, image: { ...next.image, name } } : { ...next, name }]
}

// Adds what can be sent to what is already attached, and says why each other file was left out.
export async function addFiles(have: readonly Attached[], picked: readonly File[]): Promise<{ files: Attached[]; refused: string[] }> {
  let files = [...have]
  const refused: string[] = []
  for (const file of picked) {
    if (file.type.startsWith('image/')) {
      if (!IMAGE_TYPES.includes(file.type)) refused.push(`${file.name} is not a png, jpeg, webp or gif image`)
      else if (files.filter(isImage).length >= IMAGE_LIMIT) refused.push(`at most ${IMAGE_LIMIT} images in one message`)
      else if (file.size > IMAGE_BYTES) refused.push(`${file.name} is too large (an image holds ${IMAGE_BYTES / 1024 / 1024} MB)`)
      else {
        const bytes = await file.arrayBuffer().then((b) => new Uint8Array(b), () => undefined)
        // The name and type are only what the file calls itself: its first bytes say what it is.
        const kind = bytes && imageKind(bytes)
        if (!bytes) refused.push(`${file.name} could not be read`)
        else if (!kind) refused.push(`${file.name} is not really a png, jpeg, webp or gif image (its contents are something else)`)
        else files = putFile(files, { name: file.name, image: { name: file.name, mediaType: kind, base64: base64Of(bytes) } })
      }
      continue
    }
    // A character is at most 4 bytes: a bigger file cannot fit, so it is not read.
    const raw = file.size > MESSAGE_LIMIT * 4 ? null : await file.text().catch(() => undefined)
    if (raw === undefined) refused.push(`${file.name} could not be read`)
    else if (raw !== null && /[\0]/.test(raw)) refused.push(`${file.name} is not a text file or an image`)
    else {
      // Known token shapes are masked, as in tool results (ADR-117). An env file also loses values with secret names.
      const next = raw === null ? null : putFile(files, { name: file.name, text: redact(raw, [], { guess: /\.env\b/.test(file.name) }) })
      if (!next || withFiles('', next).length > MESSAGE_LIMIT) refused.push(`${file.name} is too large (a message holds ${MESSAGE_LIMIT} characters)`)
      else files = next
    }
  }
  return { files, refused }
}

// Each task keeps its own message draft with its attached files; New Task (no task open) has its own slot (issue 271).
/** `lost`: how many files were attached when the draft was saved. They are not kept, so after a reload only this count is left. */
export type Draft = { text: string; files: Attached[]; lost?: number }
export type Drafts = Record<string, Draft>
const NO_DRAFT: Draft = { text: '', files: [] }

/** The slot of a task, or of New Task when no task is open. */
export const draftKey = (taskId: string | number | null | undefined): string => (taskId == null ? 'new' : `task:${taskId}`)

export const readDraft = (drafts: Drafts, key: string): Draft => drafts[key] ?? NO_DRAFT

/** A new store with `patch` applied to one slot only. An emptied slot is dropped. */
export function writeDraft(drafts: Drafts, key: string, patch: Partial<Draft>): Drafts {
  const was = readDraft(drafts, key)
  const next = { ...was, ...patch }
  // The notice about lost files ends when files are attached again, or when the person empties the text.
  if ((patch.files?.length ?? 0) > 0 || (patch.text === '' && was.text !== '')) delete next.lost
  const { [key]: _old, ...rest } = drafts
  return next.text === '' && next.files.length === 0 && !next.lost ? rest : { ...rest, [key]: next }
}

// Drafts kept on the server (/api/drafts), so they survive a reload and an app restart. The server keys are 'new' and the task id.
export type StoredDrafts = Record<string, { text: string; files: number }>
export const serverKey = (key: string): string => key.replace(/^task:/, '')

/** What to save for each slot: its text and how many files are attached (or were, before a reload). The files themselves are not kept. */
export function draftsToStore(drafts: Drafts): StoredDrafts {
  return Object.fromEntries(Object.entries(drafts).map(([k, d]) => [serverKey(k), { text: d.text, files: d.files.length || d.lost || 0 }]))
}

/** The slots whose saved draft is out of date. A slot that is gone is saved as empty. */
export function draftChanges(now: StoredDrafts, known: StoredDrafts): [string, { text: string; files: number }][] {
  const none = { text: '', files: 0 }
  return [...new Set([...Object.keys(now), ...Object.keys(known)])].flatMap((id): [string, { text: string; files: number }][] => {
    const next = now[id] ?? none, was = known[id] ?? none
    return next.text === was.text && next.files === was.files ? [] : [[id, next]]
  })
}

/** Puts stored drafts under the slots that are still empty. Whatever was typed before they arrived stays. */
export function withStored(drafts: Drafts, stored: StoredDrafts): Drafts {
  const next = { ...drafts }
  for (const [id, d] of Object.entries(stored)) {
    const key = id === 'new' ? 'new' : `task:${id}`
    if (next[key] && next[key]!.text !== '') continue
    next[key] = { text: clampDraft(d.text), files: next[key]?.files ?? [], ...(d.files > 0 && !next[key]?.files.length ? { lost: d.files } : {}) }
  }
  return next
}

/** The one line the composer shows when files are attached, or were on the draft before a reload. Empty: nothing to say. */
export function filesNotice(attached: number, lost: number): string {
  if (attached > 0) return 'Attached images and files are not kept: after a reload or restart you will need to attach them again.'
  if (lost > 0) return `This draft had ${lost === 1 ? 'an attached file or image' : `${lost} attached files or images`}. They are not kept, so attach ${lost === 1 ? 'it' : 'them'} again.`
  return ''
}
