<script setup lang="ts">
import { useHostResizeObserver } from '@/composables/useHostResizeObserver'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
/**
 * AddressBar — the editable search field hosted inside AppTitleBar (an
 * Explorer-style address bar). It reuses the global search engine
 * (useGlobalSearch) and its results dropdown (GlobalSearchDropdown), the same
 * pair behind the home page's hero search bar, so typing here behaves like
 * typing on the home page: instant catalog matches, debounced HebrewBooks/file
 * results, and Enter → full-text search in the active tab.
 *
 * The dropdown doubles as the tab list (replacing the old title-bar tab
 * dropdown): it is open for the whole life of the address bar, showing the tab
 * list whenever there are no search results — empty input, a too-short query, or
 * a query that matched nothing. Results otherwise.
 *
 * That list is tabStore.recentLocations — places the reader has been, not tabs.
 * Selecting one navigates the CURRENT tab, because an address bar belongs to its
 * tab; Ctrl/⌘/middle-click opens a new tab instead, exactly as a browser link does.
 * Nothing in the list reflects which tabs are open, and removing a row closes
 * nothing. Back/Forward through a tab's own history lives on the title bar.
 *
 * The title bar owns when this component is shown (search mode) and reuses the
 * pane it belongs to for all navigation, so results open in the right pane.
 */
import { ref, computed, nextTick, watch } from 'vue'
import { useAnimatedPlaceholder } from '@/composables/useAnimatedPlaceholder'
import { showToast } from '@/composables/useToast'
import { IconSearch20Regular, IconDismiss20Regular } from '@iconify-prerendered/vue-fluent'
import GlobalSearchDropdown from '@/features/global-search/GlobalSearchDropdown.vue'
import InputSpinner from '@/components/InputSpinner.vue'
import { useGlobalSearch, type FileSearchResult } from '@/features/global-search/useGlobalSearch'
import { addinDisplayTitle } from '@/features/local-file-search/otzariaAddins'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useDropdownViewportFit } from '@/composables/useDropdownViewportFit'
import { useAppShellPane } from '@/composables/useAppShellPane'
import { openLocalFile, triggerHbDownload } from '@/webview-host/bridge'
import { hasTabStrip } from '@/webview-host/tabMode'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { sortedByRecency } from '@/stores/recentLocations'
import { useSettingsStore } from '@/stores/settingsStore'
import { useHostSearchStore } from '@/stores/hostSearchStore'
import { parseBookLink } from '@/utils/appDeepLink'
import { useHebrewBooksHistoryStore } from '@/stores/hebrewBooksHistoryStore'
import type { HebrewBook } from '@/features/hebrewbooks/hebrewBooksCatalog'
import type { TocFsItem } from '@/features/book-catalog/useBookCatalogSearch'
import { useI18n } from 'vue-i18n'
import { useAppNavigation } from '@/composables/useAppNavigation'
import { asWebAddress, displayHost, loadWebsites, matchWebsites, websiteForUrl, websiteName, type Website } from '@/features/websites/websitesList'
import { addressBarPath, locationPath, fileFromAddress, parseBookAddress, isDiskPath, looksLikeFile, normalizePastedPath, resolveCatalogPath } from './addressBarPath'
import { logged } from '@/utils/errorLog'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'

const hostWindow = useHostWindow()

const { t } = useI18n()

const emit = defineEmits<{ close: [] }>()

const pane = useAppShellPane()
const localFileStore = useLocalFileStore()
const tabStore = useTabStore()
const settingsStore = useSettingsStore()
const hostSearchStore = useHostSearchStore()
const hebrewBooksHistoryStore = useHebrewBooksHistoryStore()

