import { createRoot } from 'react-dom/client'
import { AppShell } from './app/AppShell'
import { registerOfflineServiceWorker } from './offline/register'
import { loadPreference } from './preferences'
import './style.css'
import './styles/arena.css'
import './styles/game.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing application root')
createRoot(root).render(<AppShell />)
void loadPreference()
if (import.meta.env.PROD && typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
  void registerOfflineServiceWorker()
}
