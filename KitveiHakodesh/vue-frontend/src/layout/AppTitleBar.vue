<script setup lang="ts">
import { useHostResizeObserver, useHostElementSize } from '@/composables/useHostResizeObserver'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { useThemeStore } from '@/theme/themeStore'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { ref, computed, defineAsyncComponent, watch, nextTick } from 'vue'
import { useEventListener } from '@vueuse/core'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import { useUiChromeVisibility } from '@/composables/useUiChromeVisibility'
import { useAppShellPane } from '@/composables/useAppShellPane'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import {
  IconLineHorizontal320Regular,
  IconHome20Regular,
  IconOptions24Regular,
  IconOptions24Filled,
  IconChevronDoubleDown16Regular,
  IconColor24Regular,
  IconColor24Filled,
  IconSplitVertical20Regular,
  IconSplitVertical20Filled,
  IconDismiss20Regular,
  IconMoreHorizontal20Regular,
  IconWeatherMoon20Regular,
  IconBrightnessHigh20Regular,
} from '@iconify-prerendered/vue-fluent'
import ThemeToggle from '@/theme/ThemeToggle.vue'
// The dropdown is v-if — lazy-load it so its imports (including fluent-color icons)
// don't add to the cold-start parse cost. It loads on first open, which is imperceptible.
const AppTitleBarNavDropdown = defineAsyncComponent(() => import('./AppTitleBarNavDropdown.vue'))
const AddressBar = defineAsyncComponent(() => import('./AddressBar.vue'))
import AppTitleBarTocBreadcrumb from './AppTitleBarTocBreadcrumb.vue'
import AppTitleBarHistoryButton from './AppTitleBarHistoryButton.vue'
import WorkspaceSubmenu from './WorkspaceSubmenu.vue'
const WidgetsDropdown = defineAsyncComponent(() => import('@/features/widgets/WidgetsDropdown.vue'))
import { IconWrench20Regular } from '@iconify-prerendered/vue-fluent'
import BreadcrumbChevronDropdown from '@/components/BreadcrumbChevronDropdown.vue'
import { useAppTitleBarTocBreadcrumb } from './useAppTitleBarTocBreadcrumb'
import { useAppTitleBarShortcuts } from './useAppTitleBarShortcuts'
import { useBookViewStore } from '@/stores/bookViewStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { documentIcon } from '@/utils/documentIcons'
import { useI18n } from 'vue-i18n'
import { useAppNavUpdateItem } from './appNavUpdateItem'

const props = defineProps<{
  /** A split tab's second pane's bar (TabSplitPaneBody): its own address bar, no window-wide buttons or keys. */
  splitPane?: boolean
}>()

const { t } = useI18n()
const { item: updateItem } = useAppNavUpdateItem()


const pane = useAppShellPane()
const hostWindow = useHostWindow()
const bookViewStore = useBookViewStore()
const settingsStore = useSettingsStore()
const tabStore = useTabStore()

// ---- The workspace picker -----------------------------------------------------
//
// This is where workspaces lives now, and the only place: not on the nav rail, not in its
// overflow flyout, not in the hamburger menu. It is not a destination - there is no page
// and no route - so the button opens the picker in place (WorkspaceSubmenu) rather than a
// tab, which is why it sits beside home rather than among the menu's destinations.
//
// Its glyph is drawn in the bar's own colour, deliberately not the colourful one the icon
// table hands out: every other button in this bar is monochrome, and one coloured icon in
// the row read as a badge rather than as a control.
const workspacesIcon = documentIcon('apps')
const workspacesOpen = ref(false)
const workspacesButtonEl = ref<HTMLElement | null>(null)
const workspacesSubmenu = ref<InstanceType<typeof WorkspaceSubmenu> | null>(null)

const { titleBarVisible } = useUiChromeVisibility()


// ── TOC breadcrumb ────────────────────────────────────────────────────────────

const {
  segments: tocBreadcrumbSegments,
  rootTocEntries: tocBreadcrumbRootTocEntries,
  rootPdfEntries: tocBreadcrumbRootPdfEntries,
  plainSegmentLabels: tocBreadcrumbPlainLabels,
} = useAppTitleBarTocBreadcrumb(
  () => activeTab.value?.route,
  () => activeTab.value?.tocPath,
  () => pane.activeTabId.value,
  (tabId) => bookViewStore.getTocBridge(tabId),
  (tabId) => bookViewStore.getOutlineBridge(tabId),
)

function onNavigateToBreadcrumbEntry(entry: import('@/webview-host/queries.types').TocEntry) {
  bookViewStore.getTocBridge(pane.activeTabId.value)?.navigateToEntry(entry)
}

