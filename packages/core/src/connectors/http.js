// Copied from flisk-sh/connectors worker/src/http.js by code-copy.mjs. Do not edit here.
export async function readCappedText(source, max) {
  const declared = source.headers && source.headers.get ? Number(source.headers.get('content-length')) : Number.NaN;
  if (Number.isFinite(declared) && declared > max) return null;
  if (!source.body) {
    const bytes = new Uint8Array(await source.arrayBuffer());
    return bytes.byteLength > max ? null : new TextDecoder().decode(bytes);
  }
  const reader = source.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(bytes);
}

// `text` without the "/" characters at its end, found by a scan from the end.
export function trimTrailingSlashes(text) {
  let end = text.length;
  while (end > 0 && text[end - 1] === '/') end--;
  return text.slice(0, end);
}
