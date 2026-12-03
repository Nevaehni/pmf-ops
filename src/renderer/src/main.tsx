// First: moves browser-storage keys an older build wrote before any store reads them.
import './lib/legacyStorage'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { ErrorBoundary } from './components/common/ErrorBoundary'
import App from './App'
import { installDebugForwarding } from './lib/debugForward'
import { installActionTrace } from './lib/actionTrace'
import { installNavHistory } from './lib/navHistory'
import { setDefaultFormatLocale } from './lib/regionalFormat'
import './styles/global.css'
// After global.css on purpose: the dialog footer alignment and the compact
// empty state override rules there and have to win on source order.
import './styles/dialogs.css'
import './styles/monitorNav.css'
import '@xterm/xterm/css/xterm.css'

// Before the tree mounts, so an error thrown during the first render is
// already being forwarded when it happens. Main drops these unless debug mode
// is on.
installDebugForwarding()
// What the person clicks and types while a bug recording runs; idle otherwise.
installActionTrace()
// The mouse's back and forward buttons, and Alt+Left / Alt+Right.
installNavHistory()

// Before anything formats a date: English, in this computer's layout.
setDefaultFormatLocale(window.pmfOps.formatLocale)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>
)
