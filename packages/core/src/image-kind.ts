// What an image file really is, from its first bytes. A file's name and the type a browser guesses from it are the
// sender's word: a PDF renamed .png says image/png.
export type ImageKind = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'

const starts = (b: ArrayLike<number>, at: number, want: readonly number[]) => want.every((x, i) => b[at + i] === x)

/** The image type the bytes start as (png, jpeg, webp or gif), or null when they are none of them. */
export function imageKind(bytes: ArrayLike<number>): ImageKind | null {
  if (starts(bytes, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (starts(bytes, 0, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (starts(bytes, 0, [0x47, 0x49, 0x46, 0x38]) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'image/gif'
  if (starts(bytes, 0, [0x52, 0x49, 0x46, 0x46]) && starts(bytes, 8, [0x57, 0x45, 0x42, 0x50])) return 'image/webp'
  return null
}

/** The same, for base64 text: only its first bytes are decoded. */
export function imageKindOfBase64(base64: string): ImageKind | null {
  try { return imageKind(Uint8Array.from(atob(base64.slice(0, 24)), (c) => c.charCodeAt(0))) } catch { return null }
}