// Explorer behaviour: the field opens holding the full path of what the tab shows,
// selected, so typing replaces it. While it still reads that path, the search sees
// an empty query (the dropdown lists recents) and Enter just closes.
// A book's path comes from the book-summary cache (Core), so it can read the tab title first
// and the full path once the summary lands: the field follows it while still untouched.
const appNavigation = useAppNavigation()
const openedTab = computed(() => pane.activeTab.value)
const initialPathRef = computed(() => addressBarPath(openedTab.value))
// The path without the TOC section: an edit that keeps it reopens just the book/file.
const initialLocationRef = computed(() => locationPath(openedTab.value))
const searchQuery = ref(initialPathRef.value)
const searchTerm = ref('')
// New text drops the selection, so a focused field is selected whole again, as Chromium's address
// bar does (omnibox_view_views.cc OmniboxViewViews::Update: RevertAll, then SelectAll when focused).
watch(initialPathRef, (now, before) => {
  if (searchQuery.value !== before) return
  searchQuery.value = now
  void nextTick(() => {
    const input = inputRef.value
    if (input && input.ownerDocument.activeElement === input && searchQuery.value === now) input.select()
  })
})
watch(searchQuery, (v) => { searchTerm.value = v === initialPathRef.value ? '' : v })
const wrapperRef = ref<HTMLElement | null>(null)
const inputRef = ref<HTMLInputElement | null>(null)
const isDropdownOpen = ref(false)
const dropdownRef = ref<InstanceType<typeof GlobalSearchDropdown> | null>(null)
const dropdownEl = computed(() => dropdownRef.value?.element ?? null)

// ── Animated placeholder (same phrases as the home search bar) ────────────────
const PLACEHOLDERS = [
  t('layout.placeholderQuickSearch'),
  t('layout.placeholderPressEnter'),
  t('layout.placeholderTypeFree'),
  t('layout.placeholderHbExample', { book: '\u05E9\u05D1\u05EA' }),
  t('layout.placeholderFileExample', { book: '\u05D1\u05E8\u05DB\u05D5\u05EA' }),
  t('layout.placeholderAddinsExample'),
]
const { placeholder } = useAnimatedPlaceholder(PLACEHOLDERS, () => searchQuery.value)

const {
  total: searchTotal,
  listVersion,
  rowAt,
  ensureRows,
  setSegmentMask,
  isLoading,
  hasAnyResults,
  clearResults,
  pause: pauseSearch,
  resume: resumeSearch,
} = useGlobalSearch(searchTerm)

// The wrapper is the inline bar; only the popup is fitted.
useDropdownClose(wrapperRef, () => close(), { ignore: [dropdownEl], fitToViewport: false })

// ── Recents list (dropdown fallback content) ──────────────────────────────────
// Shown whenever the search has nothing to display: empty/short query, or a query
// with no matches. Results otherwise.
//
// These are LOCATIONS, not tabs — places the reader has been, most recent first.
// Selecting one navigates the current tab, exactly as an address bar does; a
// Ctrl-click opens a new tab instead. Nothing here switches tabs or reflects which
// tabs are open, and removing a row closes nothing.
const visibleLocations = computed(() => sortedByRecency(tabStore.recentLocations))
const dropdownTabs = computed(() => (hasAnyResults() ? [] : visibleLocations.value))

// An empty panel is just a floating blank rectangle, so render nothing at all
// until there is something in it. The loading flags count as content: a search in
// flight shows spinners, and hiding the panel until the first row lands would
// make it flicker in and out mid-type. A failed index counts too: its section says why
// there are no results from it (same rule as the home page's search bar).
// Websites matching the typed text (the first rows).
void loadWebsites()
const websiteMatches = computed(() => matchWebsites(searchQuery.value))
function onSelectWebsite(site: Website, openInNewTab = false) {
  close()
  pane.openOrUpdateActiveTab({ route: '/web-view', title: websiteName(site), webUrl: site.url }, openInNewTab)
}

// Only real rows open the panel: no panel that is all "loading" or an empty section.
const hasDropdownContent = computed(
  () => dropdownTabs.value.length > 0 || hasAnyResults() || websiteMatches.value.length > 0,
)

// The one condition the panel renders on. The field's merged styling reads this
// too (ANDed with isPanelMerged below), so it can never square its bottom corners
// with no panel attached to them.
const isPanelVisible = computed(() => isDropdownOpen.value && hasDropdownContent.value)

