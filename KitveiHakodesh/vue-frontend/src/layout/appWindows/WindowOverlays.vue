<script setup lang="ts">
/**
 * What every VISIBLE window draws besides its tabs: the pinned date bar and the clock (per window),
 * and the app-wide overlays that exist once - the unsaved-PDF close prompt, the setup wizard, the
 * service banner, the own-library offer. In the desktop app the page's own window is a hidden host,
 * so none of this may live in App.vue only (nobody would see it): App.vue draws it for a normal
 * window, AppWindowShell for each window the page opened.
 */
import { computed, defineAsyncComponent, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useEventListener } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import ClockWidget from '@/components/ClockWidget.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ServiceUnavailableBanner from '@/components/ServiceUnavailableBanner.vue'
import HomePageDateBar from '@/features/home/HomePageDateBar.vue'
import { useAppWindowKey } from '@/composables/appWindow'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useTabStore } from '@/stores/tabStore'
import { ownLibraryOffer } from '@/webview-host/ownLibraryOffer'
import { overlayWindowKey } from './overlayWindow'

// First run only: its code loads when it shows, not with every start.
const SetupWizard = defineAsyncComponent(() => import('@/features/settings/SetupWizard.vue'))

const { t } = useI18n()
const windowKey = useAppWindowKey()
const hostWindow = useHostWindow()
const shortcuts = useShortcutsStore()
const settingsStore = useSettingsStore()
const bookViewStore = useBookViewStore()
const tabStore = useTabStore()
const { setupDone, termsAccepted, showClock } = storeToRefs(settingsStore)

// The windows the reader can see: the page host's own window ('') never counts.
const visibleKeys = computed(() => {
  const own = window.__khsPageHost && !tabStore.tabs.some((tab) => (tab.windowKey ?? '') === '') ? [] : ['']
  return [...own, ...tabStore.extraWindowKeys]
})
// One-at-a-time overlays: the focused window, else the first visible one. While the wizard or the library offer is
// up they stay in the window they appeared in (a half-done wizard must not start again when the focus moves);
// they move only when that window closes.
const focusKey = computed(() =>
  visibleKeys.value.includes(tabStore.focusedWindow) ? tabStore.focusedWindow : (visibleKeys.value[0] ?? ''))
const overlayUp = computed(() => !setupDone.value || !termsAccepted.value || !!ownLibraryOffer.value)
watch(overlayUp, (up) => {
  if (!up) overlayWindowKey.value = null
  else if (overlayWindowKey.value === null) overlayWindowKey.value = focusKey.value
}, { immediate: true })
const overlayKey = computed(() => {
  const kept = overlayWindowKey.value
  return kept !== null && visibleKeys.value.includes(kept) ? kept : focusKey.value
})
const isFocusWindow = computed(() => overlayKey.value === windowKey)

// The close prompt belongs to the window of the tab it is about; a request about several tabs
// (quit) or a tab with no window shows in the focused one. Exactly one window shows it.
const pdfClosePending = computed(() => bookViewStore.pdfClosePending)
const closePromptKey = computed(() => {
  const { tabIds = [] } = pdfClosePending.value ?? {}, tabId = tabIds.length === 1 ? tabIds[0] : null
  const key = tabId ? (tabStore.tabs.find((tab) => tab.id === tabId)?.windowKey ?? '') : ''
  return tabId && visibleKeys.value.includes(key) ? key : focusKey.value
})
const longWait = computed(() => bookViewStore.longWaitShown)
// F6 goes to the strip's button and back (VS Code: navigationActions.ts, Focus Next Part, to the status bar among them); with no strip the key is nobody's.
const stripButton = ref<HTMLButtonElement | null>(null)
let focusedBefore: HTMLElement | null = null
useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
  const button = stripButton.value
  if (!button || !shortcuts.is('nav.nextPart', event)) return
  event.preventDefault()
  event.stopPropagation()
  const active = hostWindow.document.activeElement as HTMLElement | null
  if (active === button) focusedBefore?.focus({ preventScroll: true })
  else {
    focusedBefore = active
    button.focus()
  }
}, { capture: true })
function stopWait() {
  if (hostWindow.document.activeElement === stripButton.value) focusedBefore?.focus({ preventScroll: true })
  longWait.value?.stop()
}
const showClosePrompt = computed(() => !!pdfClosePending.value && closePromptKey.value === windowKey)

