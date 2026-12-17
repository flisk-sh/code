// The Mac app keeps its Code and Browser switch off the task title: it needs to know where the sidebar ends.
// Only its web view has the "sidebar" handler; a plain browser tab sends nothing.
type Win = { webkit?: { messageHandlers?: { sidebar?: { postMessage: (x: number) => void } } }; addEventListener: (n: string, f: () => void, c?: boolean) => void; removeEventListener: (n: string, f: () => void, c?: boolean) => void; getComputedStyle: (e: unknown) => { zoom?: string } }
type Doc = { documentElement: unknown; querySelector: (s: string) => { closest: (s: string) => { getBoundingClientRect: () => { right: number } } | null } | null }

/** Where the sidebar ends, in the units the window uses (CSS pixels times page zoom); 0 when there is no sidebar. */
export function sidebarRight(doc: Doc, win: Win): number {
  const nav = doc.querySelector('.fl-sidehead')?.closest('nav,aside,[class*=SideNav]')
  return nav ? nav.getBoundingClientRect().right * (parseFloat(win.getComputedStyle(doc.documentElement).zoom ?? '') || 1) : 0
}

/** Tells the Mac app on load, when the sidebar is resized or toggled, and when the window is resized. Returns the way to stop, or null outside the Mac app. */
export function watchSidebar(win: Win = window as any, doc: Doc = document as any): (() => void) | null {
  const handler = win.webkit?.messageHandlers?.sidebar
  if (!handler) return null
  const send = () => handler.postMessage(sidebarRight(doc, win))
  const seen = new ResizeObserver(() => { send(); const nav = doc.querySelector('.fl-sidehead')?.closest('nav,aside,[class*=SideNav]'); if (nav) seen.observe(nav as unknown as Element) })
  seen.observe(doc.documentElement as Element)
  // A toggle animates the sidebar's width; the end of it is when the edge is final.
  win.addEventListener('resize', send)
  win.addEventListener('transitionend', send, true)
  send()
  return () => { seen.disconnect(); win.removeEventListener('resize', send); win.removeEventListener('transitionend', send, true) }
}
