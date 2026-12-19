import { Face } from './Faces'
import { CompanySettings } from './Company'
import { personaSoul } from './company'
import { Connections } from './Connections'
import { Usage } from './Usage'
import { useState, useRef } from 'react'
import {
  Activity,
  Library,
  Plug,
  UsersRound,
  Brain,
  Check,
  ClipboardCopy,
  Cloud,
  Copy,
  Database,
  Download,
  FolderOpen,
  KeyRound,
  Link2,
  Lock,
  LogOut,
  RefreshCw,
  Settings2,
  Sparkles,
  Unlink,
  Upload,
  User,
  Zap,
} from 'lucide-react'
import { useApp } from './controller'
import { Badge, Dialog, Field, RowOption, Spinner, Switch } from './ui'
import { call, copyText, desktop, download } from './api'
import { Memories } from './Management'
import { exportCompany, prepareRestore } from './backup'
import { models, defaultSoul, type Effort, type Edit, type SettingsTab, type Status } from './types'
import { dateKey, readableTime } from './time'
import { buildICS } from './export'

function ModelSettings() {
  const c = useApp()
  const { w, profile, toast } = c
  const st = w.status!
  const [key, setKey] = useState('')
  const [persist, setPersist] = useState(st.mode === 'desktop')
  const [error, setError] = useState('')
  const [checking, setChecking] = useState(false)
  const where = st.mode === 'desktop' ? '此 Windows 账户' : '此 Linux 主机'
  const state = w.session
    ? '本次会话已连接'
    : { none: '尚未连接', remote: '使用配对服务器', server: '服务端已连接', device: '本机已连接' }[
        st.key
      ]
  const check = async (clear = false) => {
    try {
      setError('')
      setChecking(true)
      const status = await call<Status>('key', clear ? { clear: true } : { key: key.trim(), persist })
      w.updateKey(clear || persist ? '' : key.trim(), status)
      setKey('')
      void c.ag.refresh()
      toast(clear ? '已移除密钥' : 'DeepSeek 已连接')
    } catch (e) {
      setError(e instanceof Error ? e.message : '连接失败')
    } finally {
      setChecking(false)
    }
  }
  return (
    <div className="pref-body">
      <section className="pref-section">
        <div className="spread">
          <h3>DeepSeek API</h3>
          <Badge tone={w.readyForModel ? 'green' : 'gray'}>{state}</Badge>
        </div>
        <p className="subtext">用于自由对话、工具调用和联网调研。费用由 DeepSeek 按实际用量收取。</p>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            void check()
          }}
        >
          <Field name={w.readyForModel ? '更换 API Key' : 'API Key'}>
            <input
              aria-label="DeepSeek API Key"
              type="password"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              autoCapitalize="off"
              spellCheck={false}
              autoComplete="off"
              maxLength={300}
              placeholder="sk-…"
            />
          </Field>
          {!st.managed && (
            <label className="checkbox">
              <input type="checkbox" checked={persist} onChange={(e) => setPersist(e.target.checked)} />
              在{where}加密保存，供后台任务使用
            </label>
          )}
          <div className="spread">
            {st.mode === 'desktop' ? (
              <button
                className="text-button"
                type="button"
                onClick={() => void desktop('keys').catch(() => toast('无法打开浏览器'))}
              >
                获取 API Key
              </button>
            ) : (
              <a
                className="text-button"
                href="https://platform.deepseek.com/api_keys"
                target="_blank"
                rel="noreferrer"
              >
                获取 API Key
              </a>
            )}
            <div className="row-buttons">
              {(w.session || (!st.managed && ['device', 'server'].includes(st.key))) && (
                <button
                  className="bare small"
                  type="button"
                  onClick={() => {
                    if (w.session) {
                      w.updateKey('')
                      toast('已移除本次会话密钥')
                    } else void check(true)
                  }}
                  disabled={checking}
                >
                  移除密钥
                </button>
              )}
              <button className="primary small" type="submit" disabled={!key.trim() || checking}>
                {checking ? (
                  <>
                    <Spinner />
                    验证中
                  </>
                ) : (
                  '验证并连接'
                )}
              </button>
            </div>
          </div>
          {error && (
            <div className="error" role="alert">
              {error}
            </div>
          )}
        </form>
        <div className="hint">
          <Lock size={16} />
          <span>
            {persist
              ? st.mode === 'desktop'
                ? '密钥由 Windows 加密保管，不参与设备间同步。'
                : '密钥加密存储在服务器上。拥有主机管理权限的人仍可能读取它。'
              : '密钥只在本次页面会话中使用，刷新或关闭后需重新连接。'}
            {st.managed && ' 默认密钥由服务器环境变量管理。'} 发送消息或运行模型任务时，会将相关内容传给
            DeepSeek。
          </span>
        </div>
      </section>
      <section className="pref-section">
        <h3>默认模型</h3>
        <div className="model-list">
          {models.map((m, i) => (
            <button
              key={m.id}
              className={profile.model === m.id ? 'chosen' : ''}
              onClick={() => void w.saveProfile({ model: m.id })}
            >
              {i ? <Sparkles /> : <Zap />}
              <span>
                <strong>{m.name}</strong>
                <small>{m.desc}</small>
              </span>
              {profile.model === m.id && <Check />}
            </button>
          ))}
        </div>
        <RowOption
          label="智能执行"
          desc="在聊天中识别目标，选择工具并准备执行。关闭后仍可从任务中心手动发起。"
        >
          <Switch
            label="智能执行"
            value={profile.agent}
            set={(agent) => void w.saveProfile({ agent })}
          />
        </RowOption>
        <RowOption
          label="思考等级"
          desc="应用于 DeepSeek 对话和新任务。等级越高，通常响应越慢，消耗更多。"
        >
          <select
            aria-label="思考等级"
            className="fit"
            value={profile.effort}
            onChange={(e) => void w.saveProfile({ effort: e.target.value as Effort })}
          >
            <option value="none">关闭</option>
            <option value="low">Low · 低</option>
            <option value="high">High · 高</option>
            <option value="max">Max · 最高</option>
          </select>
        </RowOption>
      </section>
    </div>
  )
}

