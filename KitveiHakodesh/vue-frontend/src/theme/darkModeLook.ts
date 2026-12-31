import { computed } from 'vue'
import {
  IconBrightnessHigh20Regular,
  IconDarkTheme20Regular,
  IconWeatherMoon20Regular,
} from '@iconify-prerendered/vue-fluent'
import { t } from '@/i18n'
import { isVstoEnvironment } from '@/webview-host/bridge'
import { useThemeStore } from './themeStore'

/** The name of "as the host is": Word in its side pane, else Windows. */
export const matchHostLabel = () => t(isVstoEnvironment ? 'theme.matchWord' : 'theme.matchWindows')

/** The three-state button's icon and words, for the state it is in now (the title bar, its "more" menu, the calendar). */
export function useDarkModeLook() {
  const store = useThemeStore()
  const icon = computed(() => ({ light: IconBrightnessHigh20Regular, dark: IconWeatherMoon20Regular, host: IconDarkTheme20Regular })[store.darkMode])
  const label = computed(() => store.darkMode === 'host' ? matchHostLabel() : t(store.darkMode === 'dark' ? 'theme.dark' : 'theme.light'))
  return { icon, label }
}