function onNavigateToPdfBreadcrumbEntry(entry: import('@/stores/bookViewStore').PdfOutlineEntry) {
  bookViewStore.getOutlineBridge(pane.activeTabId.value)?.navigateToEntry(entry)
}

// ── Button visibility helpers ─────────────────────────────────────────────────

function isTitleBarButtonVisible(buttonId: string): boolean {
  return !settingsStore.titleBarHiddenButtons.includes(buttonId)
}

const activeTab = computed(() => pane.activeTab.value)
const navDropdownOpen = ref(false)
const barRef = ref<HTMLElement | null>(null)
const navBtnRef = ref<HTMLElement | null>(null)
// Widgets & tools: dictionary, calendar and halachic units open in floating windows.
const widgetsOpen = ref(false)
const widgetsBtnRef = ref<HTMLElement | null>(null)

/** An HTML page or add-in tab: the theme-colours toggle shows for these only (the PDF has its own in its toolbar). */
const isHtmlTab = computed(() => activeTab.value?.route === '/html-view')

// Computed from the active tab the shell shows.
const isBookViewActive = computed(() => activeTab.value?.route === '/book-view')
/** Catalog title for a catalog book, the stored title otherwise (see catalogBookTitle). */
const activeTabTitle = computed(() => (activeTab.value ? catalogBookTitle(activeTab.value) : ''))

// A click always enters search mode; the address-bar dropdown lists recent
// locations (shown while the field is empty / has no results) — not open tabs.
const barTitleHint = t('layout.barTitleHint')

const barTitle = computed(() => {
  const full = activeTab.value?.tocPath
    ? activeTabTitle.value + ' · ' + activeTab.value.tocPath
    : activeTabTitle.value
  return full ? full + '\n' + barTitleHint : barTitleHint
})

const toolbarTitle = computed(() => {
  // The PDF view follows the book view's toolbar setting.
  const baseTitle = bookViewStore.getToolbarVisible() ? t('layout.hideToolbar') : t('layout.showToolbar')
  return `${baseTitle} (Ctrl+B)`
})

// const pdfFilterTitle = computed(() =>
//   settingsStore.pdfPageFilters ? 'בטל החלת ערכת נושא על דפי PDF' : 'החל ערכת נושא על דפי PDF',
// )

// ── Title-bar search (Explorer-style address bar) ─────────────────────────────
// The title becomes an editable search field, reusing the home-page search.
// A single click always enters search mode — the address bar's dropdown shows
// recent locations while the field is empty (or has no results). The open-tab
// list is a separate thing entirely, and native-only (see the layout README).
const searchMode = ref(false)

function enterSearchMode() {
  // The address bar lives inside the header — make sure it's visible first
  // (Ctrl+H may have hidden it).
  titleBarVisible.value = true
  searchMode.value = true
  // Opening the box IS the lesson, so this is where the hint retires - whether the
  // reader got here by clicking, by Ctrl+E, or from the tab strip.
  settingsStore.completeAddressBarHint()
}

function onTitleBarClick() {
  if (searchMode.value) return
  enterSearchMode()
}

// The nav sidebar is this menu, always on - so while it is up there is nothing left for
// the menu to offer. Both ways in are closed off: the button below is not rendered, and
// Ctrl+M does nothing.
function toggleNavDropdown() {
  if (settingsStore.getNavSidebarVisible()) return
  navDropdownOpen.value = !navDropdownOpen.value
}

/**
 * Ctrl+E. Also Ctrl+T where there is no native tab strip (VSTO task pane, dev browser):
 * the address bar's dropdown doubles as the tab list there (empty field = tab list).
 */
// ?? Expand-chevron squeeze rule ?????????????????????????????????????????????
// The chevron is a decoration; the breadcrumb is the content. When the bar runs
// out of room the breadcrumb starts clipping, and at that point the chevron's
// reserved strip is width the breadcrumb could have used ? so it goes,
// and .bar-title drops the padding that held its place (.is-cramped).
//
// Measured, not guessed at from a width breakpoint: how much room a breadcrumb
// needs depends on the book title and how deep the reader is in the TOC, so the
// same bar width is roomy for one tab and cramped for the next.
//
// The test asks the DESCENDANTS, not .bar-title itself and not just its direct
// children. Two layers make that necessary:
//   - .bar-title never overflows. Its labels shrink and clip inside their OWN
//     boxes (flex-shrink + overflow: hidden), so its scrollWidth stays equal to
//     its clientWidth no matter how badly the text is cut.
//   - .toc-breadcrumb is `display: contents`. That removes its BOX, not its DOM
//     node, so .bar-title has exactly one element child ? the wrapper ? and a
//     box-less element measures 0/0. Testing direct children alone therefore
//     compares 0 against 0 forever and never reports a squeeze, while the real
//     segments underneath it are clipped by hundreds of pixels.
// So walk the labels themselves, wherever they sit.
const barTitleRef = ref<HTMLElement | null>(null)
const isTitleCramped = ref(false)

