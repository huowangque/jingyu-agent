import { useState } from 'react'
import { Discussion } from './Discussion'
import { Spaces } from './Spaces'
import { Apps } from './Apps'
import { Browser } from './Browser'
import { createRoot } from 'react-dom/client'
import { Context, useController } from './controller'
import { BentoTopbar, Header, Loading } from './Layout'
import { ProjectTree } from './ProjectTree'
import { ChatSurface } from './Chat'
import { Management } from './Management'
import { AgentPages, AgentDialogs } from './Agent'
import { Dialogs } from './Dialogs'
import { DesktopActivityHud } from './DesktopActivityHud'
import { VoiceBar } from './VoiceBar'
import { Notifications } from './notifications'
import './style.css'
import './panels.css'
import './responsive.css'
import './tools.css'
import './dock.css'
import './conversation.css'
import './glass.css'
import './bento.css'
import { applyTheme, loadTheme } from './theme'

const initialTheme = loadTheme()
applyTheme(initialTheme.seed, initialTheme.mode)

function App() {
  const c = useController()
  const { route, w } = c
  const [treeDrawer, setTreeDrawer] = useState(false)

  const wideRoute = route === 'browser' || route === 'apps'

  return (
    <Context.Provider value={c}>
      {w.screen !== 'ready' ? (
        <Loading />
      ) : (
        <div className={'app bento-shell route-' + route}>
          <BentoTopbar onToggleTree={() => setTreeDrawer((prev) => !prev)} />
          <div className="bento-body">
            {!wideRoute && (
              <ProjectTree drawerOpen={treeDrawer} onCloseDrawer={() => setTreeDrawer(false)} />
            )}
            <section className="workspace bento-hero" key={w.scope}>
              <Header />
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