function SoulSettings() {
  const c = useApp()
  const { w, profile, toast } = c
  const [draft, setDraft] = useState(profile.soul)
  const [inspect, setInspect] = useState('')
  const learned = w.memories.filter((m) => m.data.learned)
  const soul = w.memories.filter((m) => m.data.category === '灵魂')
  const compact = c.chat.compact
  const number = compact?.count ?? 0
  const update = async () => {
    if (/sk-[a-z0-9_-]{12,}|密钥|密码|授权码|验证码/i.test(draft)) {
      toast('请不要保存凭据或密钥')
      return
    }
    if (await w.saveProfile({ soul: draft.trim() })) {
      setDraft(draft.trim())
      toast('灵魂设定已保存')
    }
  }
  return (
    <div className="pref-body">
      <section className="pref-section">
        <div className="spread">
          <h3>灵魂设定</h3>
          <Badge tone="purple">{profile.name}的交流方式</Badge>
        </div>
        <p className="subtext">
          写下你希望{profile.name}
          扮演的角色、语气和做事习惯。它会在对话和模型任务中参考这些设定，不会改变工具权限。
        </p>
        <button className="company-new pref-common" onClick={() => c.company('shared')}>
          <UsersRound size={16} />
          共享记忆与灵魂<span>{w.sharedMemories.length} 条</span>
        </button>
        <small className="meta">{w.profile.name} · 个人灵魂</small>
        <textarea
          aria-label="灵魂设定"
          rows={4}
          maxLength={3000}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <div className="spread">
          <button
            className="text-button"
            onClick={() =>
              setDraft(
                w.scope || profile.name !== '小鲸'
                  ? personaSoul(w.profile.name, w.profile.role)
                  : defaultSoul,
              )
            }
          >
            恢复初始内容
          </button>
          <button
            className="primary small"
            disabled={profile.soul === draft.trim()}
            onClick={() => void update()}
          >
            保存设定
          </button>
        </div>
      </section>
      <section className="pref-section">
        <h3>持续学习</h3>
        <RowOption label="参考个人记忆" desc="关闭后不再自动学习，聊天不引用已有记忆。">
          <Switch
            label="参考个人记忆"
            value={profile.memory}
            set={(memory) => void w.saveProfile({ memory })}
          />
        </RowOption>
        <RowOption label="自动更新记忆" desc="从你明确说出的喜好、身份和习惯中提取长期信息。">
          <Switch
            label="自动更新记忆"
            disabled={!profile.memory}
            value={profile.autoMemory && profile.memory}
            set={(autoMemory) => void w.saveProfile({ autoMemory })}
          />
        </RowOption>
        <RowOption
          label="自动更新灵魂"
          desc="根据“以后请先给结论”等反馈，更新交流风格。手写的设定始终保留。"
        >
          <Switch
            label="自动更新灵魂"
            disabled={!profile.memory}
            value={profile.autoSoul && profile.memory}
            set={(autoSoul) => void w.saveProfile({ autoSoul })}
          />
        </RowOption>
        <div className="hint">
          只从你在对话中输入的短句学习。附件、网页、邮件、应用窗口和模型回复都不会直接写入长期记忆。
        </div>
        {!!(learned.length || soul.length) && (
          <div className="spread">
            <strong>近期学习</strong>
            <button className="text-button" onClick={() => c.memories()}>
              管理全部记忆
            </button>
          </div>
        )}
        {w.memories
          .filter((m) => m.data.learned || m.data.category === '灵魂')
          .slice(0, 8)
          .map((m) => (
            <div key={m.id} className="learned-line">
              <div className="spread">
                <Badge tone={m.data.category === '灵魂' ? 'purple' : 'blue'}>{m.data.category}</Badge>
                <small>{m.data.active ? readableTime(new Date(m.at)) : '已停用'}</small>
              </div>
              <p>{m.data.text}</p>
              <div className="row-buttons">
                {m.data.learned?.previous && (
                  <button
                    className="text-button"
                    onClick={() =>
                      void w.commit({
                        ...m,
                        expected: m.version,
                        data: {
                          ...m.data,
                          text: m.data.learned!.previous!,
                          learned: { ...m.data.learned!, previous: undefined },
                        },
                      })
                    }
                  >
                    恢复上一版
                  </button>
                )}
                <button className="text-button" onClick={() => c.editMemory(m.data, m.id)}>
                  编辑
                </button>
                <button
                  className="text-button danger-text"
                  onClick={() => void c.removeRow(m, '已忘记')}
                >
                  忘记
                </button>
              </div>
            </div>
          ))}
      </section>
      <section className="pref-section">
        <div className="spread">
          <h3>上下文压缩</h3>
          <Badge tone="green">自动</Badge>
        </div>
        <p className="subtext">
          长对话自动保留摘要、最近消息和与当前问题相关的原文，原始消息可随时回看。已整理 {number}{' '}
          条早期消息，无额外模型调用。
        </p>
        {compact && (
          <div>
            <button className="text-button" onClick={() => setInspect(inspect ? '' : 'yes')}>
              {inspect ? '收起摘要' : '查看上下文摘要'}
            </button>
            {inspect && <pre className="plain-preview">{compact.summary || '未找到需要压缩的文本'}</pre>}
          </div>
        )}
      </section>
    </div>
  )
}