// The clipping boxes: every element that carries overflow:hidden + flex-shrink
// in the resting bar. .bar-title-expand is absolutely positioned and is not one
// of them, so it cannot make the bar look cramped to itself.
const CLIPPABLE_LABELS =
  '.breadcrumb-title-name, .breadcrumb-segment, .bar-title-name, .bar-toc-segment, .bar-toc-path'

// 1px of slack: fractional layout at non-integral zoom/DPI leaves scrollWidth a
// hair above clientWidth on text that is not actually clipped, which would hide
// the chevron on a perfectly roomy bar.
const CLIP_SLACK = 1

function measureTitleCramped() {
  const el = barTitleRef.value
  if (!el) return
  const labels = el.querySelectorAll<HTMLElement>(CLIPPABLE_LABELS)
  isTitleCramped.value = Array.from(labels).some(
    (label) => label.scrollWidth - label.clientWidth > CLIP_SLACK,
  )
}

// The bar resizing is one trigger (window, sidebar toggle);
// the CONTENT changing is the other, and it fires no resize at all when the new
// title happens to fill the same box. Re-measure after the DOM settles, since
// the labels' widths are only known once Vue has patched them in.
//
// border-box, not the default content-box: toggling .is-cramped rewrites
// padding-left, which moves the CONTENT box while the border box holds
// still. Observing the content box would make this callback re-trigger itself on
// its own padding write ? a self-inflicted notification storm ("ResizeObserver
// loop completed with undelivered notifications") for a size change nothing
// outside this component made. The border box only moves when the BAR really
// resizes, which is the only thing worth re-measuring for.
useHostResizeObserver(barTitleRef, measureTitleCramped, { box: 'border-box' })

// ---- Discoverability hint -----------------------------------------------------
//
// The resting box looks like a label, so nothing about it says it opens. The chevron
// says so quietly; this makes it say so once, loudly, at the only moment the box has
// something worth opening for - the first time there is a recent location behind it.
//
// It runs until the reader opens the box, then stops for good
// (settingsStore.addressBarHintDone). Clicking is the whole lesson, so performing it
// IS the dismissal - there is nothing else to teach afterwards.
//
// Gated on the chevron actually being rendered: .is-cramped removes it, and animating
// an element that is not there would show nothing while the hint counted as spent.
const isExpandHintLive = computed(
  () =>
    !settingsStore.addressBarHintDone &&
    !isTitleCramped.value &&
    tabStore.recentLocations.length > 0,
)

// Watch the rendered LABELS, not the entry objects. The measurement depends on
// the text that reaches the DOM and nothing else, so the sources are the title
// and the label strings ? deep-traversing every segment's siblings/children
// arrays of full TocEntry objects would cost a large walk per change to learn
// something none of those fields affect. The root-entry COUNTS are in because
// they flip the template between the breadcrumb and the plain-title branch
// (v-if below), which swaps out the whole set of measured elements.
watch(
  () => [
    barTitle.value,
    tocBreadcrumbSegments.value.map((segment) => segment.label).join(' '),
    tocBreadcrumbPlainLabels.value.join(' '),
    tocBreadcrumbRootTocEntries.value.length,
    tocBreadcrumbRootPdfEntries.value.length,
  ],
  () => nextTick(measureTitleCramped),
  { immediate: true },
)

// Text metrics change when a webfont finishes loading, with no resize and no
// source change ? a title measured against the fallback face can clip (or stop
// clipping) once the real one lands. document.fonts.ready settles after the
// initial load; guarded because it is absent in some embedded WebView builds.
void hostWindow.document.fonts?.ready.then(() => measureTitleCramped())

function toggleAddressBar() {
  if (searchMode.value) searchMode.value = false
  else enterSearchMode()
}

// Split view: the first pane's bar opens and closes the second pane; the second pane's bar
// closes it from its right-click menu (splitPaneMenuItems).
const isSplit = computed(() => !!tabStore.splitPaneOf(pane.activeTabId.value))
function toggleSplit() {
  const hostId = pane.activeTabId.value
  if (tabStore.splitPaneOf(hostId)) tabStore.closeSplitPane(hostId)
  else tabStore.splitTab(hostId)
}
function closeThisSplitPane() {
  const hostId = pane.activeTab.value.splitOf
  if (hostId) tabStore.closeSplitPane(hostId)
}
const splitPaneMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
const splitPaneMenuItems = computed<ContextMenuItem[]>(() => [
  { label: t('layout.splitView.close'), icon: IconDismiss20Regular, action: closeThisSplitPane },
])
/** The second pane's bar: right-click offers closing the split. The address field keeps its own menu. */
function onSplitPaneBarContextMenu(e: MouseEvent) {
  if (!props.splitPane) return
  if ((e.target as Element | null)?.closest('input, textarea')) return
  e.preventDefault()
  void splitPaneMenu.value?.showAtPosition(e.clientX, e.clientY)
}

