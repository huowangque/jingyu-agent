import { Discussion } from './Discussion'
import { Spaces } from './Spaces'
import { Apps } from './Apps'
import { Browser } from './Browser'
import { createRoot } from 'react-dom/client'
import { Context, useController } from './controller'
import { Sidebar, Header, Loading } from './Layout'
import { ChatSurface } from './Chat'
import { Management } from './Management'
import { AgentPages, AgentDialogs } from './Agent'
import { Dialogs } from './Dialogs'
import { Notifications } from './notifications'
import './style.css'
import './panels.css'
import './responsive.css'
import './tools.css'
import './dock.css'
import './conversation.css'
import './glass.css'

function App() {
  const c = useController()
  const { route, w } = c
  return (
    <Context.Provider value={c}>
      {w.screen !== 'ready' ? (
        <Loading />
      ) : (
        <div className={'app route-' + route}>
          <Sidebar />
          <section className="workspace" key={w.scope}>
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
          <AgentDialogs />
          <Dialogs />
        </div>
      )}
      <Notifications />
    </Context.Provider>
  )
}
createRoot(document.getElementById('root')!).render(<App />)
