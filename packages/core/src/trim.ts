/** `text` without the characters of `chars` at its end. A scan from the end, so a long run elsewhere costs nothing. */
export function trimEndChars(text: string, chars: string): string {
  let end = text.length
  while (end > 0 && chars.includes(text[end - 1]!)) end--
  return text.slice(0, end)
}