// ── Narrow bar: the end buttons fold into one "more" menu ─────────────────────
// Measured on the bar itself (not the window), so it works in Word's pane and in a split's
// second pane too. Below this width the start buttons (~4 x 36px) plus the end buttons
// (~6 x 36px) would leave the address box less than ~200px.
const BAR_NARROW_BELOW = 560
const { width: barWidth } = useHostElementSize(barRef)
const barNarrow = computed(() => barWidth.value > 0 && barWidth.value < BAR_NARROW_BELOW)
const moreBtnRef = ref<HTMLElement | null>(null)
const moreMenu = ref<InstanceType<typeof ContextMenu> | null>(null)
const themeStore = useThemeStore()
const shortcuts = useShortcutsStore()
const splitShortcut = computed(() => shortcuts.textFor('view.splitView'))
const splitLabel = computed(() => (isSplit.value ? t('layout.tabStrip.unsplitTab') : t('layout.splitView.open')))
const isDarkTheme = computed(() => themeStore.themePreset.includes('-dark'))
const showsToolbarToggle = computed(
  () => isBookViewActive.value || activeTab.value?.route === '/pdf-view' || activeTab.value?.route === '/fast-doc-view',
)
/** The widgets and workspaces pickers hang from their button, or from "more" while it holds them. */
const widgetsAnchor = computed(() => (barNarrow.value ? moreBtnRef.value : widgetsBtnRef.value))
const workspacesAnchor = computed(() => (barNarrow.value ? moreBtnRef.value : workspacesButtonEl.value))

const moreItems = computed<ContextMenuItem[]>(() => {
  const items: ContextMenuItem[] = []
  if (props.splitPane) {
    if (isHtmlTab.value) items.push({ label: t('layout.htmlTheme'), icon: settingsStore.htmlPageFilters ? IconColor24Filled : IconColor24Regular, action: () => { settingsStore.htmlPageFilters = !settingsStore.htmlPageFilters } })
    return items
  }
  if (isTitleBarButtonVisible('split-view'))
    // Short label in the menu (as the tab menu's); the long explanation is its tooltip.
    items.push({ label: isSplit.value ? t('layout.tabStrip.unsplitTab') : t('layout.tabStrip.splitTab'), title: splitLabel.value, shortcut: splitShortcut.value || undefined, icon: isSplit.value ? IconSplitVertical20Filled : IconSplitVertical20Regular, action: toggleSplit })
  if (isTitleBarButtonVisible('widgets'))
    items.push({ label: t('layout.widgets.title'), icon: IconWrench20Regular, action: () => { widgetsOpen.value = true } })
  if (isTitleBarButtonVisible('workspaces'))
    items.push({ label: t('layout.workspaces'), icon: workspacesIcon.icon24, action: () => { void nextTick(() => workspacesSubmenu.value?.toggle()) } })
  if (isTitleBarButtonVisible('theme-toggle'))
    items.push({ label: isDarkTheme.value ? t('theme.toLight') : t('theme.toDark'), icon: isDarkTheme.value ? IconWeatherMoon20Regular : IconBrightnessHigh20Regular, action: () => themeStore.toggleDarkMode() })
  if (isHtmlTab.value)
    items.push({ label: t('layout.htmlTheme'), icon: settingsStore.htmlPageFilters ? IconColor24Filled : IconColor24Regular, action: () => { settingsStore.htmlPageFilters = !settingsStore.htmlPageFilters } })
  if (isTitleBarButtonVisible('toolbar-toggle') && showsToolbarToggle.value)
    items.push({ label: toolbarTitle.value, icon: bookViewStore.getToolbarVisible() ? IconOptions24Filled : IconOptions24Regular, action: () => bookViewStore.toggleToolbar() })
  return items
})
function openMoreMenu() {
  const rect = moreBtnRef.value?.getBoundingClientRect()
  if (rect) void moreMenu.value?.showAtPosition(rect.left, rect.bottom, rect.right)
}

