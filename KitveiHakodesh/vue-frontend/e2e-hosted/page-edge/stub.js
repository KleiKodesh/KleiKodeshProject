export const t = (key) => key
export const showToast = (...a) => console.error('TOAST', ...a), dismissToast = () => {}, updateToast = () => {}
export const useHostWindow = () => window, activeHostWindow = () => window, allHostWindows = () => [window], onDetachedWindowOpened = () => () => {}
export const logged = (name) => (error) => console.error(name, String(error)), logError = (...a) => console.error(...a)
export const useSettingsStore = () => ({ pagesNumberPlace: 'none' })
export const currentLocale = () => 'en', uiLanguage = 'en', i18n = { global: { t } }
export default i18n
// (no app shell with its tabs around the pages: the one pane there is has the keys, as a pane alone in its window)
export const usePaneNavigation = () => ({ takesKeys: true })
