import { readonly, ref } from 'vue'
import { hasHostBridge, onWebviewEvent } from './seforimDb'

/**
 * Whether the host is dark now: Windows for the desktop app, Word for its side pane (AppViewerTheme.cs
 * NotifyHostThemeChanged), the browser's own setting in dev. Used while the user chose to match it (themeStore).
 */
const isDark = ref(false)
export const hostIsDark = readonly(isDark)

if (typeof window !== 'undefined') {
  if (hasHostBridge) {
    isDark.value = window.__webviewHostIsDark === true
    onWebviewEvent((msg) => { if (msg.event === 'hostTheme') isDark.value = msg.isDark === true })
  } else if (window.matchMedia) {
    const query = window.matchMedia('(prefers-color-scheme: dark)')
    isDark.value = query.matches
    query.addEventListener('change', () => { isDark.value = query.matches })
  }
}
