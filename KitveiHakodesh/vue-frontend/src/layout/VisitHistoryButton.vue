<script setup lang="ts">
/**
 * The history button beside the address bar, and the history hanging from it (VisitHistoryList). The dropdown sits inside the
 * button's own box, so it stays on the button when the bar moves or the window resizes.
 */
import { nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { IconHistory20Regular } from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { anyContextMenuOpen } from '@/composables/openContextMenus'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useAppWindowKey } from '@/composables/appWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import type { Visit } from '@/stores/visitHistory'
import VisitHistoryList from './VisitHistoryList.vue'
import { openVisit } from './openVisit'

const { t } = useI18n()
const hostWindow = useHostWindow()
const windowKey = useAppWindowKey()
const shortcuts = useShortcutsStore()
const buttonEl = ref<HTMLElement | null>(null)
const panelEl = ref<HTMLElement | null>(null)
const list = ref<InstanceType<typeof VisitHistoryList> | null>(null)
const isOpen = ref(false)

function close() {
  isOpen.value = false
}
defineExpose({ toggle: () => { isOpen.value = !isOpen.value }, close })

// The list's row menu and dialogs are drawn outside it.
useDropdownClose(panelEl, close, { toggleButton: buttonEl, ignore: ['.context-menu', '.dlg-backdrop', '.app-select-list'] })

function onOpen(visits: Visit[], openInNewTab: boolean) {
  close()
  void nextTick(() => { for (const visit of visits) openVisit(visit, windowKey, openInNewTab) })
}

// On the window, as Chrome's on its document (app.ts): the button that had the focus may be gone (the selection bar's X).
useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
  if (!isOpen.value || e.defaultPrevented) return
  const focused = hostWindow.document.activeElement
  if (!focused || focused === hostWindow.document.body || panelEl.value?.contains(focused)) onKeydown(e)
})

function onKeydown(e: KeyboardEvent) {
  // An open row menu takes its own keys.
  if (anyContextMenuOpen.value) return
  if (!list.value?.onKey(e)) {
    if (e.code !== 'Escape') return
    close()
  }
  e.preventDefault()
  e.stopPropagation()
}
</script>

<template>
  <div class="visit-history-button" @click.stop>
    <button
      ref="buttonEl"
      class="bar-btn"
      tabindex="-1"
      :title="t('layout.history.title') + (shortcuts.textFor('nav.history') ? ` (${shortcuts.textFor('nav.history')})` : '')"
      :aria-expanded="isOpen"
      data-history-button
      @click="isOpen = !isOpen"
    >
      <IconHistory20Regular />
    </button>
    <div v-if="isOpen" ref="panelEl" class="visit-history-panel" tabindex="-1">
      <VisitHistoryList ref="list" @open="onOpen" />
    </div>
  </div>
</template>

<style scoped>
.visit-history-button {
  position: relative;
}
.visit-history-panel {
  position: absolute;
  top: calc(100% + 3px);
  inset-inline-end: 0;
  z-index: 3000;
  display: flex;
  flex-direction: column;
  width: 300px;
  height: min(70vh, 520px);
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-primary);
  color: var(--text-primary);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  outline: none;
}
</style>