function PersonalSettings() {
  const c = useApp()
  const { w, toast, profile } = c
  const [name, setName] = useState(profile.nickname)
  const [permission, setPermission] = useState(
    'Notification' in window ? Notification.permission : 'unsupported',
  )
  return (
    <div className="pref-body">
      <section className="pref-section">
        <h3>我的称呼</h3>
        <form
          className="nickname"
          onSubmit={async (e) => {
            e.preventDefault()
            if (await w.saveProfile({ nickname: name.trim() })) toast('称呼已更新')
          }}
        >
          <Face avatar={profile.avatar} size={33} />
          <input
            aria-label="我的称呼"
            maxLength={20}
            placeholder={'希望' + profile.name + '怎么称呼你？'}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="primary small" disabled={name.trim() === profile.nickname}>
            保存
          </button>
        </form>
      </section>
      <section className="pref-section">
        <h3>主动性</h3>
        <div className="initiative-options" role="group" aria-label="主动性">
          {(
            [
              ['quiet', '按需'],
              ['normal', '适中'],
              ['high', '主动'],
            ] as const
          ).map(([k, title]) => (
            <button
              key={k}
              aria-pressed={profile.initiative === k}
              onClick={() => void w.saveProfile({ initiative: k })}
            >
              {title}
            </button>
          ))}
        </div>
        <p className="subtext">
          {!profile.agent
            ? '智能执行已关闭。开启后将按所选级别处理。'
            : profile.initiative === 'high'
              ? '我会直接处理明确的简报、附件整理、公开网页和调研请求。白天会留意时间冲突、临近安排和未完成的事。'
              : profile.initiative === 'normal'
                ? '我会反馈任务进度、提醒日程冲突。多步任务开始前会先和你确认。'
                : '你交代时我再帮忙，保留你明确设置的提醒和定时任务。'}
        </p>
        {profile.initiative !== 'quiet' && profile.agent && (
          <small className="subtext">
            主动提醒时段为当地 08:00 到 22:00，每天最多 4
            条日程建议。主动检查在本机完成，不消耗模型用量。
          </small>
        )}
        {profile.agent && profile.initiative === 'high' && (
          <small className="subtext">
            主动发起的公开调研和模型分析会使用已连接的
            DeepSeek。涉及对外发送、移动文件或更改已有日程时，仍会等你确认。
          </small>
        )}
      </section>
      <section className="pref-section">
        <h3>对话与个性化</h3>
        <RowOption label="参考近期日程" desc="使用相关日程的时间和标题来回答问题。">
          <Switch
            label="参考近期日程"
            value={profile.agenda}
            set={(agenda) => void w.saveProfile({ agenda })}
          />
        </RowOption>
        <RowOption label="自动朗读回复" desc="使用系统或浏览器提供的语音。">
          <Switch
            label="自动朗读回复"
            value={profile.voice}
            set={(voice) => {
              if (!voice && 'speechSynthesis' in window) speechSynthesis.cancel()
              void w.saveProfile({ voice })
            }}
          />
        </RowOption>
        <p className="subtext">智能执行中的工具权限按任务单独选择。</p>
      </section>
      <section className="pref-section">
        <h3>提醒与快捷键</h3>
        {w.status?.mode === 'desktop' ? (
          <>
            <RowOption label="系统通知" desc="关闭窗口后鲸屿留在托盘，右键托盘图标可完全退出。">
              <button
                className="subtle small"
                onClick={() => void desktop('test-notification').catch(() => toast('未能发送通知'))}
              >
                发送测试
              </button>
            </RowOption>
            <RowOption
              label="唤起鲸屿"
              desc={w.status.hotkey ? '鲸屿在托盘运行时也可使用。' : '全局快捷键被其他应用占用。'}
            >
              <kbd>Ctrl Shift Space</kbd>
            </RowOption>
          </>
        ) : (
          <RowOption
            label="浏览器日程提醒"
            desc={
              permission === 'denied'
                ? '系统已禁止通知，请在站点权限中设置。'
                : '保持页面打开才能收到浏览器提醒。'
            }
          >
            <button
              disabled={permission !== 'default'}
              className="subtle small"
              onClick={async () => {
                try {
                  setPermission(await Notification.requestPermission())
                } catch {
                  toast('浏览器不支持系统通知')
                }
              }}
            >
              {permission === 'granted'
                ? '已开启'
                : permission === 'denied'
                  ? '已禁止'
                  : permission === 'unsupported'
                    ? '不可用'
                    : '允许通知'}
            </button>
          </RowOption>
        )}
        <RowOption label="全局搜索">
          <kbd>Ctrl K</kbd>
        </RowOption>
        <RowOption label="消息换行">
          <kbd>Shift Enter</kbd>
        </RowOption>
      </section>
    </div>
  )
}