const pdfCloseDesc = computed(() => {
  // Each document on a line of its own, then the one-sentence warning.
  const titles = (pdfClosePending.value?.tabTitles ?? []).filter(Boolean)
  return [...titles.map((title) => `• ${title}`), t('app.unsavedDesc')].join('\n')
})
</script>

<template>
  <!-- The pinned date bar is the WINDOW's status bar: in the flow, after the shell. -->
  <HomePageDateBar v-if="settingsStore.dateBarPinned" status-bar class="window-status-bar" />
  <ClockWidget v-if="showClock" />
  <template v-if="isFocusWindow">
    <SetupWizard v-if="!setupDone || !termsAccepted" />
    <ServiceUnavailableBanner />
    <!-- Switched away from the library this app downloaded: offer to free its disk space. -->
    <ConfirmDialog
      v-if="ownLibraryOffer"
      :title="t('settings.advanced.freeOwnLibraryTitle')"
      :desc="t('settings.advanced.freeOwnLibraryDesc', { size: (ownLibraryOffer.sizeBytes / 1024 ** 3).toFixed(1) })"
      :confirm-label="t('settings.advanced.freeOwnLibraryConfirm')"
      @confirm="ownLibraryOffer.answer(true)"
      @cancel="ownLibraryOffer.answer(false)"
    />
  </template>
  <!-- Enter keeps the work, as in the question below (VS Code's own answers Terminate) -->
  <ConfirmDialog
    v-if="showClosePrompt && pdfClosePending?.isReplaceRunning"
    :title="t('app.replaceRunningTitle')"
    :desc="t('app.replaceRunningDesc')"
    :confirm-label="t('app.replaceRunningStop')"
    enter-action="cancel"
    take-focus
    @confirm="bookViewStore.resolvePdfCloseConfirm(true)"
    @cancel="bookViewStore.resolvePdfCloseConfirm(false)"
  />
  <ConfirmDialog
    v-else-if="showClosePrompt && pdfClosePending"
    :title="t('app.unsavedTitle')"
    :desc="pdfCloseDesc"
    :confirm-label="t('app.closeWithoutSaving')"
    :extra-label="t(pdfClosePending.tabTitles.length > 1 ? 'app.saveAll' : 'app.save')"
    enter-action="extra"
    extra-first
    take-focus
    @confirm="bookViewStore.resolvePdfCloseConfirm(true)"
    @cancel="bookViewStore.resolvePdfCloseConfirm(false)"
    @extra="bookViewStore.savePdfClosePending()"
  />
  <!-- The app quits, and what it waits for takes long (unsavedQuitGuard.ts). -->
  <ConfirmDialog
    v-if="longWait && !longWait.isBeside && focusKey === windowKey"
    :title="t(longWait.title === 'saving' ? 'app.savingLong' : 'app.revertingLong')"
    no-confirm
    enter-action="cancel"
    take-focus
    @cancel="longWait.stop()"
  />
  <div v-if="longWait?.isBeside && focusKey === windowKey" class="long-wait-strip" role="status">
    <span>{{ t(longWait.title === 'saving' ? 'app.savingLong' : 'app.revertingLong') }}</span>
    <!-- Enter here presses this button: not the answer of a question that is up (ConfirmDialog.vue listens on the window). -->
    <button ref="stripButton" class="dlg-btn" @keydown.enter.stop @click="stopWait">{{ t('components.cancel') }}</button>
  </div>
</template>

<style scoped>
/* A row of its own at the window's foot, as the status bar's: the page and a question over it end above it (useAppOverlayArea.ts), however short the window. */
.long-wait-strip {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 6px 12px;
  border-top: 1px solid var(--border-color);
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 12px;
}
.window-status-bar {
  flex-shrink: 0;
}
</style>
