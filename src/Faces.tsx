export const faces = [
  ['whale', '灵核', 'primary', 'primary-container'],
  ['fox', '研策', 'primary', 'primary-container'],
  ['panda', '架构', 'secondary', 'secondary-container'],
  ['bunny', '文书', 'tertiary', 'tertiary-container'],
  ['cat', '洞察', 'tertiary', 'tertiary-container'],
  ['penguin', '运维', 'secondary', 'secondary-container'],
  ['bear', '工程', 'primary', 'primary-container'],
  ['jelly', '探索', 'tertiary', 'tertiary-container'],
  ['star', '枢纽', 'primary', 'primary-container'],
] as const

// The avatar is a visual emblem only. It never grants access to another identity's data.
export function Face({ avatar = 'whale', size = 36 }: { avatar?: string; size?: number }) {
  const [kind, , tone = 'primary', box = 'primary-container'] =
    faces.find((f) => f[0] === avatar) ?? faces[0]
  const common = { width: size, height: size }
  const bg = `var(--md-sys-color-${box})`
  const fg = `var(--md-sys-color-on-${box})`
  const accent = `var(--md-sys-color-${tone})`

  if (kind === 'whale')
    return (
      <span className="team-face m3-emblem brand-face" style={common} aria-hidden="true">
        <svg viewBox="0 0 64 64" focusable="false">
          <rect x="2" y="2" width="60" height="60" rx="18" fill="var(--md-sys-color-primary-container)" />
          <rect x="14" y="14" width="18" height="36" rx="7" fill="var(--md-sys-color-primary)" />
          <rect x="36" y="14" width="14" height="16" rx="6" fill="var(--md-sys-color-on-primary-container)" opacity="0.72" />
          <rect x="36" y="34" width="14" height="16" rx="6" fill="var(--md-sys-color-tertiary)" opacity="0.88" />
          <circle cx="23" cy="24" r="3" fill="var(--md-sys-color-on-primary)" />
        </svg>
      </span>
    )

  return (
    <span className="team-face m3-emblem" style={common} aria-hidden="true">
      <svg viewBox="0 0 64 64" focusable="false">
        <rect x="2" y="2" width="60" height="60" rx="18" fill={bg} />

        {kind === 'fox' && (
          <g>
            <polygon points="32,14 50,46 14,46" fill={fg} opacity="0.2" />
            <polygon points="32,20 44,44 20,44" fill={accent} />
            <circle cx="32" cy="37" r="4.2" fill={bg} />
          </g>
        )}
        {kind === 'panda' && (
          <g>
            <rect x="15" y="15" width="15" height="15" rx="5" fill={accent} />
            <rect x="34" y="15" width="15" height="15" rx="5" fill={fg} opacity="0.25" />
            <rect x="15" y="34" width="15" height="15" rx="5" fill={fg} opacity="0.25" />
            <rect x="34" y="34" width="15" height="15" rx="5" fill={accent} opacity="0.6" />
          </g>
        )}
        {kind === 'bunny' && (
          <g>
            <rect x="17" y="13" width="30" height="38" rx="9" fill={fg} opacity="0.16" />
            <rect x="23" y="22" width="18" height="4" rx="2" fill={accent} />
            <rect x="23" y="31" width="13" height="3.5" rx="1.75" fill={fg} opacity="0.65" />
            <rect x="23" y="39" width="16" height="3.5" rx="1.75" fill={fg} opacity="0.45" />
          </g>
        )}
        {kind === 'cat' && (
          <g>
            <path d="M12 32 Q32 13 52 32 Q32 51 12 32 Z" fill={fg} opacity="0.18" />
            <circle cx="32" cy="32" r="8" fill={accent} />
            <circle cx="34.5" cy="29.5" r="2.3" fill={bg} />
          </g>
        )}
        {kind === 'penguin' && (
          <g>
            <polygon points="32,13 49,22.5 49,41.5 32,51 15,41.5 15,22.5" fill={fg} opacity="0.18" />
            <polygon points="32,22 41,27 41,37 32,42 23,37 23,27" fill={accent} />
          </g>
        )}
        {kind === 'bear' && (
          <g>
            <circle cx="32" cy="32" r="16" fill={fg} opacity="0.16" />
            <circle cx="32" cy="32" r="8" fill="none" stroke={accent} strokeWidth="4" />
            <rect x="29.5" y="11" width="5" height="7" rx="2.5" fill={accent} />
            <rect x="29.5" y="46" width="5" height="7" rx="2.5" fill={accent} />
          </g>
        )}
        {kind === 'jelly' && (
          <g>
            <path d="M32 12 L49 32 L32 52 L15 32 Z" fill={fg} opacity="0.18" />
            <path d="M32 20 L42 32 L32 44 L22 32 Z" fill={accent} />
            <circle cx="32" cy="32" r="3.4" fill={bg} />
          </g>
        )}
        {kind === 'star' && (
          <g>
            <path d="M32 18 L32 46 M18 32 L46 32" stroke={accent} strokeWidth="2.4" strokeLinecap="round" opacity="0.55" />
            <circle cx="32" cy="32" r="6.5" fill={accent} />
            <circle cx="32" cy="17" r="4" fill={fg} opacity="0.45" />
            <circle cx="47" cy="32" r="4" fill={fg} opacity="0.45" />
            <circle cx="32" cy="47" r="4" fill={fg} opacity="0.45" />
            <circle cx="17" cy="32" r="4" fill={fg} opacity="0.45" />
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