function SyncSettings() {
  const c = useApp()
  const { w, toast } = c
  const st = w.status!
  const [address, setAddress] = useState(st.sync.address || '')
  const [token, setToken] = useState('')
  const [pairing, setPairing] = useState('')
  const [error, setError] = useState('')
  const [sending, setSending] = useState(false)
  const [checked, setChecked] = useState(false)
  const isDesktop = st.mode === 'desktop'
  const action = async (path: string, body = {}) => {
    setError('')
    setSending(true)
    try {
      const resp = await call<Status>(path, body)
      w.setStatus(resp)
      if (path === 'disconnect') {
        setAddress('')
        setToken('')
        setChecked(false)
      }
      if (path === 'connect') {
        setToken('')
        await call('sync', {})
      }
      await w.refresh()
      toast(
        path === 'connect'
          ? '已连接服务器'
          : path === 'disconnect'
            ? '已断开连接，本机记录仍保留'
            : '同步已完成',
      )
    } catch (e) {
      setError(e instanceof Error ? e.message : '同步失败')
    } finally {
      setSending(false)
    }
  }
  const copyPair = async () => {
    try {
      const { token } = await call<{ token: string }>('pairing', {}, { 'X-Xiaojing-Action': 'pair' })
      try {
        await copyText(token)
        toast('令牌已复制，请仅粘贴到自己的客户端')
      } catch {
        setPairing(token)
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '无法获取令牌')
    }
  }
  return (
    <div className="pref-body">
      <section className="pref-section">
        <div className="spread">
          <h3>{isDesktop ? '配对 Linux 服务端' : '连接 Windows 客户端'}</h3>
          <Badge tone={isDesktop && !st.sync.address ? 'gray' : st.sync.error ? 'orange' : 'green'}>
            {!isDesktop ? '在线' : st.sync.address ? (st.sync.error ? '同步暂停' : '已配对') : '仅本机'}
          </Badge>
        </div>
        <p className="subtext">
          同步对话、记忆、资料库、收藏和待办。任务及附件留在执行它的主机，在客户端的任务中心切换查看。
        </p>
        {isDesktop ? (
          st.sync.address ? (
            <div className="pref-section">
              <RowOption label="服务器" desc={st.sync.address}>
                <button className="subtle small" disabled={sending} onClick={() => void action('sync')}>
                  {sending ? <Spinner /> : <RefreshCw />}同步
                </button>
              </RowOption>
              <p className="meta">
                {st.sync.last ? '上次同步 ' + readableTime(new Date(st.sync.last)) : '等待首次同步'}
              </p>
              {st.sync.error && <p className="error">{st.sync.error}</p>}
              <p className="hint">
                断开后双方各保留一份现有数据。再次配对会合并记录，同一条以最后修改时间为准。
              </p>
              <button
                className="subtle danger-text"
                disabled={sending}
                onClick={() => void action('disconnect')}
              >
                <Unlink />
                断开配对
              </button>
            </div>
          ) : (
            <form
              onSubmit={(e) => {
                e.preventDefault()
                void action('connect', { address: address.trim(), token: token.trim() })
              }}
            >
              <Field name="服务器地址">
                <input
                  required
                  type="url"
                  placeholder="https://your-server.example"
                  value={address}
                  onChange={(e) => setAddress(e.target.value)}
                />
              </Field>
              <button
                type="button"
                className="text-button"
                onClick={() => setAddress('http://127.0.0.1:13981')}
              >
                使用云试用隧道地址
              </button>
              <Field name="配对令牌">
                <input
                  type="password"
                  required
                  autoComplete="off"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  placeholder="粘贴服务器配对令牌"
                />
              </Field>
              <p className="hint">
                远程地址需使用 HTTPS。云试用版先运行随附的连接脚本，再选择隧道地址。配对令牌由 Windows
                加密保存。
              </p>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => setChecked(e.target.checked)}
                />
                将本机记录与这台服务器合并，之后自动同步修改与删除
              </label>
              <button className="primary" disabled={sending || !token.trim() || !address || !checked}>
                {sending ? <Spinner /> : <Link2 />}配对并同步
              </button>
            </form>
          )
        ) : (
          <>
            {st.mode === 'preview' ? (
              <>
                <div className="hint">
                  当前是登录保护的个人云试用版。Windows 客户端通过 SSH 隧道配对，浏览器地址仅供网页登录。
                </div>
                {st.downloads && (
                  <div className="row-buttons">
                    <a className="soft-blue small" href="/downloads/XiaoJing-Windows-x64.zip" download>
                      <Download size={16} />
                      Windows x64
                    </a>
                    <a className="subtle small" href="/downloads/XiaoJing-Windows-ARM64.zip" download>
                      Windows ARM64
                    </a>
                  </div>
                )}
                <ol className="steps">
                  <li>
                    在 Windows 安装并登录 Codex CLI，运行试用连接包内的「连接云试用.cmd」，保持窗口开启。
                  </li>
                  <li>在鲸屿客户端的「设置 · 设备同步」中选择「使用云试用隧道地址」。</li>
                  <li>复制下面的配对令牌到客户端并确认合并。</li>
                </ol>
                <button className="primary" onClick={() => void copyPair()}>
                  <ClipboardCopy />
                  复制配对令牌
                </button>
                {pairing && (
                  <input
                    aria-label="仅供本人使用的配对令牌"
                    readOnly
                    value={pairing}
                    onFocus={(e) => e.target.select()}
                  />
                )}
              </>
            ) : (
              <>
                <div className="hint">
                  在 Windows 客户端打开「设置 · 设备同步」，填写本服务端的 HTTPS
                  地址和配对令牌。令牌位于服务端的 access.token 文件，或由管理员设置。
                </div>
                <button className="subtle" onClick={() => void c.copy(location.origin)}>
                  <Copy />
                  复制服务端地址
                </button>
              </>
            )}
            <p className="subtext">
              配对令牌能访问你的个人数据，请勿转发。DeepSeek API Key 不会通过同步传输。
            </p>
          </>
        )}
        {error && (
          <p role="alert" className="error">
            {error}
          </p>
        )}
      </section>
      <section className="pref-section">
        <h3>后台执行</h3>
        <p className="subtext">
          {st.mode === 'preview'
            ? '这台试用主机会休眠，唤醒后会继续处理任务，错过多个周期只补跑一次。'
            : isDesktop
              ? '本机任务需要保持鲸屿在托盘运行。配对后，选择 Linux 作为执行端，即使电脑关机也可由运行中的主机继续处理。'
              : 'Linux 服务运行期间，关闭网页后任务仍会继续。'}
        </p>
      </section>
    </div>
  )
}

