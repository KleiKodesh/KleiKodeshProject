import { ref } from 'vue'
import { hasNativeChromeTabs, navigatesDestinationsInPlace } from './bridge'
import { isCaptionHidden } from './captionArea'

/**
 * Tabs or a single tab. The desktop app always has tabs. Word's pane and the dev browser have them too, until
 * the reader chooses a single tab (the open-tabs list, Settings, or the tabs.mode key): then nothing of tabs is on screen.
 *
 * The switch is live, so everything here is read when it is needed (inside a function, a computed or a template),
 * never kept in a constant.
 */

/** The reader's choice (settingsStore.tabsEnabled is this ref). Means nothing in the desktop app. */
export const tabsEnabled = ref(true)

/** Word's pane and the dev browser: the reader may switch. */
export const canSwitchTabMode = !hasNativeChromeTabs

/** This host has a tab strip now: tabs can be opened, listed and closed. */
export function hasTabStrip(): boolean {
  return hasNativeChromeTabs || tabsEnabled.value
}

/** The strip is on screen in window `windowKey`: the desktop app hides it in full screen, and pages then open in place. */
export function showsTabStrip(windowKey: string): boolean {
  return hasNativeChromeTabs ? !isCaptionHidden(windowKey) : tabsEnabled.value
}

/** Every page opens in the one tab, and a nav button returns to it as it was left. */
export function opensPagesInPlace(): boolean {
  return navigatesDestinationsInPlace && !tabsEnabled.value
}
