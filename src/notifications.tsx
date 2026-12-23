import { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { useApp } from './controller'

export function Notifications() {
  const { notice, setNotice } = useApp()
  const [parent, setParent] = useState<Element>(document.body)
  // A save can close its dialog and post a notification in one React commit.
  // Resolve the top layer after the commit, never in the detached old dialog.
  useLayoutEffect(() => {
    if (!notice) return
    const update = () =>
      setParent(Array.from(document.querySelectorAll('dialog[open]')).at(-1) ?? document.body)
    update()
    const changes = new MutationObserver(update)
    changes.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open'],
    })
    return () => changes.disconnect()
  }, [notice])
  if (!notice) return null
  return createPortal(
    <div className="toast" role="status">
      {notice.text}
      {notice.undo && (
        <button
          onClick={() => {
            setNotice(null)
            notice.undo?.()
          }}
        >
          {notice.label}
        </button>
      )}
    </div>,
    parent.isConnected ? parent : document.body,
  )
}
