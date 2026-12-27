import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

/** One secret in one file, mode 0600, atomic write. Never log or return it from the server. */
export function writeSecret(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const tmp = `${path}.tmp`
  writeFileSync(tmp, text, { mode: 0o600 })
  chmodSync(tmp, 0o600)
  renameSync(tmp, path)
}

/** A pasted key, or one a sign-in handed over: any printable text without spaces, since some providers use long tokens or `+/=:`. */
export function saveKey(path: string, key: string): void {
  if (!/^(?!https?:)[\x21-\x7e]{8,4096}$/.test(key)) throw new Error('invalid key format')
  writeSecret(path, key)
}

export function loadKey(path: string): string | null {
  try {
    if ((statSync(path).mode & 0o077) !== 0) throw Object.assign(new Error(`Other accounts on this computer can read the key file, so it is not used. Run this, then try again: chmod 600 '${path}'`), { code: 'key-file' })
    return readFileSync(path, 'utf8').trim()
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw e
  }
}

export function redact(text: string, key: string | null): string {
  return key ? text.split(key).join('[redacted]') : text
}
