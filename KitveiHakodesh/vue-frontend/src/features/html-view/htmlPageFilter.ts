import { computed } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { getTheme } from '@/theme/themes'
import type { ThemePreset } from '@/theme/themeTypes'

/** The dark-mask CSS filter of an HTML page (the "html page filters" setting), for the document it is drawn in. */
export function useHtmlPageFilter(getDocument: () => Document) {
  const settingsStore = useSettingsStore()
  return computed(() => {
    if (!settingsStore.htmlPageFilters) return 'none'
    const preset = getDocument().documentElement.getAttribute('data-theme-preset') as ThemePreset | null
    const theme = preset ? getTheme(preset) : null
    if (!theme) return 'invert(0.85) hue-rotate(180deg) sepia(0.2)'
    return 'invert(0.85) hue-rotate(180deg) sepia(0.2) brightness(0.95) contrast(0.95)'
  })
}
