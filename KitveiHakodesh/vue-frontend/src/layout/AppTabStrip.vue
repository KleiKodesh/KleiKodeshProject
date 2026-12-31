<script setup lang="ts">
/**
 * The window's tab strip, drawn by the page (the VS Code model). The window itself keeps only
 * its caption buttons (min / max / close) in the corner and tells us how wide that corner is
 * (useCaptionArea); everything else in this row is ours. Empty strip space moves the window
 * (CSS app-region: drag - WebView2 turns it into the window's caption, double-click maximizes),
 * tabs and buttons opt out (no-drag).
 *
 * One per app window, showing that window's tabs. In Word's pane and the dev browser it shows only in tabs mode
 * (tabMode.ts); there is no title bar there, so nothing in the row moves a window and no tab leaves for another one.
 */
import { computed, nextTick, onScopeDispose, ref, watch, watchEffect } from 'vue'
import { useEventListener, useResizeObserver } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import {
  IconAdd16Regular, IconArrowUndo20Regular, IconChevronDown16Regular, IconChevronLeft16Regular, IconChevronRight16Regular,
  IconDismiss12Regular, IconDismiss20Regular, IconDocumentCopy20Regular, IconPin20Regular, IconPinOff20Regular, IconSplitVertical20Regular, IconWindowNew20Regular,
} from '@iconify-prerendered/vue-fluent'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useAppWindowKey } from '@/composables/appWindow'
import { anyContextMenuOpen } from '@/composables/openContextMenus'
import { activateStripTab, closeStripTab, openNewStripTab } from '@/composables/stripTabActions'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { useThemeStore } from '@/theme/themeStore'
import { hasNativeChromeTabs } from '@/webview-host/bridge'
import { useCaptionArea } from '@/webview-host/captionArea'
import AppTabHoverCard from './AppTabHoverCard.vue'
import AppTabIcon from './AppTabIcon.vue'
import AppTabList from './AppTabList.vue'
import { closeTabList, tabListState, toggleTabList } from './tabListSwitcher'
import { useTabHoverCard } from './useTabHoverCard'
import { useTabPreviewCapture } from './tabPreviews'
import { useStripTabDrag } from './useStripTabDrag'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'

const { t } = useI18n()
const tabStore = useTabStore()
const themeStore = useThemeStore()
const windowKey = useAppWindowKey()
const hostWindow = useHostWindow()
const captionArea = useCaptionArea(windowKey)
/** The strip's height (CSS px): set on the strip and published as --app-tab-strip-h for overlays below it. */
const STRIP_HEIGHT = 36
const shortcuts = useShortcutsStore()
/** "label (key)" with the key as bound now (the reader may move it in settings). */
function withKey(label: string, id: string): string {
  const key = shortcuts.textFor(id)
  return key ? `${label} (${key})` : label
}

/** This window's tabs in the store's own order: stable on switching, changed only by a drag. */
const tabs = computed(() => tabStore.tabsIn(windowKey))
const activeId = computed(() => tabStore.activeIdIn(windowKey))

/** The title on the tab itself: a search tab shows only what was searched (its icon already says "search"). */
function stripTitle(tab: Tab): string {
  const title = catalogBookTitle(tab)
  const prefix = t('fullTextSearch.tabTitleQuery', { q: '' })
  return tab.route === '/search' && title.startsWith(prefix) ? title.slice(prefix.length) || title : title
}

/** "title · toc path": the tab's name for screen readers (on screen: the hover card). */
function accessibleName(tab: Tab): string {
  const title = catalogBookTitle(tab)
  return tab.tocPath ? `${title} · ${tab.tocPath}` : title
}

// ── Dragging: along the strip reorders, off it the host places the tab ───────

const stripEl = ref<HTMLElement | null>(null)
const tabsEl = ref<HTMLElement | null>(null)
const drag = useStripTabDrag({ windowKey, hostWindow, stripEl, tabsEl, tabs })