// The split's second pane: its address-bar key (Ctrl+E) while the reader is in it - the window's
// bar leaves that key alone then (useAppTitleBarShortcuts).
if (props.splitPane) {
  useEventListener(hostWindow, 'keydown', (e: KeyboardEvent) => {
    if (shortcuts.capturing || !shortcuts.is('nav.addressBar', e)) return
    if (!tabStore.takesKeys(pane.activeTabId.value)) return
    e.preventDefault()
    toggleAddressBar()
  }, { capture: true })
}
// Window-wide keys belong to the window's own bar only: a second copy would act twice.
if (!props.splitPane) useAppTitleBarShortcuts({
  pane,
  titleBarVisible,
  toggleAddressBar,
  toggleNavDropdown,
  toggleSplit,
  // Inert while the button is not on screen - hidden by the titleBarHiddenButtons
  // setting, by the nav rail taking the bar's buttons over, by Ctrl+H, or by reading
  // mode. The panel positions itself from that button, so with no anchor `place()`
  // bails and the panel mounts invisible at 0,0 - and, because it focuses itself on
  // open, silently swallows the keyboard. Better that the key does nothing.
  toggleWorkspaces: () => {
    if (!workspacesAnchor.value) return
    workspacesSubmenu.value?.toggle()
  },
})

</script>

<template>
  <!-- Keyboard event listener is always active (above), but only render the visual header when titleBarVisible is true -->
  <div ref="barRef" class="title-bar-container" :class="{ hidden: !titleBarVisible }">
    <header class="title-bar" :class="{ 'title-bar--split-pane': splitPane }" @click="onTitleBarClick" @contextmenu="onSplitPaneBarContextMenu">
    <div class="bar-start">
      <div class="nav-btn-wrap">
        <!-- The Firefox / Windows dot: while an update is downloading, ready, installing or failed the
             hamburger wears a dot in the update's colour, and the menu's first row after the
             divider is the one it points at. -->
        <button
          v-if="!splitPane && isTitleBarButtonVisible('hamburger') && !settingsStore.getNavSidebarVisible()"
          ref="navBtnRef"
          class="bar-btn"
          :class="{ 'bar-btn--dot': updateItem }"
          :style="updateItem ? { '--update-color': updateItem.color } : undefined"
          tabindex="-1"
          :title="updateItem ? `${t('layout.menu')}
