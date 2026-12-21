import { createRoot } from 'react-dom/client'
import { App } from './App'
import { loadPreference } from './preferences'
import './style.css'

const root = document.getElementById('root')
if (!root) throw new Error('Missing application root')
createRoot(root).render(<App />)
void loadPreference()