function onTabPointerDown(event: PointerEvent, tab: Tab) {
  // Activate on press, like a browser strip; the middle button closes on release (auxclick).
  hoverCard.update(null, 'event')
  pressedTab = event.currentTarget as HTMLElement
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

// ── Hover card: the tab's title, place and picture (Chromium's tab hover card) ──

const overlayOpen = () => anyContextMenuOpen.value || !!tabListState(windowKey)
const hoverCard = useTabHoverCard({ hostWindow, tabsEl, tabElement, blocked: () => overlayOpen() || !!drag.draggingId.value })
const previews = useTabPreviewCapture({ windowKey, hostWindow, stripEl, covered: () => hoverCard.phase.value !== 'none' || overlayOpen() })
const hoverCardTab = computed(() => tabs.value.find((tab) => tab.id === hoverCard.cardTabId.value))

// A press hides the card until the pointer really leaves the tab (tab.cc mouse_hovered_ stays true). The press also
// captures the pointer for a drag, and letting go fires a leave and an enter though the pointer never left.
let pressedTab: HTMLElement | null = null
function isStillPressedTab(event: PointerEvent): boolean {
  const box = pressedTab?.getBoundingClientRect()
  if (box && event.clientX >= box.left && event.clientX < box.right && event.clientY >= box.top && event.clientY < box.bottom) return true
  pressedTab = null
  return false
}
function onTabsPointerLeave(event: PointerEvent) {
  if (!isStillPressedTab(event)) hoverCard.update(null, 'hover')
}
function onTabPointerEnter(event: PointerEvent, tab: Tab) {
  if (event.pointerType === 'touch' || event.buttons || isStillPressedTab(event)) return
  // A tab shrinking away after its close is still under the pointer.
  if (tabs.value.some((open) => open.id === tab.id)) hoverCard.update(tab.id, 'hover')
}
function onTabFocus(event: FocusEvent, tab: Tab) {
  // Keyboard focus only: a click focuses the tab too.
  if ((event.currentTarget as HTMLElement).matches(':focus-visible')) hoverCard.update(tab.id, 'focus')
}
function onTabBlur(event: FocusEvent) {
  if (!tabsEl.value?.contains(event.relatedTarget as Node | null)) hoverCard.update(null, 'focus')
}
// tab_strip.cc: a switch, a tab opened / closed / moved and a new strip size all hide it.
watch(activeId, () => hoverCard.update(null, 'selection'))
watch(() => tabs.value.map((tab) => tab.id).join('|'), hoverCard.tabsMoved)

// ── Right-click menu: pin, duplicate, split, new window, close (pinned tabs are spared by the group closes), reopen ──

const menuRef = ref<InstanceType<typeof ContextMenu> | null>(null)
const menuTabId = ref<string | null>(null)

/** The unpinned tabs of this window matching `pick` (index in the window, clicked tab's index). */
function tabsWhere(pick: (index: number, clicked: number) => boolean): Tab[] {
  const list = tabs.value
  const clicked = list.findIndex((tab) => tab.id === menuTabId.value)
  if (clicked < 0) return []
  return list.filter((tab, index) => !tab.pinned && pick(index, clicked))
}

/** Closes them as one step (one "Reopen closed tab" brings them all back), the last ones first. */
function closeWhere(pick: (index: number, clicked: number) => boolean) {
  tabStore.closeTabs(tabsWhere(pick).reverse().map((tab) => tab.id))
}

const menuItems = computed<ContextMenuItem[]>(() => {
  const id = menuTabId.value
  const tab = tabs.value.find((x) => x.id === id)
  if (!id || !tab) return []
  return [
    tab.pinned
      ? { label: t('layout.tabStrip.unpinTab'), icon: IconPinOff20Regular, action: () => tabStore.togglePinTab(id) }
      : { label: t('layout.tabStrip.pinTab'), icon: IconPin20Regular, action: () => tabStore.togglePinTab(id) },
    { label: t('layout.tabStrip.duplicateTab'), icon: IconDocumentCopy20Regular, disabled: !tabStore.canDuplicateTab(id), action: () => tabStore.duplicateTab(id) },
    tabStore.splitPaneOf(id)
      ? { label: t('layout.tabStrip.unsplitTab'), shortcut: shortcuts.textFor('view.splitView') || undefined, icon: IconSplitVertical20Regular, action: () => tabStore.closeSplitPane(id) }
      : { label: t('layout.tabStrip.splitTab'), shortcut: shortcuts.textFor('view.splitView') || undefined, icon: IconSplitVertical20Regular, action: () => { tabStore.switchTab(id); tabStore.splitTab(id) } },
    ...(hasNativeChromeTabs ? [{ label: t('layout.tabStrip.moveToNewWindow'), icon: IconWindowNew20Regular, disabled: tabs.value.length < 2, action: () => { tabStore.moveTabToWindow(id, null) } }] : []),
    { type: 'separator' },
    { label: t('layout.tabStrip.closeTab'), icon: IconDismiss20Regular, action: () => closeStripTab(id) },
    { label: t('layout.tabStrip.closeOthers'), disabled: tabsWhere((i, c) => i !== c).length === 0, action: () => closeWhere((i, c) => i !== c) },
    { label: t('layout.tabStrip.closeToStart'), disabled: tabsWhere((i, c) => i < c).length === 0, action: () => closeWhere((i, c) => i < c) },
    { label: t('layout.tabStrip.closeToEnd'), disabled: tabsWhere((i, c) => i > c).length === 0, action: () => closeWhere((i, c) => i > c) },
    { label: t('layout.tabStrip.closeAll'), shortcut: shortcuts.textFor('tabs.closeAll') || undefined, action: () => tabStore.closeAllTabs(windowKey) },
    { type: 'separator' },
    { label: t('layout.tabStrip.reopenClosedTab'), icon: IconArrowUndo20Regular, disabled: tabStore.closedTabs.length === 0, action: () => tabStore.reopenClosedTab() },
  ]
})

function onTabContextMenu(event: MouseEvent, tab: Tab) {
  hoverCard.update(null, 'event')
  menuTabId.value = tab.id
  void menuRef.value?.show(event)
}

// ── Overflow: the wheel scrolls the tabs sideways ────────────────────────────

function onWheel(event: WheelEvent) {
  const el = tabsEl.value
  if (!el || el.scrollWidth <= el.clientWidth) return
  event.preventDefault()
  // RTL scrolls with negative scrollLeft; scrollBy follows the inline direction either way.
  el.scrollBy({ left: (isRtl() ? -1 : 1) * (event.deltaY || event.deltaX) })
}

// ── Overflow arrows (old strip's edge chevrons) and the active tab kept in view ──

/** The strip's direction, read live from this window's styles (RTL scrolls with negative scrollLeft). */
function isRtl(): boolean {
  return !!stripEl.value && hostWindow.getComputedStyle(stripEl.value).direction === 'rtl'
}
/** Arrows point outward at the strip's edges: start = right in RTL. Taken again with every overflow measure. */
const isRtlStrip = ref(false)
// Both arrows show while the row overflows at all (the one at its end greyed out): showing one
// by scroll position changed the row's width and made it flicker.
const overflowing = ref(false)
const overflowStart = ref(false)
const overflowEnd = ref(false)
/** Narrow window: the tabs take the empty grab strip's room too (the window still moves by the strip's
 *  edges around the tabs). By the strip's own width beside the caption buttons. */
const COMPACT_BELOW = 280
const compact = ref(false)
useResizeObserver(stripEl, ([entry]) => {
  if (entry) compact.value = entry.contentRect.width < COMPACT_BELOW
})
function updateOverflow() {
  const el = tabsEl.value
  if (!el) return
  // |scrollLeft|: RTL scrolls negative.
  const pos = Math.abs(el.scrollLeft)
  const max = el.scrollWidth - el.clientWidth
  isRtlStrip.value = isRtl()
  overflowing.value = max > 1
  overflowStart.value = max > 1 && pos > 1
  overflowEnd.value = max > 1 && pos < max - 1
}
function scrollTabs(dir: number) {
  const el = tabsEl.value
  if (!el) return
  el.scrollBy({ left: dir * (isRtl() ? -1 : 1) * el.clientWidth * 0.6, behavior: 'smooth' })
}
function tabElement(id: string): HTMLElement | null {
  return tabsEl.value?.querySelector<HTMLElement>(`[data-tab-id="${CSS.escape(id)}"]`) ?? null
}
/** The active tab kept in view: on switching, on tabs opening / closing / moving, and when the strip resizes. */
function revealActive() {
  if (activeId.value) tabElement(activeId.value)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' })
}
useEventListener(tabsEl, 'scroll', () => {
  hoverCard.scrolled()
  updateOverflow()
}, { passive: true })
useResizeObserver(tabsEl, () => {
  hoverCard.update(null, 'strip')
  updateOverflow()
  revealActive()
})
watch(tabs, () => void nextTick(() => {
  updateOverflow()
  revealActive()
}), { flush: 'post' })
watch(activeId, () => void nextTick(revealActive), { flush: 'post' })

// ── Keyboard: the strip is one tab stop (the active tab); arrows move along it ──

/** Arrows follow the screen (RTL: left = next), Home / End the ends, Delete closes, the menu key opens the menu. */
function onTabKeydown(event: KeyboardEvent, tab: Tab) {
  // Ctrl / Alt combinations are the app's shortcuts (Alt+arrows: back / forward), never strip moves.
  if (event.ctrlKey || event.altKey || event.metaKey) return
  const list = tabs.value
  const at = list.findIndex((x) => x.id === tab.id)
  let to = -1
  const forward = isRtl() ? 'ArrowLeft' : 'ArrowRight'
  const back = isRtl() ? 'ArrowRight' : 'ArrowLeft'
  if (event.key === forward) to = (at + 1) % list.length
  else if (event.key === back) to = (at - 1 + list.length) % list.length
  else if (event.key === 'Home') to = 0
  else if (event.key === 'End') to = list.length - 1
  else if (event.key === 'Delete') {
    closeStripTab(tab.id)
    // Focus stays in the strip, on the tab that took its place.
    void nextTick(() => {
      if (activeId.value) tabElement(activeId.value)?.focus()
    })
  }
  else if (event.key === 'Enter' || event.key === ' ') activateStripTab(tab.id)
  else if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
    const box = tabElement(tab.id)?.getBoundingClientRect()
    menuTabId.value = tab.id
    if (box) void menuRef.value?.showAtPosition(box.left, box.bottom, box.right)
  } else return
  event.preventDefault()
  const next = list[to]
  if (!next) return
  activateStripTab(next.id)
  void nextTick(() => tabElement(next.id)?.focus())
}

