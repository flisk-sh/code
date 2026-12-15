// @ts-nocheck
import { createRoot } from 'react-dom/client'
import { Theme } from '@astryxdesign/core/theme'
import { neutralTheme } from '@astryxdesign/theme-neutral/built'
import { App } from './App'
import { DEMO, exchangeLaunchToken } from './agent'
import { reloadOnLaunchLink } from '../web/api.js'

await exchangeLaunchToken()
if (!DEMO) reloadOnLaunchLink(window, exchangeLaunchToken)
createRoot(document.getElementById('root')!).render(
  <Theme theme={neutralTheme} mode="dark">
    <App />
  </Theme>,
)