// The address bar belongs to the current tab, so its rows navigate IN PLACE —
// the same rule every other row here follows, and the same one a browser applies
// to a link. Ctrl/⌘/middle-click is the single exception and opens a new tab.
async function onSelectLocation(id: string, openInNewTab = false) {
  const patch = tabStore.locationPatch(id)
  if (!patch) return
  // A file location carries only its path — the virtual host registration that
  // served it lives and dies with the tab that opened it, so any URL the target
  // tab still holds belongs to a different document. Clear it, apply the patch,
  // and re-register the file (restoreTab → openLocalFile/restoreHbPdf writes
  // the fresh localFileVirtualUrl onto the tab), same as the home-page recents
  // and native dropdown paths.
  const targetTabId = openInNewTab
    ? pane.openTab({ ...patch, localFileVirtualUrl: undefined } as Omit<Tab, 'id'>).id
    : pane.activeTabId.value
  if (!openInNewTab) pane.updateActiveTab({ ...patch, localFileVirtualUrl: undefined })
  close()
  if (
    (patch.localFilePath || patch.localFileHbBookId) &&
    (patch.route === '/pdf-view' || patch.route === '/html-view')
  ) {
    await localFileStore.restoreTab(targetTabId, true)
  }
}

function onForgetLocation(id: string) {
  // Keep the dropdown open — pruning the list is a batch gesture. This only
  // forgets the location; any tab showing that document is untouched.
  tabStore.forgetLocation(id)
}

function onClearAllLocations() {
  pane.closeAllPages()
}

// Tooltip text for the dismiss buttons names the key that does the same, as bound now:
//   With a tab strip   — the tab keys close real tabs, so the history-aware close is pages.close / pages.closeAll
//   Single tab mode    — the tab keys do the history-aware close too (one tab by construction)
const shortcuts = useShortcutsStore()
const removeLocationTitle = computed(() =>
  t('layout.removeFromHistory', { key: shortcuts.textFor(hasTabStrip() ? 'pages.close' : 'tabs.close') }))
const clearAllLocationsTitle = computed(() =>
  t('layout.clearHistory', { key: shortcuts.textFor(hasTabStrip() ? 'pages.closeAll' : 'tabs.closeAll') }))

// ── Dropdown anchor (positioned under the field, like the home page) ──────────
// Width rule: on a narrow ("android-width") shell the dropdown fills the whole
// shell; otherwise it matches the input. The SHELL's rect is what's measured —
// not the viewport — the shell is only part of the window (the nav rail takes the rest).
const NARROW_SHELL_WIDTH = 600
// The dropdown never grows past this — enough for a comfortable list of rows
// while leaving the field feeling like an address bar, not a full-height panel.
// It still shrinks below this to fit the viewport when space is tight.
const MAX_DROPDOWN_HEIGHT = 440

// Gap between a FLOATING (unmerged) panel and the field, so the two read as two
// separate surfaces rather than two things that failed to line up.
const UNMERGED_PANEL_GAP = 4

const anchorTop = ref(0)
const anchorLeft = ref(0)
const anchorRight = ref(0)
const maxHeight = ref(300)

// Whether the panel and the field join into one omnibox slab.
//
// They can only do that when the panel is exactly as wide as the field. On a
// narrow shell it is not — it spans the whole shell (see the width rule above)
// and overhangs the field on both sides, so there is no shared edge to merge
// along: the field's bottom border has nothing sitting under it, and dropping it
// would just leave the box hanging open. There the two stay separate surfaces.
//
// Both halves of the merge read this one flag — the field's own styling and the
// panel's `merge-with-anchor` — because a merge only works if both cooperate.
// Merging one half alone is what produces a squared-off panel floating under a
// borderless field.
const isPanelMerged = ref(false)

// Narrow shell: the field itself takes over the whole shell width (pinned over the
// title-bar buttons), and the panel merges under it exactly as on a wide shell.
// fieldTop/Left/Right are its fixed position then; the root keeps the footprint.
const isNarrowShell = ref(false)
const fieldTop = ref(0)
const fieldHeight = ref(0)
const fieldLeft = ref(0)
const fieldRight = ref(0)
const rootRef = ref<HTMLElement | null>(null)

// Not on a narrow shell: there the panel spans the shell edge to edge on purpose,
// and the fit's viewport margin would shrink it back off the edges.
useDropdownViewportFit(computed(() => (isNarrowShell.value ? null : dropdownEl.value)))

// The shell this address bar lives in — it decides both the merge regime and the
// panel's horizontal edges. Resolved once here and reused by computeAnchor and the
// resize observer below.
const shellEl = computed(() => rootRef.value?.closest<HTMLElement>('.app-shell') ?? null)

// Expanded, the field covers the whole title bar, top to bottom.
function titleBarRect(slot: DOMRect) {
  const bar = rootRef.value?.closest<HTMLElement>('.title-bar')?.getBoundingClientRect() ?? slot
  return { top: bar.top, bottom: bar.bottom }
}