// Window-wide overlays (the setup wizard) start below the strip: its height as a CSS variable
// on this window's root, 0 while the strip is hidden (fullscreen).
watchEffect(() => {
  hostWindow.document.documentElement.style.setProperty('--app-tab-strip-h', captionArea.value.height > 0 ? `${STRIP_HEIGHT}px` : '0px')
})
onScopeDispose(() => {
  hostWindow.document.documentElement.style.removeProperty('--app-tab-strip-h')
  // Tabs turned off while the list was open: it must not come back open with them.
  closeTabList(windowKey)
})

// Full strip height; glyphs pure black / white like Windows 11's own caption buttons.
const stripStyle = computed(() => ({
  height: `${STRIP_HEIGHT}px`,
  background: themeStore.chromeStrip,
  // Physical side, never inline-end: the window puts its buttons left or right by its own
  // mirroring, which need not follow the page's text direction.
  [captionArea.value.onLeft ? 'paddingLeft' : 'paddingRight']: `${captionArea.value.width}px`,
}))
</script>

<template>
  <!-- Fullscreen: the window shows no caption buttons (height 0) and no strip either. -->
  <div v-if="captionArea.height > 0" ref="stripEl" class="app-tab-strip" :class="{ compact, 'no-caption': !hasNativeChromeTabs }" :style="stripStyle" @pointerenter="previews.capture">
    <!-- The open-tabs list sits at the strip's start, as in the old native strip. -->
    <div class="app-tab-strip-list-anchor">
      <button
        type="button"
        class="app-tab-strip-btn"
        data-tab-list-toggle
        :title="withKey(t('layout.tabStrip.openTabs'), 'tabs.list')"
        @click="onTabList"
      >
        <IconChevronDown16Regular />
      </button>
      <AppTabList :window-key="windowKey" :tabs="tabs" :active-id="activeId" />
    </div>
    <button v-if="overflowing" type="button" class="app-tab-strip-btn app-tab-strip-arrow" :disabled="!overflowStart" :title="t('layout.tabStrip.scrollToStart')" :aria-label="t('layout.tabStrip.scrollToStart')" @click="scrollTabs(-1)"><IconChevronRight16Regular v-if="isRtlStrip" /><IconChevronLeft16Regular v-else /></button>
    <div ref="tabsEl" class="app-tab-strip-tabs" role="tablist" @wheel="onWheel" @pointerleave="onTabsPointerLeave">
      <!-- Tabs slide aside on reorder, grow in when opened and shrink away when closed. -->
      <TransitionGroup name="app-tab" @after-enter="drag.sendLayout" @after-leave="drag.sendLayout">
      <div
        v-for="tab in tabs"
        :key="tab.id"
        :data-tab-id="tab.id"
        class="app-tab-strip-tab"
        :class="{ active: tab.id === activeId, pinned: tab.pinned, dragging: tab.id === drag.draggingId.value }"
        :style="tab.id === drag.draggingId.value ? { '--drag-x': `${drag.dragX.value}px` } : undefined"
        role="tab"
        :aria-selected="tab.id === activeId"
        :aria-label="accessibleName(tab)"
        :tabindex="tab.id === activeId ? 0 : -1"
        @pointerenter="onTabPointerEnter($event, tab)"
        @focus="onTabFocus($event, tab)"
        @blur="onTabBlur"
        @keydown="onTabKeydown($event, tab)"
        @pointerdown="onTabPointerDown($event, tab)"
        @auxclick="onTabAuxClick($event, tab)"
        @mousedown.middle.prevent
        @contextmenu.prevent="onTabContextMenu($event, tab)"
      >
        <AppTabIcon :tab="tab" />
        <span v-if="!tab.pinned" class="app-tab-strip-title">{{ stripTitle(tab) }}</span>
        <button
          v-if="!tab.pinned"
          type="button"
          class="app-tab-strip-close"
          :aria-label="t('layout.tabStrip.closeTab')"
          @pointerdown.stop
          @click.stop="onCloseClick(tab)"
        >
          <IconDismiss12Regular />
        </button>
      </div>
      </TransitionGroup>
    </div>
    <button v-if="overflowing" type="button" class="app-tab-strip-btn app-tab-strip-arrow" :disabled="!overflowEnd" :title="t('layout.tabStrip.scrollToEnd')" :aria-label="t('layout.tabStrip.scrollToEnd')" @click="scrollTabs(1)"><IconChevronLeft16Regular v-if="isRtlStrip" /><IconChevronRight16Regular v-else /></button>
    <button type="button" class="app-tab-strip-btn" :title="withKey(t('layout.tabStrip.newTab'), 'tabs.new')" @click="onNewTab">
      <IconAdd16Regular />
    </button>

    <!-- The rest of the row is caption: it moves the window. -->
    <div class="app-tab-strip-fill" />
    <ContextMenu ref="menuRef" :items="menuItems" />
    <AppTabHoverCard
      v-if="hoverCardTab && hoverCard.phase.value !== 'none'"
      :tab-id="hoverCardTab.id"
      :title="catalogBookTitle(hoverCardTab)"
      :place="hoverCardTab.tocPath"
      :preview="hoverCardTab.id === activeId ? undefined : previews.of(hoverCardTab)"
      :anchor="hoverCard.anchor.value"
      :rtl="hoverCard.rtl.value"
      :leaving="hoverCard.phase.value === 'leaving'"
      :fade-in="hoverCard.fadeIn.value"
    />
  </div>
