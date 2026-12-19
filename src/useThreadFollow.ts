import { useLayoutEffect, useRef, type RefObject } from 'react'

// When a caption, keyboard or rotation changes the viewport, the browser
// can report a scroll before ResizeObserver runs. Ignore that reflow, so
// it never looks like the reader has intentionally scrolled into history.
export function useThreadFollow(
  surface: RefObject<HTMLElement | null>,
  threshold: number,
  onAway?: (away: boolean) => void,
) {
  const follow = useRef(true)
  useLayoutEffect(() => {
    const view = surface.current
    if (!view) return
    let top = view.getBoundingClientRect().top
    let width = view.clientWidth
    let height = view.clientHeight
    const scrolled = () => {
      if (width !== view.clientWidth || height !== view.clientHeight) return
      follow.current = view.scrollHeight - view.scrollTop - height < threshold
      onAway?.(!follow.current)
    }
    const resize = new ResizeObserver(() => {
      const next = view.getBoundingClientRect().top
      width = view.clientWidth
      height = view.clientHeight
      if (follow.current) view.scrollTop = view.scrollHeight
      else if (view.scrollTop > 0 && next !== top) view.scrollTop += next - top
      top = next
    })
    view.addEventListener('scroll', scrolled, { passive: true })
    resize.observe(view)
    if (view.firstElementChild) resize.observe(view.firstElementChild)
    return () => {
      resize.disconnect()
      view.removeEventListener('scroll', scrolled)
    }
  }, [surface, threshold, onAway])
  return follow
}
