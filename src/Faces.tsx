import { useId } from 'react'

export const faces = [
  ['whale', '小蓝鲸', '#6be0ff', '#175af0'],
  ['fox', '赤狐', '#ffd176', '#ff6923'],
  ['panda', '熊猫', '#dce9f8', '#617189'],
  ['bunny', '月兔', '#ffb2ca', '#db3f79'],
  ['cat', '蓝猫', '#c0b1ff', '#6954e9'],
  ['penguin', '企鹅', '#8bdeff', '#1263ad'],
  ['bear', '棕熊', '#ffc278', '#a3562b'],
  ['jelly', '水母', '#6ff7ce', '#038986'],
  ['star', '星星', '#ffe89b', '#f99004'],
] as const

// The avatar is a display choice. It never grants another identity's data.
export function Face({ avatar = 'whale', size = 36 }: { avatar?: string; size?: number }) {
  const id = useId().replace(/[^a-z0-9]/gi, '')
  const [kind, , tint, shade] = faces.find((f) => f[0] === avatar) ?? faces[0]
  const common = { width: size, height: size }
  if (kind === 'whale')
    return (
      <span className="team-face whale-face" style={common} aria-hidden="true">
        <img src="/whale.webp" alt="" />
      </span>
    )
  const fx = 'url(#' + id + 'f)',
    bg = 'url(#' + id + 'b)',
    cream = 'url(#' + id + 'c)'
  const dark = '#273247',
    pigment = kind === 'panda' ? dark : shade
  const sides = [false, true]
  return (
    <span className="team-face" style={common} aria-hidden="true">
      <svg viewBox="0 0 64 64" focusable="false">
        <defs>
          <linearGradient id={id + 'b'} x2=".21" y2="1">
            <stop stopColor="#fff" />
            <stop offset=".48" stopColor={tint} />
            <stop offset="1" stopColor={shade} />
          </linearGradient>
          <radialGradient id={id + 'f'} cx=".35" cy=".19" r=".86">
            <stop stopColor="#fff" stopOpacity=".8" />
            <stop offset=".27" stopColor={tint} />
            <stop offset="1" stopColor={shade} />
          </radialGradient>
          <linearGradient id={id + 'c'} x2=".2" y2="1">
            <stop stopColor="#fff" />
            <stop offset="1" stopColor="#eaf0ff" />
          </linearGradient>
        </defs>
        <circle cx="32" cy="32" r="31" fill={bg} stroke="#fff" strokeOpacity=".63" strokeWidth="1.5" />
        <ellipse cx="32" cy="49" rx="18" ry="6" fill={shade} opacity=".32" />
        {sides.map((reverse) => (
          <g key={String(reverse)} transform={reverse ? 'translate(64) scale(-1 1)' : ''}>
            {(kind === 'fox' || kind === 'cat') && (
              <>
                <path d="M10 33Q5 6 12 9Q22 11 29 19" fill={fx} stroke={shade} strokeWidth=".5" />
                <path d="M13 28Q10 11 14 14L23 21" fill={cream} />
              </>
            )}
            {(kind === 'bear' || kind === 'panda') && (
              <>
                <circle cx="15" cy="20" r="10" fill={pigment} />
                <circle cx="15" cy="20" r="6.5" fill="#071329" opacity=".24" />
              </>
            )}
            {kind === 'bunny' && (
              <>
                <ellipse transform="rotate(-13 22 18)" cx="22" cy="18" rx="7.8" ry="16" fill={cream} />
                <ellipse transform="rotate(-13 22 18)" cx="22" cy="18" rx="3.7" ry="12" fill={tint} />
              </>
            )}
            {kind === 'jelly' && (
              <path
                d="M20 42Q12 56 20 53M29 42Q21 57 28 55"
                fill="none"
                stroke={cream}
                strokeWidth="5"
                strokeLinecap="round"
              />
            )}
          </g>
        ))}
        {kind === 'penguin' ? (
          <>
            <ellipse cx="32" cy="36" rx="22" ry="24" fill={dark} />
            <path d="M32 28C18 12 1 47 23 55Q32 59 41 55C63 47 46 12 32 28" fill={cream} />
          </>
        ) : kind === 'jelly' ? (
          <path
            d="M8 37Q8 12 32 12T56 37C56 50 8 50 8 37"
            fill={fx}
            stroke="white"
            strokeOpacity=".8"
            strokeWidth="2"
          />
        ) : kind === 'star' ? (
          <path
            d="M26 13Q32 0 38 13L42 21L53 23Q65 25 55 34L48 40L49 49Q51 62 40 55L32 51L24 55Q13 62 15 49L16 40L9 34Q-1 25 11 23L22 21Z"
            fill={fx}
            stroke={cream}
            strokeWidth="1.7"
          />
        ) : (
          <ellipse
            cx="32"
            cy="36"
            rx="23"
            ry={kind === 'bunny' ? 19 : 21}
            fill={kind === 'bunny' || kind === 'panda' ? cream : fx}
          />
        )}
        {kind === 'fox' && <path d="M9 33Q24 30 32 43Q40 30 55 33C53 63 11 63 9 33" fill={cream} />}
        {kind === 'bear' && <ellipse cx="32" cy="44" rx="11" ry="8" fill="#ffead8" />}
        {sides.map((reverse) => (
          <g key={String(reverse)} transform={reverse ? 'translate(64) scale(-1 1)' : ''}>
            {kind === 'panda' && (
              <ellipse transform="rotate(23 22 34)" cx="22" cy="34" rx="7.2" ry="8.8" fill={dark} />
            )}
            <ellipse cx="23" cy="34.5" rx="3.1" ry="3.9" fill="#1a2032" />
            <circle cx="22" cy="33" r="1.1" fill="#fff" />
            <ellipse cx="17.5" cy="40.2" rx="3.6" ry="1.9" fill="#fc7e8a" opacity=".61" />
            {kind === 'cat' && (
              <path d="M8 39L16 40M9 45L16 43" stroke="#fff" strokeWidth="1.5" strokeLinecap="round" />
            )}
          </g>
        ))}
        {kind === 'penguin' ? (
          <path d="M26 40Q32 35 38 40L32 45Z" fill="#ffae15" />
        ) : kind === 'star' || kind === 'jelly' ? (
          <path d="M29 38q3 4 6 0" fill="none" stroke={dark} strokeWidth="2" strokeLinecap="round" />
        ) : (
          <>
            <path
              d="M28 39Q32 37 36 39Q36 42 32 43Q28 42 28 39"
              fill={kind === 'bunny' ? '#eb7796' : dark}
            />
            <path
              d="M26 44.5q3 3 6-1.5q3 4.5 6 1.5"
              fill="none"
              stroke={dark}
              strokeWidth="1.6"
              strokeLinecap="round"
            />
          </>
        )}
        <path
          d="M9 17Q24 -3 46 8"
          fill="none"
          stroke="#fff"
          strokeWidth="2.3"
          opacity=".5"
          strokeLinecap="round"
        />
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
