import { useCallback, useState } from 'react'
import { Discussion } from './Discussion'
import { Spaces } from './Spaces'
import { Apps } from './Apps'
import { Browser } from './Browser'
import { createRoot } from 'react-dom/client'
import { Context, useController } from './controller'
import { Header, Loading } from './Layout'
import { ProjectTree } from './ProjectTree'
import { ChatSurface } from './Chat'
import { Management } from './Management'
import { AgentPages, AgentDialogs } from './Agent'
import { Dialogs } from './Dialogs'
import { DesktopActivityHud } from './DesktopActivityHud'
import { VoiceBar } from './VoiceBar'
import { Notifications } from './notifications'
import 'katex/dist/katex.min.css'
import './style.css'
import './panels.css'
import './responsive.css'
import './tools.css'
import './dock.css'
import './conversation.css'
import './glass.css'
import './bento.css'
import { applyTheme, applyZoom, loadTheme, loadZoom } from './theme'

const TREE_COLLAPSE_KEY = 'oc:tree-collapsed'
const initialTheme = loadTheme()
applyTheme(initialTheme.seed, initialTheme.mode, initialTheme.font)
applyZoom(loadZoom())

function App() {
  const c = useController()
  const { route, w } = c
  const [treeDrawer, setTreeDrawer] = useState(false)
  const [treeCollapsed, setTreeCollapsed] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TREE_COLLAPSE_KEY) === '1'
    } catch {
      return false
    }
  })

  const toggleTreeCollapsed = useCallback(() => {
    setTreeCollapsed((prev) => {
      const next = !prev
      try {
        localStorage.setItem(TREE_COLLAPSE_KEY, next ? '1' : '0')
      } catch {}
      return next
    })
  }, [])

  const wideRoute = route === 'browser' || route === 'apps'
  const effectiveCollapsed = treeCollapsed || wideRoute

  const handleToggleTree = useCallback(() => {
    if (wideRoute || window.matchMedia('(max-width: 860px)').matches) {
      setTreeDrawer((prev) => !prev)
      return
    }
    toggleTreeCollapsed()
  }, [wideRoute, toggleTreeCollapsed])

  return (
    <Context.Provider value={c}>
      {w.screen !== 'ready' ? (
        <Loading />
      ) : (
        <div className={'app bento-shell route-' + route}>
          <div className={'bento-body' + (effectiveCollapsed ? ' tree-collapsed' : '')}>
            <ProjectTree
              drawerOpen={treeDrawer}
              onCloseDrawer={() => setTreeDrawer(false)}
              collapsed={treeCollapsed}
              onToggleCollapse={toggleTreeCollapsed}
              overlayOnly={wideRoute}
            />
            <section className="workspace bento-hero" key={w.scope}>
              <Header treeCollapsed={effectiveCollapsed} onToggleTree={handleToggleTree} />
              {route === 'group' ? (
                <Discussion key={w.room} />
              ) : route === 'space' ? (
                <Spaces key={w.scope} />
              ) : route === 'chat' ? (
                <ChatSurface key={w.scope} />
              ) : route === 'job' || route === 'agent' ? (
                <AgentPages />
              ) : route === 'browser' ? (
                <Browser />
              ) : route === 'apps' ? (
                <Apps />
              ) : (
                <Management />
              )}
            </section>
          </div>
          <AgentDialogs />
          <Dialogs />
          <DesktopActivityHud />
          {c.voiceBarOpen && <VoiceBar />}
        </div>
      )}
      <Notifications />
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