function computeAnchor() {
  if (!rootRef.value) return
  const slot = rootRef.value.getBoundingClientRect()
  const shellRect = shellEl.value?.getBoundingClientRect()
  isNarrowShell.value = !!shellRect && shellRect.width <= NARROW_SHELL_WIDTH
  const rect = isNarrowShell.value
    ? { ...titleBarRect(slot), left: shellRect!.left, right: shellRect!.right }
    : slot
  fieldTop.value = rect.top
  fieldHeight.value = rect.bottom - rect.top
  fieldLeft.value = rect.left
  fieldRight.value = hostWindow.innerWidth - rect.right
  const anchor = rect
  isPanelMerged.value = true
  // Merged: flush against the field's bottom edge, no gap and no overlap — the
  // field drops its bottom border, so there is no seam line left to cover and
  // the two backgrounds simply continue into each other. Floored because
  // getBoundingClientRect returns fractional values at non-integral zoom or DPI,
  // and a fractional top would leave a hairline of the page showing through the
  // join — rounding down overlaps by a subpixel instead.
  //
  // Unmerged: the field KEEPS its bottom border, so that same subpixel overlap
  // would cover it. Round up and add the gap, leaving the field's own box intact.
  anchorTop.value = isPanelMerged.value
    ? Math.floor(rect.bottom)
    : Math.ceil(rect.bottom) + UNMERGED_PANEL_GAP
  anchorLeft.value = anchor.left
  anchorRight.value = hostWindow.innerWidth - anchor.right
  maxHeight.value = Math.min(
    MAX_DROPDOWN_HEIGHT,
    Math.max(120, hostWindow.innerHeight - anchorTop.value - 12),
  )
}

// Re-anchor while the panel is open, by observing the SHELL rather than listening
// for window resizes. The shell is what decides both the merge (its width against
// NARROW_SHELL_WIDTH) and the panel's left/right edges, and it changes size in
// ways that fire no window resize event at all:
//   - toggling the nav sidebar, which adds/removes a flex sibling
// Missing those left the field and the panel disagreeing about whether they are
// one slab — the exact half-merged frame isPanelMerged exists to prevent — and
// left the panel horizontally detached from the field. Observing the element
// covers the divider, the sidebar and plain window resizes in one go.
//
// The field wrapper is observed too: the panel hangs off its bottom edge, so the
// field moving or changing height has to re-anchor as well.
useHostResizeObserver([shellEl, rootRef], () => {
  if (isDropdownOpen.value) computeAnchor()
})

function onInput() {
  // Typing releases the arrow-key pause below — fresh results may reshuffle now.
  resumeSearch()
  computeAnchor()
  isDropdownOpen.value = true
}

function onFocus() {
  // Select the whole address, like a browser: typing replaces it. The click
  // that focused the field would collapse the selection on mouseup, so skip
  // that one mouseup.
  const input = inputRef.value
  if (input) {
    void nextTick(() => input.select())
    if (input.matches(':active')) input.addEventListener('mouseup', (e) => e.preventDefault(), { once: true })
  }
  computeAnchor()
  isDropdownOpen.value = true
}

function onKeydown(e: KeyboardEvent) {
  // Combobox model: focus stays here; arrows/paging move the dropdown's
  // highlight, and Enter WITH a highlight activates it. While the user is
  // arrowing, pause the async sources so late results don't reshuffle the list
  // under the highlight (typing resumes them in onInput).
  if (isDropdownOpen.value && dropdownRef.value?.onSearchInputKeydown(e)) {
    pauseSearch()
    return
  }
  if (e.code === 'Enter') {
    e.preventDefault()
    void openTypedPath().then((opened) => { if (!opened) launchFullTextSearch() })
    return
  }
  if (e.code === 'Escape') {
    e.preventDefault()
    close()
  }
}

/**
 * Enter on a path: a disk file opens, a disk folder opens the file picker there,
 * a catalog path opens the book or category. False when the text is not a path,
 * so the caller falls back to full-text search.
 */
