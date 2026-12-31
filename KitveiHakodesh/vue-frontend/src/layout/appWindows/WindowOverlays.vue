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
import { useI18n } from 'vue-i18n'
import ClockWidget from '@/components/ClockWidget.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ServiceUnavailableBanner from '@/components/ServiceUnavailableBanner.vue'
import HomePageDateBar from '@/features/home/HomePageDateBar.vue'
import { useAppWindowKey } from '@/composables/appWindow'
import { useSettingsStore } from '@/stores/settingsStore'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useTabStore } from '@/stores/tabStore'
import { ownLibraryOffer } from '@/webview-host/ownLibraryOffer'
import { pdfCompressRun } from '@/features/pdf-reader/compress/pdfCompressRun'
import { overlayWindowKey } from './overlayWindow'

// First run only: its code loads when it shows, not with every start.
const PdfCompressStatus = defineAsyncComponent(() => import('@/features/pdf-reader/compress/PdfCompressStatus.vue'))
const SetupWizard = defineAsyncComponent(() => import('@/features/settings/SetupWizard.vue'))

const { t } = useI18n()
const windowKey = useAppWindowKey()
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
const showClosePrompt = computed(() => !!pdfClosePending.value && closePromptKey.value === windowKey)

// A compression run is shown in the window it was started in; that one closed: in the focused one.
const compressKey = computed(() => visibleKeys.value.includes(pdfCompressRun.windowKey.value) ? pdfCompressRun.windowKey.value : focusKey.value)
const showCompress = computed(() => pdfCompressRun.isShown.value && compressKey.value === windowKey)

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
  <PdfCompressStatus v-if="showCompress" />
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
    <button class="dlg-btn" @click="longWait.stop()">{{ t('components.cancel') }}</button>
  </div>
</template>

<style scoped>
/* Over a dialog's backdrop too (DialogShell.vue: 9999), at the window's foot, where it covers no question. */
.long-wait-strip {
  position: fixed;
  inset-inline: 0;
  bottom: 12px;
  z-index: 10001;
  width: fit-content;
  max-width: calc(100vw - 24px);
  margin-inline: auto;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 12px;
}
.window-status-bar {
  flex-shrink: 0;
}
</style>
