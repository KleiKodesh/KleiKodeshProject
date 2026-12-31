import { defineStore } from 'pinia'
import { ref, watch } from 'vue'
import { lsGet, lsSet } from '@/utils/persistence'
import { announceSharedChange, onSharedChange } from '@/webview-host/sharedData'

/** Disk name for the theme preference. Nothing else reads it. */
const KEYS = { SETTINGS_THEME: 'app.theme' } as const
import { applyTheme, dimThemeText, getTheme, tintTheme, BACKGROUND_TINT_DEFAULT, TEXT_BRIGHTNESS_DEFAULT, toggleThemeMode, type ThemePreset } from './themes'
import { darken, lighten } from './themeColorUtils'
import { setTheme } from '@/webview-host/bridge'
import { uiLanguage } from '@/i18n'
export type { ThemePreset } from './themes'

interface ThemeState {
  themePreset: ThemePreset
  readingBackground: string
  backgroundTint?: number
  textBrightness?: number
}

export const useThemeStore = defineStore('theme', () => {
  const themePreset = ref<ThemePreset>('default-light')
  const readingBackground = ref('default')
  /** How strongly the theme's background color shows, % of the designed tint; see tintTheme. */
  const backgroundTint = ref(BACKGROUND_TINT_DEFAULT)
  /** How bright the text of dark themes is, %; kept when the theme changes; see dimThemeText. */
  const textBrightness = ref(TEXT_BRIGHTNESS_DEFAULT)

  const current = (): Required<ThemeState> => ({
    themePreset: themePreset.value, readingBackground: readingBackground.value, backgroundTint: backgroundTint.value,
    textBrightness: textBrightness.value,
  })
  /** The choices as this page last read or saved them: what differs from them is this page's own change. */
  let synced = current()

  // Synchronous — theme is in localStorage
  function readStored() {
    const saved = lsGet<ThemeState>(KEYS.SETTINGS_THEME)
    // Nothing stored = the defaults (first start, or another page reset the settings).
    themePreset.value = saved?.themePreset && getTheme(saved.themePreset) ? saved.themePreset : 'default-light'
    readingBackground.value = saved?.readingBackground || 'default'
    backgroundTint.value = typeof saved?.backgroundTint === 'number' ? saved.backgroundTint : BACKGROUND_TINT_DEFAULT
    textBrightness.value = typeof saved?.textBrightness === 'number' ? saved.textBrightness : TEXT_BRIGHTNESS_DEFAULT
    synced = current()
  }

  function init() {
    readStored()
    // The Word pane and the desktop app share the theme: a change in one shows in the other.
    // Not over a change of this page that is not stored (yet, or because localStorage is full).
    onSharedChange(KEYS.SETTINGS_THEME, () => { if (JSON.stringify(current()) === JSON.stringify(synced)) readStored() }, (key) => key === KEYS.SETTINGS_THEME)

    // If the C# host injected a persisted dark mode value, use it to override
    // the localStorage theme on startup. This ensures the Vue theme always
    // matches the title bar when multiple hosts share the same registry setting
    // (e.g. user set dark mode in VSTO, then opens the standalone desktop app).
    const hostIsDark = window.__webviewIsDark
    if (typeof hostIsDark === 'boolean') {
      const currentIsDark = themePreset.value.includes('-dark')
      if (hostIsDark !== currentIsDark) {
        themePreset.value = toggleThemeMode(themePreset.value)
      }
    }

    apply()
    // Always send the theme (with the chrome-strip color) once on startup — the
    // watch below only fires on changes, and the native tab strip needs the color
    // even when the persisted preset already matches the host's dark flag.
    syncHostTheme()
  }

  function apply() {
    applyTheme(themePreset.value, backgroundTint.value, textBrightness.value)
    if (readingBackground.value !== 'default') {
      const bgTheme = getTheme(readingBackground.value as ThemePreset)
      const bg = bgTheme && dimThemeText(tintTheme(bgTheme, backgroundTint.value), textBrightness.value)
      if (bg) {
        const s = document.documentElement.style
        s.setProperty('--reading-bg-primary', bg.reading.bgPrimary)
        s.setProperty('--reading-bg-secondary', bg.reading.bgSecondary)
        s.setProperty('--reading-text-primary', bg.reading.textPrimary)
        s.setProperty('--reading-text-secondary', bg.reading.textSecondary)
        s.setProperty('--reading-border-color', bg.reading.borderColor)
      }
    }
  }

  function toggleDarkMode() {
    themePreset.value = toggleThemeMode(themePreset.value)
  }

  // Notify the C# host so it can update the WinForms title bar (DarkNet) and the
  // native chrome tab strip. The accent drives the active-tab indicator in the
  // native tab-list dropdown.
  //
  // The strip does NOT use ui.bgSecondary directly (the app's own title-bar
  // surface). Browser convention makes the tab strip a slightly MORE toned
  // surface, so the OS chrome reads as a recessed frame rather than blending
  // flat into the app. We push one step further from the content in the theme's
  // own direction — darker on light themes, lighter on dark. FluentChromeTabs
  // then derives the active tab as ~halfway back toward the content, which lands
  // near bgSecondary again: the active tab connects to the Vue title-bar row just
  // below the strip while the inactive strip sits behind it.
  /** The tab strip's colour (the page draws the strip; the window paints its caption buttons in it too). */
  const chromeStrip = ref<string | undefined>(undefined)

  function syncHostTheme() {
    const baseTheme = getTheme(themePreset.value)
    const theme = baseTheme && tintTheme(baseTheme, backgroundTint.value)
    const ui = theme?.ui
    const chromeStrip_ = ui
      ? theme!.isDark
        ? lighten(ui.bgSecondary, 6)
        : darken(ui.bgSecondary, 8)
      : undefined
    chromeStrip.value = chromeStrip_
    // uiLanguage rides along: a language switch reloads the page, so this startup send
    // carries it to the native chrome (direction + texts).
    setTheme(themePreset.value.includes('-dark'), chromeStrip_, ui?.accentColor, ui?.borderColor, uiLanguage, ui?.bgPrimary)
  }

  /** Momentary hover preview — paints `key` without saving; null restores the chosen theme. */
  function previewTheme(key: ThemePreset | null) {
    // A hovered theme previews at its designed tint and the chosen text brightness — what picking it gives (ThemePicker.select).
    if (key) applyTheme(key, BACKGROUND_TINT_DEFAULT, textBrightness.value)
    else apply()
  }

  // Apply defaults immediately (before async init) so the UI doesn't flash
  apply()

  watch([themePreset, readingBackground, backgroundTint, textBrightness], () => {
    // Only what changed here is saved, over what is stored; nothing when the change came from there (readStored).
    const now = current()
    const mine = (Object.keys(now) as (keyof ThemeState)[]).filter((k) => now[k] !== synced[k])
    if (mine.length) {
      const saved = lsSet<ThemeState>(KEYS.SETTINGS_THEME, { ...now, ...lsGet<ThemeState>(KEYS.SETTINGS_THEME), ...Object.fromEntries(mine.map((k) => [k, now[k]])) })
      if (saved !== false) synced = now
      announceSharedChange(KEYS.SETTINGS_THEME)
    }
    apply()
    syncHostTheme()
  })

  return { themePreset, readingBackground, backgroundTint, textBrightness, chromeStrip, toggleDarkMode, previewTheme, init }
})
