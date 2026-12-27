export const faces = [
  ['whale', '灵核', 'slate', 'slate-soft'],
  ['fox', '研策', 'indigo', 'indigo-soft'],
  ['panda', '架构', 'teal', 'teal-soft'],
  ['bunny', '文书', 'plum', 'plum-soft'],
  ['cat', '洞察', 'sage', 'sage-soft'],
  ['penguin', '运维', 'slate', 'slate-soft'],
  ['bear', '工程', 'amber', 'amber-soft'],
  ['jelly', '探索', 'terracotta', 'terracotta-soft'],
  ['star', '枢纽', 'indigo', 'indigo-soft'],
] as const

// The avatar is a visual emblem only. It never grants access to another identity's data.
export function Face({ avatar = 'whale', size = 36 }: { avatar?: string; size?: number }) {
  const [kind, , tone = 'slate', box = 'slate-soft'] =
    faces.find((f) => f[0] === avatar) ?? faces[0]
  const common = { width: size, height: size }
  const bg = `var(--oc-hue-${box})`
  const accent = `var(--oc-hue-${tone})`

  if (kind === 'whale')
    return (
      <span className="team-face m3-emblem brand-face" style={common} aria-hidden="true">
        <svg viewBox="0 0 64 64" focusable="false">
          <rect x="2" y="2" width="60" height="60" rx="14" fill="var(--md-sys-color-primary)" />
          <circle cx="32" cy="32" r="16" fill="none" stroke="var(--md-sys-color-on-primary)" strokeWidth="3.6" />
          <path d="M22.5 41.5 L41.5 22.5" stroke="var(--md-sys-color-on-primary)" strokeWidth="3.6" strokeLinecap="round" />
          <circle cx="32" cy="32" r="4.2" fill="var(--md-sys-color-primary)" stroke="var(--md-sys-color-on-primary)" strokeWidth="2.8" />
        </svg>
      </span>
    )

  return (
    <span className="team-face m3-emblem" style={common} aria-hidden="true">
      <svg viewBox="0 0 64 64" focusable="false">
        <rect
          x="2.5"
          y="2.5"
          width="59"
          height="59"
          rx="14"
          fill={bg}
          stroke="var(--md-sys-color-outline-variant)"
          strokeWidth="1.5"
        />

        {kind === 'fox' && (
          <g fill="none" stroke={accent} strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round">
            <polygon points="32,16 48,45 16,45" />
            <circle cx="32" cy="36" r="3.2" fill={accent} stroke="none" />
          </g>
        )}
        {kind === 'panda' && (
          <g fill="none" stroke={accent} strokeWidth="3">
            <rect x="17" y="17" width="12" height="12" rx="3" fill={accent} />
            <rect x="35" y="17" width="12" height="12" rx="3" />
            <rect x="17" y="35" width="12" height="12" rx="3" />
            <rect x="35" y="35" width="12" height="12" rx="3" opacity="0.55" />
          </g>
        )}
        {kind === 'bunny' && (
          <g stroke={accent} strokeWidth="3.2" strokeLinecap="round">
            <line x1="20" y1="22" x2="44" y2="22" />
            <line x1="20" y1="32" x2="38" y2="32" />
            <line x1="20" y1="42" x2="32" y2="42" opacity="0.65" />
          </g>
        )}
        {kind === 'cat' && (
          <g fill="none" stroke={accent} strokeWidth="3.2">
            <path d="M14 32 Q32 16 50 32 Q32 48 14 32 Z" />
            <circle cx="32" cy="32" r="5" fill={accent} stroke="none" />
          </g>
        )}
        {kind === 'penguin' && (
          <g fill="none" stroke={accent} strokeWidth="3.2" strokeLinejoin="round">
            <polygon points="32,15 47,23.5 47,40.5 32,49 17,40.5 17,23.5" />
            <circle cx="32" cy="32" r="4.5" fill={accent} stroke="none" />
          </g>
        )}
        {kind === 'bear' && (
          <g fill="none" stroke={accent} strokeWidth="3.2" strokeLinecap="round">
            <circle cx="32" cy="32" r="11" />
            <path d="M32 14 V20 M32 44 V50 M14 32 H20 M44 32 H50" />
          </g>
        )}
        {kind === 'jelly' && (
          <g fill="none" stroke={accent} strokeWidth="3.2" strokeLinejoin="round">
            <polygon points="32,15 48,32 32,49 16,32" />
            <circle cx="32" cy="32" r="3.6" fill={accent} stroke="none" />
          </g>
        )}
        {kind === 'star' && (
          <g stroke={accent} strokeWidth="2.8" strokeLinecap="round">
            <path d="M32 17 V47 M17 32 H47" opacity="0.45" />
            <circle cx="32" cy="32" r="5.5" fill={accent} stroke="none" />
            <circle cx="32" cy="17" r="3.2" fill={accent} stroke="none" />
            <circle cx="47" cy="32" r="3.2" fill={accent} stroke="none" />
            <circle cx="32" cy="47" r="3.2" fill={accent} stroke="none" />
            <circle cx="17" cy="32" r="3.2" fill={accent} stroke="none" />
          </g>
        )}
      </svg>
    </span>
  )
}

export function Stack({ avatars, size = 40 }: { avatars: string[]; size?: number }) {
  const shown = avatars.slice(0, 3)
  return (
    <span className={'people-stack count-' + shown.length} style={{ width: size, height: size }}>
      {shown.map((face, i) => (
        <Face avatar={face} key={i} size={size * (shown.length === 2 ? 0.7 : 0.62)} />
      ))}
    </span>
  )
}
