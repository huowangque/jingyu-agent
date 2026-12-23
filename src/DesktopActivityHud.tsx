import { Mic, Monitor, Square } from 'lucide-react'
import { useApp } from './controller'

export function DesktopActivityHud() {
  const c = useApp()
  const hud = c.operationHud
  if (!hud) return null

  return (
    <div
      className={`op-hud kind-${hud.kind} phase-${hud.phase}`}
      role="status"
      aria-live="polite"
      aria-label={hud.title}
    >
      <span className="op-hud-dot" aria-hidden="true" />
      <span className="op-hud-icon" aria-hidden="true">
        {hud.kind === 'desktop' ? <Monitor size={15} /> : <Mic size={15} />}
      </span>
      <div className="op-hud-copy">
        <div className="op-hud-title-row">
          <strong>{hud.title}</strong>
          {hud.steps > 0 && <b className="op-hud-step">第 {hud.steps} 步</b>}
        </div>
        {hud.detail && <small>{hud.detail}</small>}
      </div>
      <button
        type="button"
        className="op-hud-stop"
        onClick={c.stopOperationHud}
        title="立即停止当前操作"
      >
        <Square size={11} fill="currentColor" />
        <span>停止</span>
      </button>
    </div>
  )
}
