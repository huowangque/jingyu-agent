import { Settings } from 'lucide-react'
import { useApp } from './controller'

export type DockKind =
  | 'company'
  | 'space'
  | 'messages'
  | 'tasks'
  | 'calendar'
  | 'apps'
  | 'stars'
  | 'search'
  | 'settings'
  | 'help'

// One family of symbols for the sidebar. The silhouette, stroke and selected
// state use the same ink as the label, independent of a panel's background.
const shapes = {
  messages: (
    <path d="M21.6 11.7c0 4.64-4.33 8.32-9.61 8.32a11 11 0 0 1-3.99-.7l-4.9 1.44 1.45-4C3.2 15.34 2.4 13.6 2.4 11.7c0-4.66 4.3-8.4 9.59-8.4s9.61 3.74 9.61 8.4Z" />
  ),
  company: (
    <>
      <circle cx="9.3" cy="8" r="3.7" />
      <path d="M2.2 19.3c.37-3.6 3.27-5.48 7.1-5.48s6.72 1.87 7.08 5.48c.04.43-.2.7-.7.7H2.9c-.48 0-.74-.27-.7-.7ZM15.55 4.98a3.26 3.26 0 0 1 .12 6.37m1.86 2.78c2.63.64 4.1 2.46 4.26 5.03.03.5-.23.84-.76.84h-1.9" />
    </>
  ),
  space: (
    <path d="M2.1 8.75h19.8M4.65 4.5h4.23a2.5 2.5 0 0 1 1.82.78l1.14 1.2h7.52c1.69 0 2.54 1.04 2.54 2.66v7.82c0 1.63-.94 2.54-2.55 2.54H4.65c-1.61 0-2.55-.91-2.55-2.54v-9.9c0-1.62.93-2.56 2.55-2.56Z" />
  ),
  tasks: (
    <>
      <rect width="17.75" height="18" rx="4.25" x="3.125" y="3" />
      <path d="m7.35 12.1 3.1 3.12 6.4-6.6" strokeWidth="1.95" />
    </>
  ),
  calendar: (
    <>
      <rect x="3" y="4.36" width="18" height="16.88" rx="3.72" />
      <path d="M7.5 2.7v3.1m9-3.1v3.1M3 9.1h18" />
    </>
  ),
  apps: [3, 13.6].flatMap((x) =>
    [3, 13.6].map((y) => <rect key={x + ',' + y} x={x} y={y} width="7.4" height="7.4" rx="2.12" />),
  ),
  stars: (
    <path d="M11.15 3.19a.94.94 0 0 1 1.7 0l2.55 5.2 5.65.84c.88.13 1.2 1.1.58 1.71l-4.12 4.02.98 5.61c.14.84-.7 1.42-1.44 1.02L12 18.94l-5.05 2.65c-.74.4-1.58-.18-1.44-1.02l.98-5.61-4.12-4.02c-.62-.61-.3-1.58.58-1.71l5.65-.84Z" />
  ),
  search: (
    <>
      <circle cx="10.32" cy="10.32" r="7.19" />
      <path d="m15.63 15.63 5.56 5.56" strokeWidth="2" />
    </>
  ),
  help: (
    <path d="M12 6c-3-1.9-6.23-2.3-9.6-1.33v14.12C5.74 17.86 9 18.2 12 20.14c3-1.94 6.26-2.28 9.6-1.35V4.67C18.23 3.7 15 4.1 12 6Zm0 0v13.95" />
  ),
}
export function DockIcon({ kind }: { kind: DockKind }) {
  const { now } = useApp()
  return (
    <i className={'dock-art dock-' + kind} aria-hidden="true">
      {kind === 'settings' ? (
        <Settings />
      ) : (
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.65"
          strokeLinecap="round"
          strokeLinejoin="round"
          focusable="false"
        >
          {shapes[kind]}
          {kind === 'calendar' && (
            <text
              x="12"
              y="18.35"
              textAnchor="middle"
              fontSize="9.3"
              fontWeight="650"
              fill="currentColor"
              stroke="none"
            >
              {now.getDate()}
            </text>
          )}
        </svg>
      )}
    </i>
  )
}
