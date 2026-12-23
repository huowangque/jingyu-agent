import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react'
import { Hash, MessageSquarePlus, Mic, MicOff, Send, Settings2, ShieldAlert, Square, X } from 'lucide-react'
import { useApp } from './controller'
import { desktopOp, liveWsUrl, voiceOp } from './api'
import { WaveAnimator, loudness } from './wave'
import type { ApprovalRequest } from './types'

type VoiceMode = 'local' | 'cloud_stt' | 'live'
type BarState = 'idle' | 'connecting' | 'listening' | 'transcribing' | 'working' | 'waiting' | 'error'

type VoiceCfg = {
  mode: VoiceMode
  language: 'auto' | 'zh' | 'en'
  sttProvider: string
  liveProvider: string
  sampleRate: number
  whoHears: string
}

type NumberItem = {
  index: number
  role: string
  name: string
  x: number
  y: number
}

const STATE_LABEL: Record<BarState, string> = {
  idle: '待命',
  connecting: '连接中',
  listening: '聆听中',
  transcribing: '识别中',
  working: '执行中',
  waiting: '待确认',
  error: '出错',
}

function shortWho(cfg: VoiceCfg | null): string {
  if (!cfg) return '加载中'
  if (cfg.mode === 'live') return `实时对话 · ${cfg.liveProvider}`
  if (cfg.mode === 'cloud_stt') {
    return cfg.sttProvider === 'whisper_local' ? '仅本机 · whisper.cpp' : `云端转写 · ${cfg.sttProvider}`
  }
  return '本机离线语音'
}