${updateItem.text}` : t('layout.menu')"
          @click.stop="toggleNavDropdown"
        >
          <IconLineHorizontal320Regular />
        </button>
      </div>
      <!-- Navigation sits beside the nav dropdown. Home stays put whether or not
           the rail is up — it is a destination, and the bar is where it belongs. -->
      <!-- Back / Forward through the ACTIVE TAB's own history, like a browser —
           not between tabs (Ctrl+Tab still does that). Click steps once
           (Alt+ArrowRight / Alt+ArrowLeft), press-and-hold opens the full list.
           The 'prev-tab'/'next-tab' visibility ids are legacy — they key the
           persisted hidden-buttons setting, so renaming them is a migration. -->
      <AppTitleBarHistoryButton
        v-if="isTitleBarButtonVisible('prev-tab')"
        direction="back"
        key="history-back"
      />
      <AppTitleBarHistoryButton
        v-if="isTitleBarButtonVisible('next-tab') && pane.canGoForward.value"
        direction="forward"
        key="history-forward"
      />
      <button v-if="isTitleBarButtonVisible('home')" class="bar-btn" tabindex="-1" :title="t('layout.home')" @click.stop="pane.goHome()"><IconHome20Regular /></button>
    </div>

    <!-- Search mode — the title turns into an editable address-bar search. -->
    <AddressBar
      v-if="searchMode"
      class="bar-search"
      @close="searchMode = false"
    />

    <span
      v-else
      ref="barTitleRef"
      class="bar-title"
      :class="{ 'is-cramped': isTitleCramped }"
      dir="rtl"
      :title="barTitle"
    >
      <!-- Interactive breadcrumb for book-view and pdf-view tabs -->
      <AppTitleBarTocBreadcrumb
        v-if="tocBreadcrumbSegments.length > 0 || tocBreadcrumbRootTocEntries.length > 0 || tocBreadcrumbRootPdfEntries.length > 0"
        :book-title="activeTabTitle"
        :segments="tocBreadcrumbSegments"
        :root-toc-entries="tocBreadcrumbRootTocEntries"
        :root-pdf-entries="tocBreadcrumbRootPdfEntries"
        @navigate-to-toc-entry="onNavigateToBreadcrumbEntry"
        @navigate-to-pdf-entry="onNavigateToPdfBreadcrumbEntry"
      />
      <!-- Plain title, plus the tab's breadcrumb caption while a TOC-bearing tab's
           bridge has not registered yet. plainSegmentLabels is route-gated by the
           composable, so a non-TOC route never renders one. -->
      <template v-else>
        <span class="bar-title-name">{{ activeTabTitle }}</span>
        <template v-for="segment in tocBreadcrumbPlainLabels" :key="segment">
          <BreadcrumbChevronDropdown :items="[]" :active-id="null" title-closed="" />
          <span class="bar-toc-segment"><bdi>{{ segment }}</bdi></span>
        </template>
      </template>
      <!-- Expand affordance: the resting box is a collapsed address bar, and this
           says so. Gone in search mode ? .bar-search replaces this whole span, so
           the mark disappears exactly when the field is expanded. -->
      <IconChevronDoubleDown16Regular v-if="!isTitleCramped" class="bar-title-expand"
        :class="{ 'is-hinting': isExpandHintLive }" />
    </span>

    <div class="bar-end">
      <button
        v-if="!splitPane && !barNarrow && isTitleBarButtonVisible('split-view')"
        class="bar-btn"
        tabindex="-1"
        :title="splitShortcut ? `${splitLabel} (${splitShortcut})` : splitLabel"
        :aria-pressed="isSplit"
        @click.stop="toggleSplit"
      >
        <IconSplitVertical20Filled v-if="isSplit" />
        <IconSplitVertical20Regular v-else />
      </button>
      <button
        v-if="!splitPane && !barNarrow && isTitleBarButtonVisible('widgets')"
        ref="widgetsBtnRef"
        class="bar-btn"
        tabindex="-1"
        :title="t('layout.widgets.title')"
        :aria-expanded="widgetsOpen"
        data-widgets-button
        @click.stop="widgetsOpen = !widgetsOpen"
      >
        <IconWrench20Regular />
      </button>
      <button
        v-if="!splitPane && !barNarrow && isTitleBarButtonVisible('workspaces')"
        ref="workspacesButtonEl"
        class="bar-btn"
        tabindex="-1"
        :title="t('layout.workspaces')"
        :aria-expanded="workspacesOpen"
        @click.stop="workspacesSubmenu?.toggle()"
      >
        <component :is="workspacesIcon.icon24" />
      </button>
      <ThemeToggle v-if="!splitPane && !barNarrow && isTitleBarButtonVisible('theme-toggle')" tabindex="-1" />
      <button
        v-if="isHtmlTab && !barNarrow"
        class="bar-btn"
        tabindex="-1"
        :title="t('layout.htmlTheme')"
        :aria-pressed="settingsStore.htmlPageFilters"
        @click.stop="settingsStore.htmlPageFilters = !settingsStore.htmlPageFilters"
      >
        <IconColor24Filled v-if="settingsStore.htmlPageFilters" />
        <IconColor24Regular v-else />
      </button>
      <button
        v-if="!splitPane && !barNarrow && isTitleBarButtonVisible('toolbar-toggle') && showsToolbarToggle"
        class="bar-btn"
        tabindex="-1"
        :title="toolbarTitle"
        @click.stop="bookViewStore.toggleToolbar()"
      >
        <IconOptions24Filled v-if="bookViewStore.getToolbarVisible()" />
        <IconOptions24Regular v-else />
      </button>
      <!-- Narrow bar: the buttons above, folded into one menu (moreItems). -->
      <button
        v-if="barNarrow && moreItems.length"
        ref="moreBtnRef"
        class="bar-btn"
        tabindex="-1"
        :title="t('layout.titleBarMore')"
        aria-haspopup="menu"
        @click.stop="openMoreMenu"
      >
        <IconMoreHorizontal20Regular />
      </button>
    </div>

  </header>

  <!-- Nav dropdown — kept outside header so it stays visible when header is hidden -->
  <AppTitleBarNavDropdown
    v-if="navDropdownOpen"
    :toggle-button-el="navBtnRef"
    @close="navDropdownOpen = false"
    @click.stop
  />

  <!-- Outside the header for the same reason as the dropdown: it must survive the header
       being hidden. It hangs straight down from the button, right edges aligned. -->
  <WidgetsDropdown
    v-if="widgetsOpen"
    :toggle-button-el="widgetsAnchor"
    @close="widgetsOpen = false"
    @click.stop
  />
  <WorkspaceSubmenu
    ref="workspacesSubmenu"
    v-model:open="workspacesOpen"
    :anchor="workspacesAnchor"
  />
  <ContextMenu ref="moreMenu" :items="moreItems" />
  <ContextMenu v-if="splitPane" ref="splitPaneMenu" :items="splitPaneMenuItems" />
  </div>
</template>

<style scoped>
/* ── Title bar layout — Explorer address-bar model ────────────────────────────
 * Three-zone layout: left buttons | address-bar box | right buttons.
 *   - .bar-start / .bar-end are flex: 0 0 auto → each hugs its buttons.
 *   - .bar-title (and .bar-search in search mode) is flex: 1 1 auto → the
 *     bordered box FILLS all remaining width between the two button groups,
 *     like the Windows Explorer address bar. Not centered, not content-sized.
 *   - min-width: 0 + overflow: hidden on .bar-title lets it shrink below its
 *     natural content width so the inner text ellipsizes.
 *
 * The persistent border on .bar-title is intentional — it's the affordance that
 * signals the bar is a clickable input. Search mode swaps .bar-title for the
 * editable .bar-search (AddressBar) in the same footprint.
 * ──────────────────────────────────────────────────────────────────────────── */
.title-bar-container {
  position: relative;
}
.title-bar-container.hidden .title-bar {
  display: none;
}
.title-bar {
  display: flex;
  align-items: center;
  height: var(--title-bar-height);
  padding: var(--title-bar-padding);
  background: var(--bg-secondary);
  /* No divider under the bar - the chrome runs continuously from the bar into the page. */
  position: relative;
  /* Regular arrow over the bar and the breadcrumb/title; only the buttons and
     breadcrumb chevrons use the pointer (hand). */
  cursor: default;
}
/* The second pane's bar sits inside the content, level with the reading toolbars: same height. */
.title-bar--split-pane {
  box-sizing: border-box;
  height: var(--toolbar-horizontal-height);
  border-top: 1px solid var(--border-color);
}
.bar-start {
  display: flex;
  align-items: center;
  gap: 0;
  flex: 0 0 auto;
}
.nav-btn-wrap {
  position: relative;
}
.bar-btn--dot {
  position: relative;
}
.bar-btn--dot::after {
  content: '';
  position: absolute;
  top: 3px;
  inset-inline-end: 3px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--update-color);
  box-shadow: 0 0 0 2px var(--bg-secondary);
}
.bar-end {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 0;
  flex: 0 0 auto;
}
/* The title/breadcrumb is styled as a Windows-Explorer address bar: a bordered
   box that FILLS the space between the button groups (not a centered, content-
   sized label). The persistent border is the affordance that tells the user the
   bar is a clickable input. Clicking it enters search mode (AddressBar), which
   reuses the very same box footprint (.bar-search) for a seamless swap. */
.bar-title {
  display: flex;
  align-items: center;
  /* Box fills the bar (Explorer address-bar), but the breadcrumb/title inside it
     is centered while inactive. Editing swaps in .bar-search, whose field is
     start-aligned for typing. */
  justify-content: center;
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  height: 24px;
  margin-inline: 6px;
  /* 6px of inset all round, plus room for the absolutely-positioned
     .bar-title-expand so a long title clips before it slides underneath.
     Reserved on BOTH sides even though the chevron only occupies one: this box
     CENTERS its content, so a one-sided reservation moves the content box off
     the border box's axis and the title sits visibly off-centre. Symmetric
     padding keeps the two concentric, which is what centering assumes, and it
     costs nothing in practice - the squeeze rule below hands the whole strip
     back to the breadcrumb the moment it has anything to clip. */
  padding-inline: 20px;
  position: relative;
  font-weight: 400;
  font-size: 0.82rem;
  color: var(--text-secondary);
  white-space: nowrap;
  cursor: default;
  /* Blend into the title bar (--bg-secondary) rather than stand out as a filled
     field — a subtle, uniform 1px frame is enough of an input hint. All four
     sides match at rest; the accent underline appears only on focus. */
  background: color-mix(in srgb, var(--hover-bg) 55%, transparent);
  border: 1px solid transparent;
  border-radius: 6px;
}
/* Pinned to the box's own edge rather than left in the flow, because .bar-title
   CENTERS its content ? in the flow the chevron would drift with the title's
   width and sit wherever the text happened to end. Absolute keeps it on the box's
   own edge, and out of the flow it cannot squeeze the title's available width.
   Deliberately faint: it marks the box as expandable, it is not a second control
   competing with the title, and .bar-title already carries the click. */
.bar-title-expand {
  position: absolute;
  /* Physical left, NOT inset-inline-start. Two reasons, and the second is the
     one that bites if this is ever "simplified" to a logical property:
     - The chevron is chrome on the box, not part of the RTL text flow, so it
       belongs to a physical edge rather than to wherever the text starts.
     - It has to stay on the same side as the trailing search button of the
       editable AddressBar that replaces this box in search mode, or the
       affordance jumps across the bar on a swap meant to be seamless. That
       button sits on the physical LEFT: .address-bar sets no direction, so it
       inherits RTL from the shell and its last flex child lands left.
     This box is dir="rtl", so inset-inline-start would resolve to the RIGHT
     and break the second point. */
  inset-inline-end: 4px;
  width: 12px;
  height: 12px;
  color: var(--text-secondary);
  opacity: 0.45;
  pointer-events: none;
}
.bar-title:hover .bar-title-expand {
  opacity: 0.75;
}

/* ---- The one-time discoverability hint --------------------------------------
   The chevron is deliberately faint at rest, which is right once you know what the
   box is and useless before then. While the hint is live it travels: it slides in
   along its own axis, overshoots, and settles back - the movement a thing makes
   when it drops into a slot, which reads as "this opens" far better than a mark
   that merely brightens in place.

   The chevron points DOWN, so the track is vertical and the slide runs the way the
   mark itself points - the motion and the symbol say the same thing.

   Travel is capped at 5px each way. The mark is 12px in a 24px box, centred by the
   parent's align-items, so it has exactly 6px of clearance before .bar-title's
   overflow: hidden starts shearing it. 5px keeps a pixel in hand at both extremes.

   Bounded by the hint, not by a count: it runs until the reader opens the box, which
   is the behaviour being taught. A fixed number of runs would stop teaching while the
   lesson was still unlearned. The long tail on the keyframes is the rest between
   runs - without it a loop this short reads as a jitter rather than a gesture. */
@keyframes bar-title-expand-hint {
  /* Off the top of its slot, invisible - the start of the travel, not a flicker. */
  0%       { opacity: 0;    transform: translateY(-5px); }
  /* Sliding in, now visible. */
  15%      { opacity: 1;    transform: translateY(-3px); }
  /* Overshoots PAST the resting place: the bounce is an overshoot and a recovery, */
  /* so the mark has to pass its mark to have something to come back from. */
  30%      { opacity: 1;    transform: translateY(3px); }
  /* Recovers, with a smaller counter-overshoot - each rebound loses energy. */
  40%      { opacity: 1;    transform: translateY(-1.5px); }
  /* Settled, at rest in its slot. */
  48%      { opacity: 1;    transform: translateY(0); }
  /* Holds there, then fades for the next run. The hold is most of the cycle. */
  88%      { opacity: 1;    transform: translateY(0); }
  100%     { opacity: 0;    transform: translateY(-5px); }
}
.bar-title-expand.is-hinting {
  /* linear, NOT ease-in-out: the keyframes above already carry the easing in their
     spacing (fast slide, sharp overshoot, decaying rebound, long hold). Adding a
     curve on top would soften exactly the snap the bounce depends on. */
  animation: bar-title-expand-hint 2.4s linear infinite;
}
/* The same hint animation runs for as long as the pointer is over the title bar. */
.bar-title:hover .bar-title-expand,
.bar-title:hover .bar-title-expand.is-hinting {
  animation: bar-title-expand-hint 2.4s linear infinite;
}
@media (prefers-reduced-motion: reduce) {
  .bar-title:hover .bar-title-expand,
  .bar-title:hover .bar-title-expand.is-hinting {
    animation: none;
  }
  .bar-title-expand.is-hinting {
    /* No travel at all for a reader who asked for no motion. Full opacity still
       singles the mark out, which is the point the movement was making. */
    animation: none;
    opacity: 1;
  }
}
/* No chevron ? no reserved strip. Handing that 14px back is the point of hiding
   it: the breadcrumb gets the room instead of a blank gap where the mark was. */
.bar-title.is-cramped {
  padding-inline: 6px;
}
/* Search mode swaps in the editable AddressBar, occupying the same box. */
.bar-search {
  flex: 1 1 auto;
  min-width: 0;
  margin-inline: 6px;
}
/* Block pointer events on text spans so clicks bubble to the header toggle,
   but leave buttons (chevrons) fully interactive. */
.bar-title .breadcrumb-title-name,
.bar-title .bar-title-name,
.bar-title .bar-toc-segment,
.bar-title .bar-toc-path,
.bar-title .breadcrumb-segment {
  pointer-events: none;
}
.bar-title-name {
  unicode-bidi: isolate;
  direction: ltr;
}
.bar-toc-path {
  color: var(--text-secondary);
  opacity: 0.7;
}
.bar-toc-segment {
  color: var(--text-secondary);
  opacity: 0.7;
  overflow: hidden;
  text-overflow: clip;
  white-space: nowrap;
  flex-shrink: 1;
  min-width: 0;
  margin-inline-end: 2px;
  /* Cut off the START of the segment, keeping the tail visible: LTR paragraph
     clips at the right edge (the RTL text's start); the inner <bdi> keeps
     natural Hebrew rendering. Same trick as .breadcrumb-segment — and, like
     there, intentionally the opposite of the title, which clips its END
     (see the truncation note in AppTitleBarTocBreadcrumb.vue). */
  direction: ltr;
}
/* .bar-btn (and its .active state) is global now — see main.css. */

</style>