async function openTypedPath(): Promise<boolean> {
  const typed = searchQuery.value
  let text = normalizePastedPath(searchQuery.value)
  const initialPath = initialPathRef.value
  const initialLocation = initialLocationRef.value
  if (!text || text === initialPath) { close(); return true }
  if (initialLocation && text.startsWith(initialLocation + '\\')) text = initialLocation
  const bookLink = parseBookLink(text)
  if (bookLink) {
    close()
    void hostSearchStore.openBookLink(bookLink).then((opened) => { if (!opened) showToast(t('fastDocView.bookNotInLibrary')) })
    return true
  }
  // A pasted web address opens in a web-view tab. One that is not on the websites list
  // opens there too, and the page says it is not allowed - never a full-text search for a URL.
  const webAddress = asWebAddress(text)
  if (webAddress) {
    close()
    void loadWebsites().then(() => {
      const site = websiteForUrl(webAddress)
      pane.updateActiveTab({ route: '/web-view', title: site ? websiteName(site) : displayHost(webAddress), webUrl: webAddress })
    })
    return true
  }
  // A copied file address carries the TOC section after the file name: open the file.
  text = fileFromAddress(text) ?? text
  if (isDiskPath(text)) {
    if (looksLikeFile(text)) {
      const fileName = text.split(/[\\/]/).pop()!
      void onSelectFile({ fullPath: text, fileName } as FileSearchResult)
    } else {
      void appNavigation.openFolderPicker(text)
      close()
    }
    return true
  }
  // Core walks the catalog; a newer Enter or a closed bar makes this answer stale.
  const asked = ++catalogWalk
  const target = await resolveCatalogPath(text)
  if (asked !== catalogWalk || searchQuery.value !== typed) return true
  if (!target) {
    // A copied book address with its TOC section: open the book (the section is a result row).
    const address = await parseBookAddress(text)
    if (asked !== catalogWalk || searchQuery.value !== typed) return true
    if (!address) return false
    onSelectCatalogBook(address.book.id, address.book.title)
    return true
  }
  if (target.kind === 'book') {
    onSelectCatalogBook(target.book.id, target.book.title)
  } else {
    pane.navigateToDestination('/books')
    pane.updateActiveTab({ catalogCategoryId: target.categoryId })
    close()
  }
  return true
}

/** Bumped per catalog walk and on close: a late Core answer for an older one is dropped. */
let catalogWalk = 0

function launchFullTextSearch() {
  const query = searchQuery.value.trim()
  if (!query) return
  pane.updateActiveTab({ route: '/search', title: t('stores.tabTitle.searchQuery', { query }), searchQuery: query })
  close()
}

function close() {
  catalogWalk++
  isDropdownOpen.value = false
  clearResults()
  searchQuery.value = ''
  emit('close')
}

// ── Result selection — mirrors HomePage, routed through the shell ─────────────
// A Ctrl/⌘/middle-click opens a new tab (openInNewTab); a plain click navigates
// the active tab in place. For the async cases (HebrewBook, File) the target tab
// id is captured up front and patched by id, because the awaited work can change
// which tab is active.
function onSelectCatalogBook(bookId: number, bookTitle: string, openInNewTab = false) {
  pane.openOrUpdateActiveTab({ route: '/book-view', title: bookTitle, bookId }, openInNewTab)
  close()
}

function onSelectCatalogToc(item: TocFsItem, openInNewTab = false) {
  pane.openOrUpdateActiveTab({
    route: '/book-view',
    title: item.book.title,
    bookId: item.book.id,
    openTocEntryId: item.tocEntryId,
    openTocLineIndex: item.tocLineIndex ?? undefined,
  }, openInNewTab)
  close()
}

function onSelectHebrewBook(book: HebrewBook, openInNewTab = false) {
  hebrewBooksHistoryStore.trackAccess(book)
  // Download lifecycle is tab-id-driven — for a Ctrl/⌘-click open a fresh
  // placeholder tab and target its id.
  const tabId = openInNewTab
    ? pane.openTab({ route: '/pdf-view', title: book.title }).id
    : pane.activeTabId.value
  localFileStore.startHbDownload(book.title, tabId, String(book.id))
  triggerHbDownload(
    String(book.id),
    book.title,
    tabId,
    settingsStore.hebrewBooksLocalFolder || undefined,
    navigator.onLine,
  ).catch(logged('AddressBar: onSelectHebrewBook'))
  close()
}

