// @ts-nocheck
// Thumbnails of attached images: in the composer before sending (with a remove button) and in the sent message (ADR-141).
import { useRef, useState } from 'react'
import { HStack, VStack } from '@astryxdesign/core/Stack'
import { Lightbox } from '@astryxdesign/core/Lightbox'
import { Text } from '@astryxdesign/core/Text'
import { Thumbnail } from '@astryxdesign/core/Thumbnail'
import { bytesOf, previewUrl, sentImages, sizeLabel } from './images'

// Opens one image over the page. Esc and the backdrop close it; focus goes back to the thumbnail that opened it.
function useViewer() {
  const [at, setAt] = useState(-1)
  const from = useRef(null)
  return {
    at,
    open: (i, e) => { from.current = e?.currentTarget ?? document.activeElement; setAt(i) },
    close: () => { setAt(-1); const el = from.current; setTimeout(() => el?.isConnected && el.focus?.(), 0) },
  }
}

// `media` is [{ src, name }]: blob previews in the composer, the task's image route in the thread.
const View = ({ viewer, media }) => (
  <Lightbox isOpen={viewer.at >= 0} onOpenChange={(o) => !o && viewer.close()} index={Math.max(0, viewer.at)} onIndexChange={(i) => viewer.open(i)} hasZoom media={media.map((m) => ({ src: m.src, alt: `Attached image ${m.name}`, caption: m.name }))} />
)

/** What is about to be sent: a thumbnail per image with its name and size, and a remove button. */
export function ComposerImages({ images, onRemove }) {
  const viewer = useViewer()
  if (!images.length) return null
  return (
    <>
      <HStack gap={2} wrap="wrap" role="list" aria-label="Attached images">
        {images.map((img, i) => (
          <VStack key={img.name} gap={1} role="listitem" className="fl-thumb">
            <Thumbnail src={previewUrl(img)} alt={`Attached image ${img.name}`} label={img.name} showRemoveOn="always" onRemove={() => onRemove(img.name)} onClick={(e) => viewer.open(i, e)} />
            <Text type="supporting" color="secondary" className="fl-thumb-name">{img.name} · {sizeLabel(bytesOf(img.base64))}</Text>
          </VStack>
        ))}
      </HStack>
      <View viewer={viewer} media={images.map((i) => ({ src: previewUrl(i), name: i.name }))} />
    </>
  )
}

// One sent image from the server route. A file the server no longer has (a cap dropped it, or it was deleted) says so.
function SentImage({ src, name, onOpen }) {
  const [gone, setGone] = useState(false)
  if (gone) return <Text type="supporting" color="secondary" role="img" aria-label={`Image ${name} not kept`}>Image {name} not kept</Text>
  return <Thumbnail src={src} alt={`Attached image ${name}`} label={name} onClick={onOpen} onError={() => setGone(true)} />
}

/** The words of a sent message, and under them its images, always from the task's image route (they survive a reload). */
export function MessageBody({ text, pics, task }) {
  const viewer = useViewer()
  const { words, shown } = sentImages(text, pics)
  const said = <span className="fl-words">{shown.length ? words : text}</span>
  if (!shown.length) return said
  const route = (id) => `/api/tasks/${task}/images/${id}`
  const live = shown.filter((s) => s.id).map((s) => ({ name: s.name, src: route(s.id) }))
  return (
    <>
      {said}
      <HStack gap={2} wrap="wrap" className="fl-sent-images">
        {shown.map((s, i) => s.id
          ? <SentImage key={s.id} src={route(s.id)} name={s.name} onOpen={(e) => viewer.open(live.findIndex((l) => l.src === route(s.id)), e)} />
          : <Text key={`${i}-${s.name}`} type="supporting" color="secondary">Image {s.name} not kept</Text>)}
      </HStack>
      <View viewer={viewer} media={live} />
    </>
  )
}