</template>

<style scoped>
.app-tab-strip {
  display: flex;
  align-items: center;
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
  /* As wide as its tabs, up to the whole row; the + and arrows stay outside it, always visible. */
  flex: 0 1 auto;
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
  /* Old native strip rules: floor 36px (icon whole); the active tab keeps 56px so its close fits;
     past the floor the row scrolls instead of squeezing. */
  min-width: 36px;
  max-width: 240px;
  padding-inline: 8px 4px;
  container-type: inline-size;
  overflow: hidden;
  border-radius: 6px;
  font-size: 12.5px;
  color: var(--text-secondary);
  /* transform: a dropped tab glides into its slot. */
  transition: background-color 0.1s, color 0.1s, box-shadow 0.1s, transform 0.12s cubic-bezier(0.2, 0, 0, 1);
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
  transition: transform 0.12s cubic-bezier(0.2, 0, 0, 1);
}
.app-tab-enter-active,
.app-tab-leave-active {
  overflow: hidden;
  transition: max-width 0.12s cubic-bezier(0.2, 0, 0, 1), min-width 0.12s cubic-bezier(0.2, 0, 0, 1), padding 0.12s cubic-bezier(0.2, 0, 0, 1), opacity 0.1s linear;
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
  background: var(--hover-bg);
}
.app-tab-strip-tab:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}
/* The active tab takes the title-bar row's colour: it joins the row below it. */
.app-tab-strip-tab.active {
  min-width: 56px;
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
  cursor: pointer;
}
/* A hidden close takes no room: the title uses that space. It shows on the active tab, hover and keyboard focus. */
.app-tab-strip-tab:not(.active):not(:hover):not(:focus-within) .app-tab-strip-close {
  display: none;
}
/* Narrow tabs: the title simply clips away (flex min-width 0), never hidden by a container query -
   that query could stay stuck on "narrow" and hide titles in wide tabs. The active tab always keeps its close. */
@container (max-width: 55px) {
  .app-tab-strip-close { display: none; }
}
.app-tab-strip-tab.active .app-tab-strip-close {
  display: flex !important;
}
/* Pinned: icon only, no close button, a fixed small width that never shrinks. */
.app-tab-strip-tab.pinned {
  flex: 0 0 36px;
  width: 36px;
  min-width: 36px;
  padding-inline: 0;
  justify-content: center;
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
.app-tab-strip-arrow:disabled {
  opacity: 0.3;
  background: transparent;
  cursor: default;
}
.app-tab-strip-list-anchor {
  position: relative;
  flex-shrink: 0;
}
.app-tab-strip-fill {
  flex: 1 0 46px;
  align-self: stretch;
  /* Grab strip: one caption button wide, beside fullscreen. */
  min-width: 46px;
}
.app-tab-strip.no-caption {
  app-region: no-drag;
}
.app-tab-strip.compact .app-tab-strip-fill,
.app-tab-strip.no-caption .app-tab-strip-fill {
  flex-basis: 0;
  min-width: 0;
}
</style>