async function onSelectFile(item: FileSearchResult, openInNewTab = false) {
  // Dev opens local files too now (openLocalFile → service capability + /khs-file proxy).
  const { fullPath, fileName } = item
  const extension = fileName.substring(fileName.lastIndexOf('.')).toLowerCase()
  const dotIndex = fileName.lastIndexOf('.')
  const titleWithoutExtension = dotIndex > 0 ? fileName.substring(0, dotIndex) : fileName

  const isHtmlLike = extension === '.htm' || extension === '.html'
  const route = opensInFastDocView(fullPath)
    ? '/fast-doc-view'
    : isHtmlLike ? '/html-view' : '/pdf-view'

  // The addin name is known synchronously, so the placeholder tab gets it too —
  // otherwise a Ctrl/⌘-clicked addin reads "index" until openLocalFile returns.
  const displayTitle = item.addinName ? addinDisplayTitle(item.addinName) : (item.displayName || titleWithoutExtension)

  // Capture the target tab id up front (a new tab for Ctrl/⌘-click, else the
  // active tab) and patch it by id — openLocalFile awaits, and the active tab
  // may change during that await.
  const targetTabId = openInNewTab
    ? pane.openTab({ route, title: displayTitle }).id
    : pane.activeTabId.value

  if (route === '/fast-doc-view') {
    tabStore.updateTab(targetTabId, {
      route,
      title: displayTitle,
      localFileName: fileName,
      localFilePath: fullPath,
      localFileVirtualUrl: undefined,
      isOtzariaAddin: false,
    })
    close()
    return
  }

  const restored = await openLocalFile(fullPath)
  if (!restored?.url) { close(); return }
  // Route by what is actually served (dev Word docs may render to HTML via the fallback).
  const servedRoute =
    restored.kind === 'html' ? '/html-view' : restored.kind === 'pdf' ? '/pdf-view' : route

  // An Otzaria addin is presented by its addin name, and the tab is flagged so
  // HtmlViewPage activates the addin bridge — same as the file-search page.
  // isOtzariaAddin is written unconditionally (updateTab merges, so omitting the
  // key would leave a previous addin's `true` on this tab) and gated on the
  // served route, since only /html-view ever reads it.
  tabStore.updateTab(targetTabId, {
    route: servedRoute as '/html-view' | '/pdf-view',
    title: displayTitle,
    localFileName: fileName,
    localFilePath: fullPath,
    localFileVirtualUrl: restored.url,
    isOtzariaAddin: !!item.addinName && servedRoute === '/html-view',
  })
  close()
}

// Focus the field as soon as it mounts (search mode was just entered) and open
// the dropdown right away — with an empty query it shows the tab list.
nextTick(() => {
  inputRef.value?.focus()
  inputRef.value?.select()
  computeAnchor()
  isDropdownOpen.value = true
})
</script>

<template>
  <div ref="rootRef" class="address-bar-slot">
  <div
    ref="wrapperRef"
    class="address-bar"
    :class="{ 'is-merged': isPanelVisible && isPanelMerged, 'is-expanded': isNarrowShell }"
    :style="isNarrowShell ? { top: fieldTop + 'px', height: fieldHeight + 'px', left: fieldLeft + 'px', right: fieldRight + 'px' } : undefined"
    @click.stop="inputRef?.focus()"
  >
    <input
      ref="inputRef"
      v-model="searchQuery"
      class="address-bar__field"
      type="search"
      :dir="searchQuery ? 'auto' : undefined"
      :placeholder="placeholder"
      autocomplete="off"
      @focus="onFocus"
      @input="onInput"
      @keydown="onKeydown"
    />
    <InputSpinner v-if="isLoading && searchQuery.trim()" />
    <button
      v-if="searchQuery.trim() || isNarrowShell"
      class="address-bar__button"
      tabindex="-1"
      :title="t('layout.searchContent')"
      @click.stop="launchFullTextSearch()"
    >
      <IconSearch20Regular />
    </button>
    <!-- Expanded over the title-bar buttons, the bar needs its own way out. -->
    <button
      v-if="isNarrowShell"
      class="address-bar__button"
      tabindex="-1"
      :title="t('components.close')"
      @click.stop="close()"
    >
      <IconDismiss20Regular />
    </button>
    <GlobalSearchDropdown
      v-if="isPanelVisible"
      ref="dropdownRef"
      :merge-with-anchor="isPanelMerged"
      :total="searchTotal"
      :row-at="rowAt"
      :ensure-rows="ensureRows"
      :list-version="listVersion"
      :website-results="websiteMatches"
      :is-loading="isLoading"
      :anchor-top="anchorTop"
      :anchor-left="anchorLeft"
      :anchor-right="anchorRight"
      :max-height="maxHeight"
      :tabs="dropdownTabs"
      :active-tab-id="pane.activeTabId.value"
      :remove-location-title="removeLocationTitle"
      :clear-all-locations-title="clearAllLocationsTitle"
      @select-catalog-book="onSelectCatalogBook"
      @select-catalog-toc="onSelectCatalogToc"
      @select-hebrew-book="onSelectHebrewBook"
      @select-file="onSelectFile"
      @select-website="onSelectWebsite"
      @select-tab="onSelectLocation"
      @forget-tab="onForgetLocation"
      @clear-all-tabs="onClearAllLocations"
      @pick-segments="setSegmentMask"
    />
  </div>
  </div>