export function VoiceBar() {
  const c = useApp()
  const [cfg, setCfg] = useState<VoiceCfg | null>(null)
  const [state, setState] = useState<BarState>('idle')
  const [micActive, setMicActive] = useState(false)
  const [boundScope, setBoundScope] = useState(c.w.scope)
  const [boundName, setBoundName] = useState(c.profile.name)
  const [launchReason, setLaunchReason] = useState('')
  const [transcript, setTranscript] = useState('')
  const [reply, setReply] = useState('')
  const [lastTrace, setLastTrace] = useState('')
  const [error, setError] = useState('')
  const [cmdText, setCmdText] = useState('')
  const [approval, setApproval] = useState<ApprovalRequest | null>(null)
  const [numbers, setNumbers] = useState<NumberItem[]>([])
  const [numbersBusy, setNumbersBusy] = useState(false)

  const canvasRef = useRef<HTMLCanvasElement>(null)
  const waveRef = useRef<WaveAnimator | null>(null)
  const wsRef = useRef<WebSocket | null>(null)
  const streamRef = useRef<MediaStream | null>(null)
  const audioCtxRef = useRef<AudioContext | null>(null)
  const workletRef = useRef<AudioNode | null>(null)
  const micActiveRef = useRef(false)
  const hostMicRef = useRef(false)
  const cfgRef = useRef<VoiceCfg | null>(null)
  const handledSeqRef = useRef<number>(0)

  useEffect(() => {
    cfgRef.current = cfg
  }, [cfg])

  useEffect(() => {
    if (!canvasRef.current) return
    const wave = new WaveAnimator(canvasRef.current)
    wave.start()
    waveRef.current = wave
    return () => {
      wave.stop()
      waveRef.current = null
    }
  }, [])

  useEffect(() => {
    let alive = true
    voiceOp<VoiceCfg>({ op: 'status' })
      .then((res) => {
        if (alive) setCfg(res)
      })
      .catch(() => {
        if (alive) setError('无法读取语音配置，请检查服务状态。')
      })
    return () => {
      alive = false
    }
  }, [])

  const stopAudio = useCallback(() => {
    micActiveRef.current = false
    hostMicRef.current = false
    setMicActive(false)
    if (workletRef.current) {
      try {
        workletRef.current.disconnect()
      } catch {}
      workletRef.current = null
    }
    if (audioCtxRef.current) {
      void audioCtxRef.current.close().catch(() => {})
      audioCtxRef.current = null
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop())
      streamRef.current = null
    }
    waveRef.current?.set(0)
  }, [])

  const handleWsEvent = useCallback((ev: Record<string, unknown>) => {
    const type = String(ev.type || '')
    if (type === 'state') {
      const next = String(ev.state || 'idle') as BarState
      if (next in STATE_LABEL) setState(next)
      if (next === 'listening') setError('')
    } else if (type === 'level') {
      const lv = Number(ev.level || 0)
      if (hostMicRef.current && Number.isFinite(lv)) waveRef.current?.set(lv)
    } else if (type === 'ready') {
      setError('')
    } else if (type === 'transcript') {
      setTranscript(String(ev.text || ''))
      if (ev.final) setReply('')
    } else if (type === 'delta') {
      setReply((prev) => prev + String(ev.text || ''))
      setState('working')
    } else if (type === 'tool_call' || type === 'tool_result') {
      const tr = (ev.trace || {}) as { name?: string; status?: string }
      const tag = tr.status === 'done' ? '完成' : tr.status === 'denied' ? '已拒绝' : tr.status === 'error' ? '失败' : '执行中'
      setLastTrace(`${tr.name || 'desktop'} · ${tag}`)
    } else if (type === 'approval') {
      setApproval(ev.approval as ApprovalRequest)
      setState('waiting')
    } else if (type === 'numbers') {
      setNumbers(Array.isArray(ev.controls) ? (ev.controls as NumberItem[]) : [])
    } else if (type === 'done') {
      const txt = String(ev.text || '')
      if (txt) setReply(txt)
      setApproval(null)
      setState(micActiveRef.current ? 'listening' : 'idle')
    } else if (type === 'error') {
      setError(String(ev.message || '语音操控发生错误'))
      setState('error')
    }
  }, [])

  const ensureSocket = useCallback((): Promise<WebSocket> => {
    const cur = wsRef.current
    if (cur && cur.readyState === WebSocket.OPEN) return Promise.resolve(cur)
    if (cur && cur.readyState === WebSocket.CONNECTING) {
      return new Promise((resolve, reject) => {
        const onOpen = () => {
          cleanup()
          resolve(cur)
        }
        const onErr = () => {
          cleanup()
          reject(new Error('实时语音连接失败'))
        }
        const cleanup = () => {
          cur.removeEventListener('open', onOpen)
          cur.removeEventListener('error', onErr)
        }
        cur.addEventListener('open', onOpen)
        cur.addEventListener('error', onErr)
      })
    }
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(liveWsUrl())
      ws.binaryType = 'arraybuffer'
      wsRef.current = ws
      const timer = window.setTimeout(() => {
        ws.close()
        reject(new Error('连接实时语音通道超时'))
      }, 8000)
      ws.onopen = () => {
        clearTimeout(timer)
        resolve(ws)
      }
      ws.onerror = () => {
        clearTimeout(timer)
        reject(new Error('无法连接到 /ws/live 实时通道'))
      }
      ws.onmessage = (msg) => {
        if (typeof msg.data !== 'string') return
        try {
          handleWsEvent(JSON.parse(msg.data) as Record<string, unknown>)
        } catch {}
      }
      ws.onclose = () => {
        if (wsRef.current === ws) wsRef.current = null
        stopAudio()
      }
    })
  }, [handleWsEvent, stopAudio])

  const sendJson = useCallback(
    async (payload: Record<string, unknown>) => {
      const ws = await ensureSocket()
      ws.send(JSON.stringify(payload))
    },
    [ensureSocket],
  )

  const sendCommand = useCallback(
    async (raw: string, overrideScope?: string) => {
      const text = raw.trim()
      if (!text) return
      setError('')
      setTranscript(text)
      setReply('')
      setState('working')
      try {
        await sendJson({ type: 'command', text, scope: overrideScope ?? boundScope })
      } catch (e) {
        setError(e instanceof Error ? e.message : '指令发送失败')
        setState('error')
      }
    },
    [boundScope, sendJson],
  )

  const startPcmCapture = useCallback(async (ws: WebSocket, sampleRate: number) => {
    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('browser_mic_unavailable')
    }
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    })
    streamRef.current = stream
    const audioCtx = new AudioContext({ sampleRate })
    audioCtxRef.current = audioCtx
    const src = audioCtx.createMediaStreamSource(stream)

    const pushSamples = (pcm: Int16Array) => {
      waveRef.current?.set(loudness(pcm))
      if (ws.readyState === WebSocket.OPEN && micActiveRef.current) {
        ws.send(pcm.buffer)
      }
    }

    if (audioCtx.audioWorklet) {
      try {
        await audioCtx.audioWorklet.addModule('/pcm-worklet.js')
        const node = new AudioWorkletNode(audioCtx, 'pcm')
        node.port.onmessage = (ev: MessageEvent<ArrayBuffer>) => {
          pushSamples(new Int16Array(ev.data))
        }
        src.connect(node)
        workletRef.current = node
        return
      } catch {
        // Fallback to ScriptProcessorNode when AudioWorklet fails to load.
      }
    }

    const proc = audioCtx.createScriptProcessor(2048, 1, 1)
    proc.onaudioprocess = (ev) => {
      const input = ev.inputBuffer.getChannelData(0)
      const pcm = new Int16Array(input.length)
      for (let i = 0; i < input.length; i++) {
        const clamped = Math.max(-1, Math.min(1, input[i]))
        pcm[i] = clamped * 32767
      }
      pushSamples(pcm)
    }
    src.connect(proc)
    proc.connect(audioCtx.destination)
    workletRef.current = proc
  }, [])

  const startListening = useCallback(
    async (modeOverride?: string) => {
      setError('')
      setState('connecting')
      try {
        const latest = await voiceOp<VoiceCfg>({ op: 'status' }).catch(() => cfgRef.current)
        if (!latest) throw new Error('未读取到语音配置')
        setCfg(latest)
        const effMode =
          modeOverride === 'local' || modeOverride === 'cloud_stt' || modeOverride === 'live'
            ? modeOverride
            : latest.mode
        const ws = await ensureSocket()
        const rate = effMode === 'live' ? latest.sampleRate || 16000 : 16000
        try {
          await startPcmCapture(ws, rate)
          hostMicRef.current = false
          ws.send(JSON.stringify({ type: 'start', mode: effMode, source: 'browser' }))
        } catch {
          // Automatically fall back to backend host microphone when browser capture is unavailable.
          hostMicRef.current = true
          ws.send(JSON.stringify({ type: 'start', mode: effMode, source: 'host_mic' }))
        }
        micActiveRef.current = true
        setMicActive(true)
        setState('listening')
      } catch (e) {
        stopAudio()
        setError(e instanceof Error ? e.message : '启动语音监听失败')
        setState('error')
      }
    },
    [ensureSocket, startPcmCapture, stopAudio],
  )

  const stopAll = useCallback(() => {
    stopAudio()
    setApproval(null)
    setState('idle')
    const ws = wsRef.current
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'stop' }))
    }
  }, [stopAudio])

  useEffect(() => {
    const sig = c.voiceLaunchSignal
    if (!sig || sig.seq === handledSeqRef.current) return
    handledSeqRef.current = sig.seq
    if (sig.action === 'stop') {
      stopAll()
      if (sig.close) c.setVoiceBarOpen(false)
      return
    }
    const targetScope = sig.scope ?? c.w.scope
    setBoundScope(targetScope)
    setBoundName(sig.assistantName || c.profile.name)
    setLaunchReason(sig.reason || '')
    if (sig.initialCommand) {
      void sendCommand(sig.initialCommand, targetScope)
    }
    if (sig.autoListen) {
      void startListening(sig.mode)
    }
  }, [c, c.voiceLaunchSignal, sendCommand, startListening, stopAll])

  useEffect(() => {
    if (state === 'idle' || state === 'error') {
      c.setVoiceHud(null)
      return
    }
    const phase = state === 'waiting' ? 'waiting' : state === 'listening' ? 'listening' : 'active'
    const detail = lastTrace ? `${STATE_LABEL[state]} · ${lastTrace}` : `${shortWho(cfg)} · ${STATE_LABEL[state]}`
    c.setVoiceHud({
      kind: 'voice',
      phase,
      title: `${boundName} 实时语音操控中`,
      detail,
      steps: 0,
    })
  }, [state, lastTrace, boundName, cfg, c.setVoiceHud])

  useEffect(() => {
    return () => {
      c.setVoiceHud(null)
      stopAudio()
      if (wsRef.current) {
        try {
          wsRef.current.close()
        } catch {}
        wsRef.current = null
      }
    }
  }, [stopAudio, c.setVoiceHud])

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault()
    if (!cmdText.trim()) return
    const text = cmdText
    setCmdText('')
    void sendCommand(text)
  }

  const handleApproval = async (decision: 'approve' | 'approve_session' | 'reject') => {
    if (!approval) return
    try {
      await sendJson({ type: 'approval', id: approval.id, decision })
      setApproval(null)
      setState(decision === 'reject' ? (micActiveRef.current ? 'listening' : 'idle') : 'working')
    } catch (e) {
      setError(e instanceof Error ? e.message : '提交确认失败')
    }
  }

  const toggleNumbers = async () => {
    setNumbersBusy(true)
    try {
      if (numbers.length) {
        await desktopOp({ op: 'numbers_hide' })
        setNumbers([])
      } else {
        const res = await desktopOp<{ count?: number; controls?: NumberItem[] }>({ op: 'numbers_show' })
        const list = res.controls || []
        setNumbers(list)
        setReply(list.length ? `已标注 ${list.length} 个可交互控件（20 秒内有效），点击下方编号或说出「点击编号 N」。` : '当前前台窗口未识别到可标注控件。')
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '获取控件编号失败')
    } finally {
      setNumbersBusy(false)
    }
  }

  const closeBar = () => {
    stopAll()
    c.setVoiceBarOpen(false)
  }

  const canSessionAllow = !!approval && approval.risk === 'medium' && approval.allowSession !== false

  return (
    <aside className={'voice-bar state-' + state} aria-label="语音与桌面操控栏">
      <div className="voice-bar-head">
        <span className={'voice-state-pill s-' + state}>{STATE_LABEL[state]}</span>
        <span className="voice-owner-pill" title={launchReason || `当前绑定助理：${boundName}`}>
          {boundName}
        </span>
        <span className="voice-who-pill" title={cfg?.whoHears || ''}>
          {shortWho(cfg)}
        </span>
        <canvas ref={canvasRef} className="voice-wave-canvas" aria-hidden="true" />
        <div className="voice-bar-tools">
          <button
            type="button"
            className={'voice-tool-btn' + (micActive ? ' active' : '')}
            onClick={() => (micActive ? stopAudio() : void startListening())}
            title={micActive ? '暂停麦克风' : '开始语音聆听'}
            aria-label={micActive ? '暂停麦克风' : '开始语音聆听'}
            aria-pressed={micActive}
          >
            {micActive ? <Mic size={16} /> : <MicOff size={16} />}
          </button>
          <button
            type="button"
            className={'voice-tool-btn' + (numbers.length ? ' active' : '')}
            onClick={() => void toggleNumbers()}
            disabled={numbersBusy}
            title={numbers.length ? '隐藏控件编号' : '显示前台控件编号'}
            aria-label="显示编号"
          >
            <Hash size={15} />
            <span>编号</span>
          </button>
          <button
            type="button"
            className="voice-tool-btn"
            onClick={() => c.settings('voice')}
            title="插件与语音设置"
            aria-label="插件与语音设置"
          >
            <Settings2 size={16} />
          </button>
          <button
            type="button"
            className="voice-stop-btn"
            onClick={stopAll}
            title="立即停止语音与桌面操作"
          >
            <Square size={12} fill="currentColor" />
            <span>停止</span>
          </button>
          <button
            type="button"
            className="voice-tool-btn"
            onClick={closeBar}
            title="收起语音栏 (Esc)"
            aria-label="关闭语音栏"
          >
            <X size={16} />
          </button>
        </div>
      </div>

      {launchReason && <div className="voice-reason-line">由 {boundName} 主动唤起：{launchReason}</div>}

      {approval && (
        <div className={'voice-approval risk-' + approval.risk} role="alertdialog" aria-label="确认桌面操作">
          <div className="voice-approval-head">
            <ShieldAlert size={16} />
            <strong>{approval.title}</strong>
            <span className="voice-risk-tag">{approval.risk === 'high' ? '高风险' : '需确认'}</span>
          </div>
          {approval.summary && <p>{approval.summary}</p>}
          <div className="voice-approval-actions">
            <button type="button" className="voice-btn-primary" onClick={() => void handleApproval('approve')}>
              允许一次
            </button>
            {canSessionAllow && (
              <button type="button" className="voice-btn-tonal" onClick={() => void handleApproval('approve_session')}>
                本轮自动允许
              </button>
            )}
            <button type="button" className="voice-btn-danger" onClick={() => void handleApproval('reject')}>
              拒绝
            </button>
          </div>
        </div>
      )}

      {(transcript || reply || lastTrace || error) && (
        <div className="voice-feed">
          {transcript && (
            <div className="voice-line user">
              <span>你：{transcript}</span>
              <button
                type="button"
                className="voice-fill-btn"
                title="填入当前对话输入框"
                onClick={() => {
                  c.setDraft((v) => (v ? `${v} ${transcript}` : transcript))
                  c.focus()
                }}
              >
                <MessageSquarePlus size={12} />
                <span>填入对话</span>
              </button>
            </div>
          )}
          {reply && <div className="voice-line reply">{reply}</div>}
          {lastTrace && <div className="voice-line trace">{lastTrace}</div>}
          {error && <div className="voice-line err" role="alert">{error}</div>}
        </div>
      )}

      {!!numbers.length && (
        <div className="voice-numbers" aria-label="控件编号列表">
          {numbers.slice(0, 12).map((n) => (
            <button
              key={n.index}
              type="button"
              className="voice-num-chip"
              onClick={() => void sendCommand(`点击编号 ${n.index}`)}
              title={`${n.role}: ${n.name}`}
            >
              <b>#{n.index}</b>
              <span>{n.name}</span>
            </button>
          ))}
          {numbers.length > 12 && <span className="voice-num-more">+{numbers.length - 12}</span>}
        </div>
      )}

      <form className="voice-form" onSubmit={handleSubmit}>
        <input
          type="text"
          value={cmdText}
          onFocus={() => {
            if (micActiveRef.current) stopAudio()
          }}
          onChange={(e) => {
            if (micActiveRef.current) stopAudio()
            setCmdText(e.target.value)
          }}
          placeholder="输入指令（例如：打开计算器、向下滚动、显示编号），输入时自动暂停麦克风"
          aria-label="语音或桌面操控指令输入"
        />
        <button type="submit" className="voice-send-btn" disabled={!cmdText.trim()} aria-label="发送指令">
          <Send size={15} />
          <span>执行</span>
        </button>
      </form>
    </aside>
  )
}
