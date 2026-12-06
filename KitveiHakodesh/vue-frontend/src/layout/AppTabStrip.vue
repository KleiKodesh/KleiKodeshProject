<script setup lang="ts">
/**
 * The window's tab strip, drawn by the page (the VS Code model). The window itself keeps only
 * its caption buttons (min / max / close) in the corner and tells us how wide that corner is
 * (useCaptionArea); everything else in this row is ours. Empty strip space moves the window
 * (CSS app-region: drag - WebView2 turns it into the window's caption, double-click maximizes),
 * tabs and buttons opt out (no-drag).
 *
 * Desktop app only (hasNativeChromeTabs); one per app window, showing that window's tabs.
 */
import { computed, onScopeDispose, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import {
  IconAdd16Regular, IconChevronDown16Regular, IconDismiss12Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useAppWindowKey } from '@/composables/appWindow'
import { activateStripTab, closeStripTab, openNewStripTab } from '@/composables/stripTabActions'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { useThemeStore } from '@/theme/themeStore'
import { useCaptionArea } from '@/webview-host/captionArea'
import AppTabIcon from './AppTabIcon.vue'
import AppTabList from './AppTabList.vue'
import { toggleTabList } from './tabListSwitcher'
import { useStripTabDrag } from './useStripTabDrag'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

const { t } = useI18n()
const tabStore = useTabStore()
const themeStore = useThemeStore()
const windowKey = useAppWindowKey()
const hostWindow = useHostWindow()
const captionArea = useCaptionArea(windowKey)

/** This window's tabs in the store's own order: stable on switching, changed only by a drag. */
const tabs = computed(() => tabStore.tabsIn(windowKey))
const activeId = computed(() => tabStore.activeIdIn(windowKey))

/** "title · toc path": the tab's tooltip (the strip itself shows the plain title). */
function tooltipFor(tab: Tab): string {
  const title = catalogBookTitle(tab)
  return tab.tocPath ? `${title} · ${tab.tocPath}` : title
}

// ── Dragging: along the strip reorders, off it the host places the tab ───────

const stripEl = ref<HTMLElement | null>(null)
const tabsEl = ref<HTMLElement | null>(null)
const drag = useStripTabDrag({ windowKey, hostWindow, stripEl, tabsEl, tabs })

function onTabPointerDown(event: PointerEvent, tab: Tab) {
  // Activate on press, like a browser strip; the middle button closes on release (auxclick).
  if (event.button !== 0) return
  activateStripTab(tab.id)
  drag.begin(event, tab)
}

function onTabAuxClick(event: MouseEvent, tab: Tab) {
  if (event.button === 1) {
    event.preventDefault()
    closeStripTab(tab.id)
  }
}

function onCloseClick(tab: Tab) {
  closeStripTab(tab.id)
}

function onNewTab() {
  openNewStripTab(windowKey)
}

function onTabList() {
  toggleTabList(windowKey)
}

// ── Right-click menu: close, close others, close to the left / right ──────────

const menuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
const menuTabId = ref<string | null>(null)

/** Closes every tab of this window matching `pick`, the ones furthest from the clicked tab first. */
function closeWhere(pick: (index: number, clicked: number) => boolean) {
  const list = tabs.value
  const clicked = list.findIndex((tab) => tab.id === menuTabId.value)
  if (clicked < 0) return
  for (const [index, tab] of [...list.entries()].reverse()) if (pick(index, clicked)) closeStripTab(tab.id)
}

const menuItems = computed<ContextMenuItem[]>(() => {
  const list = tabs.value
  const clicked = list.findIndex((tab) => tab.id === menuTabId.value)
  return [
    { label: t('layout.tabStrip.closeTab'), action: () => menuTabId.value && closeStripTab(menuTabId.value) },
    { label: t('layout.tabStrip.closeOthers'), disabled: list.length < 2, action: () => closeWhere((i, c) => i !== c) },
    { label: t('layout.tabStrip.closeToStart'), disabled: clicked <= 0, action: () => closeWhere((i, c) => i < c) },
    { label: t('layout.tabStrip.closeToEnd'), disabled: clicked < 0 || clicked >= list.length - 1, action: () => closeWhere((i, c) => i > c) },
  ]
})

function onTabContextMenu(event: MouseEvent, tab: Tab) {
  menuTabId.value = tab.id
  void menuRef.value?.show(event)
}

// ── Overflow: the wheel scrolls the tabs sideways ────────────────────────────

function onWheel(event: WheelEvent) {
  const el = tabsEl.value
  if (!el || el.scrollWidth <= el.clientWidth) return
  event.preventDefault()
  // RTL scrolls with negative scrollLeft; scrollBy follows the inline direction either way.
  const rtl = getComputedStyle(el).direction === 'rtl'
  el.scrollBy({ left: (rtl ? -1 : 1) * (event.deltaY || event.deltaX) })
}

// Window-wide overlays (the setup wizard) start below the strip: its height as a CSS variable
// on this window's root, 0 while the strip is hidden (fullscreen).
watchEffect(() => {
  hostWindow.document.documentElement.style.setProperty('--app-tab-strip-h', captionArea.value.height > 0 ? '36px' : '0px')
})
onScopeDispose(() => hostWindow.document.documentElement.style.removeProperty('--app-tab-strip-h'))

// Full strip height; glyphs pure black / white like Windows 11's own caption buttons.
const stripStyle = computed(() => ({
  background: themeStore.chromeStrip,
  // Physical side, never inline-end: the window puts its buttons left or right by its own
  // mirroring, which need not follow the page's text direction.
  [captionArea.value.onLeft ? 'paddingLeft' : 'paddingRight']: `${captionArea.value.width}px`,
}))
</script>

<template>
  <!-- Fullscreen: the window shows no caption buttons (height 0) and no strip either. -->
  <div v-if="captionArea.height > 0" ref="stripEl" class="app-tab-strip" :style="stripStyle" @dblclick.self.prevent>
    <!-- The open-tabs list sits at the strip's start, as in the old native strip. -->
    <div class="app-tab-strip-list-anchor">
      <button
        type="button"
        class="app-tab-strip-btn"
        data-tab-list-toggle
        :title="t('layout.tabStrip.openTabs') + ' (Ctrl+Shift+T)'"
        @click="onTabList"
      >
        <IconChevronDown16Regular />
      </button>
      <AppTabList :window-key="windowKey" :tabs="tabs" :active-id="activeId" />
    </div>
    <div ref="tabsEl" class="app-tab-strip-tabs" role="tablist" @wheel="onWheel">
      <!-- Tabs slide aside on reorder, grow in when opened and shrink away when closed. -->
      <TransitionGroup name="app-tab" @after-enter="drag.sendLayout" @after-leave="drag.sendLayout">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        :data-tab-id="tab.id"
        class="app-tab-strip-tab"
        :class="{ active: tab.id === activeId, dragging: tab.id === drag.draggingId.value }"
        :style="tab.id === drag.draggingId.value ? { '--drag-x': `${drag.dragX.value}px` } : undefined"
        role="tab"
        :aria-selected="tab.id === activeId"
        :title="tooltipFor(tab)"
        @pointerdown="onTabPointerDown($event, tab)"
        @auxclick="onTabAuxClick($event, tab)"
        @mousedown.middle.prevent
        @contextmenu.prevent="onTabContextMenu($event, tab)"
      >
        <AppTabIcon :tab="tab" />
        <span class="app-tab-strip-title">{{ catalogBookTitle(tab) }}</span>
        <button
          type="button"
          class="app-tab-strip-close"
          :title="t('layout.tabStrip.closeTab')"
          @pointerdown.stop
          @click.stop="onCloseClick(tab)"
        >
          <IconDismiss12Regular />
        </button>
      </div>
      </TransitionGroup>
      <button type="button" class="app-tab-strip-btn" :title="t('layout.tabStrip.newTab') + ' (Ctrl+T)'" @click="onNewTab">
        <IconAdd16Regular />
      </button>
    </div>
    <!-- The rest of the row is caption: it moves the window. -->
    <div class="app-tab-strip-fill" />
    <ContextMenu ref="menuRef" :items="menuItems" />
  </div>
</template>

<style scoped>
.app-tab-strip {
  display: flex;
  align-items: center;
  height: 36px;
  flex: 0 0 auto;
  padding-inline-start: 4px;
  gap: 2px;
  /* The empty strip is the window's caption: drag moves the window, double-click maximizes. */
  app-region: drag;
  user-select: none;
  cursor: default;
  position: relative;
  color: var(--text-primary);
}
.app-tab-strip-tabs {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  /* Takes the whole row up to the caption buttons: tabs shrink only when it is really full. */
  flex: 1 1 auto;
  height: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  scrollbar-width: none;
  /* offsetLeft of the tabs is measured from here (the drag follows the pointer by it). */
  position: relative;
}
.app-tab-strip-tab {
  app-region: no-drag;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 28px;
  /* The old native strip's size: 225px each, shrinking evenly when crowded. An explicit width,
     not just a flex basis: the scrolling row sizes itself by its tabs' content, so a basis
     alone gave short titles short tabs. */
  width: 240px;
  /* Firefox / Windows 11 Notepad: tabs up to 240px each, shrinking evenly when the row is full.
     The tab row itself takes the whole title bar; space after the last tab still drags the window. */
  flex: 0 1 240px;
  min-width: 56px;
  max-width: 240px;
  padding-inline: 8px 4px;
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--text-secondary);
  /* transform: a dropped tab glides into its slot. */
  transition: background-color 0.18s, color 0.18s, box-shadow 0.18s, transform 0.2s ease;
}
/* The dragged tab follows the pointer, above the tabs it passes. */
.app-tab-strip-tab.dragging {
  position: relative;
  z-index: 1;
  transform: translateX(var(--drag-x, 0px));
  /* 0s, not none: the reorder's slide still sees a transition and leaves the others moving. */
  transition: transform 0s;
}
/* Tabs moved by a reorder or by a tab opening / closing beside them slide to their new place. */
.app-tab-move {
  transition: transform 0.2s ease;
}
.app-tab-enter-active,
.app-tab-leave-active {
  overflow: hidden;
  transition: max-width 0.18s ease, min-width 0.18s ease, padding 0.18s ease, opacity 0.18s ease;
}
/* A real width to grow from / shrink to: max-width cannot animate to or from none. */
.app-tab-enter-to,
.app-tab-leave-from {
  max-width: 240px;
}
.app-tab-enter-from,
.app-tab-leave-to {
  max-width: 0;
  min-width: 0;
  padding-inline: 0;
  opacity: 0;
}
.app-tab-strip-tab:hover {
  background: color-mix(in srgb, var(--bg-secondary) 55%, transparent);
}
/* The active tab takes the title-bar row's colour: it joins the row below it. */
.app-tab-strip-tab.active {
  background: var(--bg-secondary);
  color: var(--text-primary);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12);
}
.app-tab-strip-title {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  white-space: nowrap;
  /* No "...": a long title is simply cut at the tab's edge, every letter of room used. */
  text-overflow: clip;
}
.app-tab-strip-close {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  flex-shrink: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: inherit;
  opacity: 0;
  cursor: pointer;
}
.app-tab-strip-tab:hover .app-tab-strip-close,
.app-tab-strip-tab.active .app-tab-strip-close {
  opacity: 1;
}
.app-tab-strip-close:hover {
  background: var(--hover-bg);
}
.app-tab-strip-btn {
  app-region: no-drag;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  flex-shrink: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.app-tab-strip-btn:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
}
.app-tab-strip-list-anchor {
  position: relative;
  flex-shrink: 0;
}
.app-tab-strip-fill {
  flex: 0 0 46px;
  align-self: stretch;
  /* Grab strip: one caption button wide, beside fullscreen. */
  min-width: 46px;
  cursor: move;
}
</style>
