import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { Context, useController } from './controller'
import { Header, Loading } from './Layout'
import { ProjectTree } from './ProjectTree'
import { ChatSurface } from './Chat'
import { Management } from './Management'
import { Dialogs } from './Dialogs'
import { DesktopActivityHud } from './DesktopActivityHud'
import { Notifications } from './notifications'
import { Spinner } from './ui'
import 'katex/dist/katex.min.css'
import './style.css'
import './panels.css'
import './responsive.css'
import './tools.css'
import './dock.css'
import './conversation.css'
import './glass.css'
import './bento.css'
import './studio.css'
import { applyTheme, applyZoom, loadTheme, loadZoom } from './theme'

const Discussion = lazy(() => import('./Discussion').then((m) => ({ default: m.Discussion })))
const Spaces = lazy(() => import('./Spaces').then((m) => ({ default: m.Spaces })))
const Apps = lazy(() => import('./Apps').then((m) => ({ default: m.Apps })))
const Browser = lazy(() => import('./Browser').then((m) => ({ default: m.Browser })))
const AgentPages = lazy(() => import('./Agent').then((m) => ({ default: m.AgentPages })))
const AgentDialogs = lazy(() => import('./Agent').then((m) => ({ default: m.AgentDialogs })))
const VoiceBar = lazy(() => import('./VoiceBar').then((m) => ({ default: m.VoiceBar })))

const TREE_COLLAPSE_KEY = 'oc:tree-collapsed'
const initialTheme = loadTheme()
applyTheme(initialTheme.seed, initialTheme.mode, initialTheme.font)
applyZoom(loadZoom())

function RouteFallback() {
  return (
    <div className="page" style={{ display: 'grid', placeItems: 'center', minHeight: '240px' }}>
      <Spinner />
    </div>
  )
}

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

  useEffect(() => {
    const onToggle = () => handleToggleTree()
    window.addEventListener('omnicore:toggle-sidebar', onToggle)
    return () => window.removeEventListener('omnicore:toggle-sidebar', onToggle)
  }, [handleToggleTree])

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
              {route === 'chat' ? (
                <ChatSurface key={w.scope} />
              ) : (
                <Suspense fallback={<RouteFallback />}>
                  {route === 'group' ? (
                    <Discussion key={w.room} />
                  ) : route === 'space' ? (
                    <Spaces key={w.scope} />
                  ) : route === 'job' || route === 'agent' ? (
                    <AgentPages />
                  ) : route === 'browser' ? (
                    <Browser />
                  ) : route === 'apps' ? (
                    <Apps />
                  ) : (
                    <Management />
                  )}
                </Suspense>
              )}
            </section>
          </div>
          {(c.ag.form || c.ag.output) && (
            <Suspense fallback={null}>
              <AgentDialogs />
            </Suspense>
          )}
          <Dialogs />
          <DesktopActivityHud />
          {c.voiceBarOpen && (
            <Suspense fallback={null}>
              <VoiceBar />
            </Suspense>
          )}
        </div>
      )}
      <Notifications />
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
