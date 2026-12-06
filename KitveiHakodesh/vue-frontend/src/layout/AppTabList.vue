<script setup lang="ts">
/**
 * The window's open-tabs dropdown under the strip's chevron (tabListSwitcher.ts holds whether it
 * is open). Plain mode: click a row, or arrows + Enter. Quick mode (Ctrl+Tab): the highlight
 * starts one tab away from the active one, each further Tab steps it, releasing Ctrl activates it.
 * Nothing loads until a tab is picked.
 */
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useEventListener } from '@vueuse/core'
import { IconDismiss12Regular } from '@iconify-prerendered/vue-fluent'
import AppTabIcon from './AppTabIcon.vue'
import { closeTabList, tabListState } from './tabListSwitcher'
import { activateStripTab, closeStripTab } from '@/composables/stripTabActions'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import type { Tab } from '@/stores/tabStore'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

const props = defineProps<{ windowKey: string; tabs: Tab[]; activeId: string | null }>()

const { t } = useI18n()
const hostWindow = useHostWindow()
const state = computed(() => tabListState(props.windowKey))
const rootEl = ref<HTMLElement | null>(null)

/** Highlighted row (index into tabs); keyboard and quick switch move it, hover follows the pointer. */
const focusIndex = ref(-1)

function step(by: number) {
  const n = props.tabs.length
  if (n === 0) return
  const from = focusIndex.value < 0 ? props.tabs.findIndex((tab) => tab.id === props.activeId) : focusIndex.value
  focusIndex.value = (((from < 0 ? 0 : from) + by) % n + n) % n
  void nextTick(() => rootEl.value?.querySelector('.focused')?.scrollIntoView({ block: 'nearest' }))
}

// Open: highlight the active tab, or one away from it for Ctrl+Tab. Further Ctrl+Tab presses step.
watch(
  () => state.value && [state.value.stepSeq] as const,
  (now, before) => {
    if (!now || !state.value) return
    if (!before) {
      focusIndex.value = -1
      step(state.value.pendingStep)
      void nextTick(() => rootEl.value?.focus())
    } else step(state.value.pendingStep)
  },
  { immediate: true },
)

function pick(tab: Tab | undefined) {
  closeTabList(props.windowKey)
  if (tab && tab.id !== props.activeId) activateStripTab(tab.id)
}

function onKeydown(e: KeyboardEvent) {
  // Ctrl+Tab is the title bar's shortcut (capture phase): it steps us through toggleTabList.
  if (e.ctrlKey && e.code === 'Tab') return
  if (e.code === 'Escape') {
    closeTabList(props.windowKey)
  } else if (e.code === 'ArrowDown' || (e.code === 'Tab' && !e.shiftKey)) {
    step(1)
  } else if (e.code === 'ArrowUp' || e.code === 'Tab') {
    step(-1)
  } else if (e.code === 'Enter') {
    pick(props.tabs[focusIndex.value])
  } else return
  e.preventDefault()
  e.stopPropagation()
}

// Quick mode: releasing Ctrl picks the highlighted tab.
useEventListener(hostWindow, 'keyup', (e: KeyboardEvent) => {
  if (state.value?.quick && (e.key === 'Control' || !e.ctrlKey)) pick(props.tabs[focusIndex.value])
})
// Leaving the window or clicking elsewhere closes it without switching.
useEventListener(hostWindow, 'blur', () => { if (state.value) closeTabList(props.windowKey) })
useEventListener(hostWindow, 'pointerdown', (e: PointerEvent) => {
  if (!state.value) return
  const target = e.target as Node | null
  // The chevron toggles the list itself.
  if (target && (rootEl.value?.contains(target) || (target as Element).closest?.('[data-tab-list-toggle]'))) return
  closeTabList(props.windowKey)
}, { capture: true })

function onClose(tab: Tab) {
  closeStripTab(tab.id)
  if (props.tabs.length <= 1) closeTabList(props.windowKey)
}
</script>

<template>
  <div
    v-if="state"
    ref="rootEl"
    class="app-tab-list"
    role="listbox"
    tabindex="-1"
    :aria-label="t('layout.tabStrip.openTabs')"
    @keydown="onKeydown"
  >
    <div class="app-tab-list-header">{{ t('layout.tabStrip.openTabs') }}</div>
    <div
      v-for="(tab, index) in tabs"
      :key="tab.id"
      class="app-tab-list-row"
      :class="{ active: tab.id === activeId, focused: index === focusIndex }"
      role="option"
      :aria-selected="tab.id === activeId"
      @pointerenter="focusIndex = index"
      @click="pick(tab)"
    >
      <span class="app-tab-list-pill" />
      <AppTabIcon :tab="tab" />
      <span class="app-tab-list-title">{{ catalogBookTitle(tab) }}</span>
      <button type="button" class="app-tab-list-close" :title="t('layout.tabStrip.closeTab')" @click.stop="onClose(tab)">
        <IconDismiss12Regular />
      </button>
    </div>
  </div>
</template>

<style scoped>
.app-tab-list {
  app-region: no-drag;
  position: absolute;
  top: calc(100% + 2px);
  inset-inline-start: 0;
  z-index: 3000;
  min-width: 260px;
  max-width: 420px;
  max-height: min(70vh, 520px);
  overflow-y: auto;
  padding: 4px;
  border: 1px solid var(--border-color, rgba(0, 0, 0, 0.12));
  border-radius: 8px;
  background: var(--bg-primary, #fff);
  color: var(--text-primary);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.18);
  outline: none;
  scrollbar-width: thin;
}
.app-tab-list-header {
  padding: 6px 10px 4px;
  font-size: 11.5px;
  font-weight: 600;
  color: var(--text-secondary);
}
.app-tab-list-row {
  position: relative;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding-inline: 10px 4px;
  border-radius: 6px;
  font-size: 13px;
  cursor: default;
}
.app-tab-list-row.focused {
  background: var(--hover-bg);
}
.app-tab-list-pill {
  position: absolute;
  inset-inline-start: 2px;
  width: 3px;
  height: 16px;
  border-radius: 2px;
}
.app-tab-list-row.active .app-tab-list-pill {
  background: var(--accent-color, #0f6cbd);
}
.app-tab-list-row.active {
  font-weight: 600;
}
.app-tab-list-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.app-tab-list-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  flex-shrink: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  opacity: 0;
  cursor: pointer;
}
.app-tab-list-row:hover .app-tab-list-close {
  opacity: 0.75;
}
.app-tab-list-close:hover {
  opacity: 1;
  background: var(--hover-bg);
}
</style>