</template>

<style scoped>
.address-bar-slot {
  display: flex;
  min-width: 0;
  height: 24px;
}
/* Narrow shell: the field leaves its slot and spans the shell (see isNarrowShell). */
.address-bar.is-expanded {
  position: fixed;
  width: auto;
  z-index: 1000;
}
/* Solid: --hover-bg is translucent, so mixing it into --bg-secondary left the field
   half see-through over the page. Tint layered over an opaque base instead. */
.address-bar.is-expanded,
.address-bar.is-expanded:focus-within {
  background:
    linear-gradient(color-mix(in srgb, var(--hover-bg) 55%, transparent), color-mix(in srgb, var(--hover-bg) 55%, transparent)),
    var(--bg-secondary);
}
/* Windows Explorer address-bar look: a flat, near-rectangular field that fills
   the title area and blends into the title-bar chrome (--bg-secondary) with a
   subtle frame — not a stand-out filled search pill. On focus only the BOTTOM
   border lights up in the accent color (an underline), matching .bar-title's
   resting geometry so entering search mode causes no visual jump. Trailing icon
   button = search when there's a query, dismiss when empty. */
.address-bar {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  height: 24px;
  padding: 0 2px 0 6px;
  background: color-mix(in srgb, var(--hover-bg) 55%, transparent);
  border: 1px solid transparent;
  border-radius: 6px;
  cursor: text;
}
.address-bar:focus-within,
.address-bar.is-merged {
  background: color-mix(in srgb, var(--hover-bg) 55%, transparent);
  border-color: var(--border-color);
}

/* ── Merged with the dropdown (browser-omnibox seam) ──────────────────────────
   While the panel is attached below AND is exactly as wide as the field
   (isPanelMerged), the field stops being a self-contained box and becomes the
   top of one continuous slab. On a narrow shell the panel spans the whole shell
   instead, so none of this applies and the base rules above keep the field a
   closed, bordered box with the panel floating below it.

   Everything here removes a seam:
   - The bottom border AND the accent underline from :focus-within go. That
     underline is the single most visible seam — it would draw a bright accent
     line straight through the middle of the merged surface.
   - The bottom corners square off to meet the panel's square top ones.
   - The background becomes flat --bg-secondary, the panel's exact surface
     colour. The resting/focused states wash --text-primary over the title bar
     to lift the field off the chrome, which is right for a standalone field but
     is precisely what made the field read LIGHTER than the panel below it.

   Placed after :focus-within so it wins on equal specificity — the panel is only
   ever visible while the field holds focus, so that rule is always in play. */
.address-bar.is-merged {
  background: var(--bg-secondary);
  border-bottom: none;
  border-end-end-radius: 0;
  border-end-start-radius: 0;
  box-shadow: none;
}
.address-bar__field {
  flex: 1;
  min-width: 0;
  height: 100%;
  background: none;
  border: none;
  outline: none;
  font-size: 13px;
  color: var(--text-primary);
  /* Explorer draws no rounded search affordance inside the box */
  padding: 0;
}
.address-bar__field::placeholder {
  color: var(--text-secondary);
  opacity: 0.7;
}
.address-bar__field::-webkit-search-cancel-button {
  filter: grayscale(1) opacity(0.4);
}
.address-bar__button {
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border-radius: 3px;
  color: var(--text-secondary);
}
.address-bar__button svg {
  width: 16px;
  height: 16px;
}
.address-bar__button:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
</style>
