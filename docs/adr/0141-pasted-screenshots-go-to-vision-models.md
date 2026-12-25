# ADR-141: A pasted screenshot reaches a vision model as an image

**Status:** Accepted (item 6 amended 2026-12-09)
**Date:** 2026-12-08

## Context

The owner pasted three screenshots into the Flisk Code composer and each was refused: "Screenshot … is too large
(a message holds 20000 characters)". Attachments were text only (one message string, ceiling 20,000 characters),
so a screenshot either failed the size check or was refused as binary. The app has no way to show a model a
screenshot, which is how most UI bugs are reported.

The providers the app talks to are OpenAI-compatible, and the ones the owner uses (Nexus on Fireworks, OpenCode Go)
serve vision models that take `image_url` content parts, as does flisk-inference's contract for models that support
them.

## Decision

1. The composer accepts `image/png`, `image/jpeg`, `image/webp` and `image/gif` files, at most 4 per message, each up
   to 4 MB of pixels. Anything else is refused with its own reason; the 20,000-character text limit is unchanged and
   does not count image bytes.
2. An image travels as `{ name, mediaType, base64 }` in the message request, beside the text. The transcript row keeps
   only the words plus `Attached image: name`; the bytes live in memory until the provider call is built.
3. The user message reaches the provider as OpenAI vision content: one `text` part, then one `image_url` part per
   image, as a `data:` URL. Messages without images stay plain strings.
4. The token estimate counts each image as 1,000 tokens, not its base64 length, so budgeting never drops a message
   because of bytes it does not send as text.
5. A model without vision answers with the provider's own error. The composer's text says the image is attached; a
   text-only model may describe or ignore it.
6. Claude (this computer) receives the pixels. On a turn with images, and Claude Code 2.1.332 or later, the command
   line gains `--input-format stream-json` and stdin is one JSON user line: the text, then one base64 `image` block per
   image (same caps as item 1). Claude Code keeps the blocks in its own session transcript, so a later text-only turn
   resumed with `--resume` still sees them and Flisk Code sends nothing again. The preflight and the folder follow-up
   stay plain text. An older Claude Code gets the words plus "[N attached images not passed to this model]". Checked
   with the real program: a PNG with a word drawn in it was read back, on the same turn and on a resumed one.

## Consequences

- Screenshots work on vision models, which is where the owner's provider sits. On flisk-inference, whose request body
  is capped at 64 KB, an image makes the request fail: the default provider is not a vision path.
- Image bytes are never written to the thread file or the journal. Each sent image is saved under
  `<data>/images/<task>/<id>` (0600, id of 32 hex characters), at most 50 MB per task and 500 MB in all, oldest
  first; the thread row keeps `{ id, name, mediaType }`. `GET /api/tasks/:id/images/:imageId` (session cookie, saved
  type, `nosniff`) shows it again after a restart or a fork, which copies its pictures. Deleting the task deletes
  them. Only the chat page allows `img-src 'self'`; every other page keeps `'none'`. A picture dropped by a cap
  leaves its row without a thumbnail. A follow-up on Claude Code resumes its own session, which holds the pixels.
- The body limit applies before any turn runs; a 4 MB image becomes about 5.3 MB of base64 inside one JSON request,
  which a direct provider request accepts.
- Same-user secrets are not involved: an image is what the person picked, and redaction does not apply to pixels.

## Alternatives considered

- **Save the image into the project and give the model a path.** For a direct provider no model reads a path. For
  Claude Code the Read tool does show pixels, but it needs a folder the approval hook must open, a cleanup, and a
  tool call per image; stdin blocks need none of that (item 6).
- **Downscale every screenshot first.** Helps the body limit on flisk-inference but cannot get under 64 KB; still
  needs the vision path.
- **Text extraction (OCR) in the app.** A whole dependency and it loses layout, which is the point of a screenshot.