function DataSettings() {
  const c = useApp()
  const { w, toast } = c
  const ref = useRef<HTMLInputElement>(null)
  const [restore, setRestore] = useState<Edit[]>([])
  const [busy, setBusy] = useState(false)
  const backup = () => {
    download(
      '鲸屿-备份-' + dateKey() + '.json',
      JSON.stringify(exportCompany(w.all)),
      'application/json',
    )
  }
  const onFile = async (file?: File) => {
    setRestore([])
    if (!file) return
    try {
      if (file.size > 50 * 1024 * 1024) throw new Error('文件超过 50 MB')
      const data = JSON.parse(await file.text())
      const items = prepareRestore(data, w.all)
      setRestore(items)
      if (!items.length) toast('没有可以新增的记录。')
    } catch (e) {
      toast(e instanceof Error ? e.message : '备份格式有误')
    }
  }
  const runRestore = async () => {
    setBusy(true)
    let batch: Edit[] = []
    let n = 0
    try {
      for (const edit of restore) {
        const size = new Blob([JSON.stringify(edit)]).size
        if (n + size > 8 * 1024 * 1024 || batch.length >= 500) {
          if (!(await w.rawCommit(...batch))) return
          batch = []
          n = 0
        }
        n += size
        batch.push(edit)
      }
      if (await w.rawCommit(...batch)) toast('已恢复 ' + restore.length + ' 条记录')
    } finally {
      setBusy(false)
      setRestore([])
    }
  }
  return (
    <div className="pref-body">
      <section className="pref-section">
        <h3>个人记录</h3>
        <p className="subtext">
          备份包括对话、待办、记忆、资料库、偏好和收藏。文件包含私人数据，请妥善保管。密钥、配对令牌和任务中心记录不包含在内。
        </p>
        <RowOption label="保存个人记录" desc="导出所有助理、群组和共享空间的记录。请妥善保管。">
          <button className="subtle small" onClick={backup}>
            <Download />
            导出
          </button>
        </RowOption>
        <RowOption label="从备份恢复" desc="只添加缺失项，不覆盖当前内容。">
          <button className="subtle small" onClick={() => ref.current?.click()}>
            <Upload />
            选择备份
          </button>
        </RowOption>
        <input
          hidden
          ref={ref}
          type="file"
          accept=".json"
          onChange={(e) => {
            void onFile(e.target.files?.[0])
            e.target.value = ''
          }}
        />
        {!!restore.length && (
          <div className="hint vertical">
            <p>准备添加 {restore.length} 条记录。若有新资料监听任务，恢复资料也会触发处理。</p>
            <div className="row-buttons">
              <button className="bare small" disabled={busy} onClick={() => setRestore([])}>
                取消
              </button>
              <button className="soft-blue small" disabled={busy} onClick={() => void runRestore()}>
                {busy ? <Spinner /> : '确认恢复'}
              </button>
            </div>
          </div>
        )}
        <RowOption label="导出日历" desc="将有日期的未完成事项保存为 ICS。">
          <button
            className="subtle small"
            disabled={!w.tasks.some((t) => t.data.date && !t.data.done)}
            onClick={() => download('鲸屿日程.ics', buildICS(w.tasks), 'text/calendar;charset=utf-8')}
          >
            <Download />
            导出
          </button>
        </RowOption>
        {w.status?.mode === 'desktop' && (
          <RowOption label="本机工作文件夹" desc="本机 Agent 仅在此文件夹内整理和读取授权的文档。">
            <button className="subtle small" onClick={() => void desktop('folder', w.scope)}>
              <FolderOpen />
              打开
            </button>
          </RowOption>
        )}
        {w.status?.mode === 'server' && (
          <button className="subtle" onClick={w.logout}>
            <LogOut />
            退出此设备
          </button>
        )}
      </section>
      <section className="pref-section">
        <h3>关于鲸屿</h3>
        <p className="subtext">鲸屿 {w.status?.version}</p>
        <button className="text-button" onClick={c.guide}>
          查看使用指南
        </button>
      </section>
    </div>
  )
}
export function Settings({ initial }: { initial: SettingsTab }) {
  const c = useApp()
  const tab = initial
  const setTab = (tab: SettingsTab) => c.settings(tab)
  const tabs = [
    ['model', '连接模型', KeyRound],
    ['connections', '接入', Plug],
    ['company', '我的团队', UsersRound],
    ['usage', '用量', Activity],
    ['personal', '个人偏好', User],
    ['library', '记忆与资料', Library],
    ['soul', '记忆与灵魂', Brain],
    ['sync', '设备同步', Cloud],
    ['data', '数据管理', Database],
  ] as const
  return (
    <Dialog className="settings-dialog" title="设置" icon={Settings2} close={() => c.setModal(null)}>
      <div className="settings-grid">
        <nav>
          {tabs.map(([k, label, I]) => (
            <button
              className={tab === k ? 'chosen' : ''}
              aria-current={tab === k ? 'page' : undefined}
              key={k}
              onClick={() => setTab(k)}
            >
              <I size={17} />
              {label}
            </button>
          ))}
        </nav>
        {tab === 'company' ? (
          <CompanySettings />
        ) : tab === 'model' ? (
          <ModelSettings />
        ) : tab === 'connections' ? (
          <Connections initial={c.modal?.type === 'settings' ? c.modal.service : undefined} />
        ) : tab === 'usage' ? (
          <Usage />
        ) : tab === 'personal' ? (
          <PersonalSettings />
        ) : tab === 'library' ? (
          <Memories />
        ) : tab === 'soul' ? (
          <SoulSettings />
        ) : tab === 'sync' ? (
          <SyncSettings />
        ) : (
          <DataSettings />
        )}
      </div>
    </Dialog>
  )
}
