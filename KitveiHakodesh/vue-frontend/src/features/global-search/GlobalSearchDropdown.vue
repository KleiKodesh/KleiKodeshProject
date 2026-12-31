<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ref, computed, watch } from 'vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import type { WindowedScrollerApi } from 'vue-windowed-scroller'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import { summaryBook } from '@/stores/bookSummaries'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import {
  IconDismiss20Regular,
  IconDelete20Regular,
} from '@iconify-prerendered/vue-fluent'
import IconHebrewBooks from '@/components/IconHebrewBooks.vue'
import BookGlyph from '@/components/BookGlyph.vue'
import {
  documentIcon,
  iconKeyForEntry,
  iconKeyForFileName,
  type DocumentIconKey,
} from '@/utils/documentIcons'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import { useSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import { wantsNewTab, withNewTabHint } from '@/composables/useOpenInNewTab'
import type {
  FileSearchResult,
  SearchRow,
} from './useGlobalSearch'
import type { TocFsItem } from '@/features/book-catalog/useBookCatalogSearch'
import type { HebrewBook } from '@/features/hebrewbooks/hebrewBooksCatalog'
import FilterPills, { type FilterPillItem } from '@/components/FilterPills.vue'
import type { SearchIndexStatus } from '@/composables/useSearchIndexStatus'
import type { AppNavItem } from '@/layout/appNavItems'
import { useI18n } from 'vue-i18n'
import type { NavLocation } from '@/stores/navLocation'
import WebsiteFavicon from '@/features/websites/WebsiteFavicon.vue'
import { displayHost, websiteName, type Website } from '@/features/websites/websitesList'

const props = defineProps<{
  /** The search list's row count (every row of every shown segment; rows are read by range, never held whole). */
  total: number
  /** The row at an index, when it has been read (useGlobalSearch.rowAt). */
  rowAt: (index: number) => SearchRow | null
  /** The scroller's row source (useGlobalSearch.ensureRows). */
  ensureRows: (start: number, end: number) => Promise<void>
  /** Changes when a different list replaces the shown one: the scroller starts again at the top. */
  listVersion: number
  /** Websites matching the query (matchWebsites): shown first, only when there are any. */
  websiteResults?: Website[]
  /** App pages whose name matches the query (home search): shown first, only when passed. */
  pageResults?: AppNavItem[]
  /** A search is in flight (one call answers every source). */
  isLoading: boolean
  // Position and size passed from parent via getBoundingClientRect. The
  // dropdown spans exactly the anchor width (left+right pinned) — the parent
  // decides what to anchor to (the input, or the whole shell on narrow panes).
  anchorTop: number
  anchorLeft: number
  anchorRight: number
  maxHeight: number
  /**
   * Optional recents list (address-bar mode) — LOCATIONS the reader has visited,
   * most recent first. Not tabs: selecting one navigates the current tab, and
   * nothing here reflects which tabs are open. The parent passes them only when it
   * wants them shown (empty query / no search results), so in practice the dropdown
   * shows either recents or results, not both.
   */
  tabs?: NavLocation[]
  activeTabId?: string
  /** Tooltip for each row's dismiss button. Parent supplies it so the text can
   *  reflect which keyboard shortcut applies in the current environment. */
  removeLocationTitle?: string
  /** Tooltip for the "clear all" button at the top of the recents list. Same
   *  reasoning as removeLocationTitle. */
  clearAllLocationsTitle?: string
  /**
   * Merge the panel into its anchor instead of floating below it (address-bar
   * mode, like a browser omnibox): the top corners square off and the top border
   * is dropped, so the field and the panel read as one surface. The parent has to
   * cooperate by anchoring at the field's bottom edge with no gap and squaring
   * its own bottom corners — see AddressBar's `is-merged`.
   */
  mergeWithAnchor?: boolean
}>()

const emit = defineEmits<{
  selectCatalogBook: [bookId: number, bookTitle: string, openInNewTab: boolean]
  selectCatalogToc: [item: TocFsItem, openInNewTab: boolean]
  selectHebrewBook: [book: HebrewBook, openInNewTab: boolean]
  selectFile: [item: FileSearchResult, openInNewTab: boolean]
  selectWebsite: [site: Website, openInNewTab: boolean]
  /** An app page, by its routing label (useAppNavigation). */
  selectPage: [label: string]
  selectTab: [id: string, openInNewTab: boolean]
  forgetTab: [id: string]
  clearAllTabs: []
  /** The pills picked other segments: bit n = segment n (0 catalog, 1 HebrewBooks, 2 files, 3 add-ins), 0 = all. */
  pickSegments: [mask: number]
}>()

const dropdownRef = ref<HTMLElement | null>(null)
const scroller = ref<WindowedScrollerApi | null>(null)

const { t } = useI18n()

// ONE pill strip picks which sources the results show: the catalog, computer files,
// HebrewBooks, websites and add-ins (one pill, as the app's own page). Nothing picked = all.
type PillSource = 'catalog' | 'files' | 'hebrewbooks' | 'websitesAddins'

// An index that is not ready (building, or failed) cannot answer yet: its results are missing
// from the list, so a placeholder pill at the end of the strip says which source and why.
// Not shown inside the list - a row there would move the results under the reader's eyes.
const { status: catalogIndexStatus } = useSearchIndexStatus('catalogToc')
const { status: fileIndexStatus } = useSearchIndexStatus('localFiles')
function notReadyPill(key: string, name: string, status: SearchIndexStatus): FilterPillItem | null {
  if (status.kind === 'ready') return null
  if (status.kind === 'building') {
    const progress = status.progressPercent === null ? '' : ` (${Math.round(status.progressPercent)}%)`
    return { key, label: t('globalSearch.pillBuilding', { name, progress }), placeholder: true }
  }
  return { key, label: t('globalSearch.pillUnavailable', { name }), placeholder: true, danger: true }
}
const pillItems = computed((): FilterPillItem[] => [
  { key: 'catalog', label: t('globalSearch.catalog') },
  { key: 'files', label: t('globalSearch.files') },
  { key: 'hebrewbooks', label: t('globalSearch.hebrewBooks') },
  { key: 'websitesAddins', label: t('layout.nav.websites.label') },
  ...[
    notReadyPill('notReady-catalog', t('globalSearch.catalog'), catalogIndexStatus.value),
    notReadyPill('notReady-files', t('globalSearch.files'), fileIndexStatus.value),
  ].filter((pill): pill is FilterPillItem => pill !== null),
])
const selectedPillKeys = ref<string[]>([])
function isShown(source: PillSource): boolean {
  return !selectedPillKeys.value.length || selectedPillKeys.value.includes(source)
}

// The pills pick segments of the service's list: catalog = bit 0, HebrewBooks = 1, files = 2,
// the websites-and-add-ins pill = add-ins (3; the websites themselves are shown here, locally).
const PILL_SEGMENT_BIT: Record<PillSource, number> = { catalog: 1, hebrewbooks: 2, files: 4, websitesAddins: 8 }
watch(selectedPillKeys, (keys) => {
  let mask = 0
  for (const key of keys) mask |= PILL_SEGMENT_BIT[key as PillSource] ?? 0
  emit('pickSegments', mask)
})

// Pages have no pill: they show only while nothing is picked.
const visiblePageResults = computed(() => (selectedPillKeys.value.length ? [] : props.pageResults ?? []))
const visibleWebsiteResults = computed(() => (isShown('websitesAddins') ? props.websiteResults ?? [] : []))
// Only once search results arrive (or a pick that emptied them, so it can be undone).
// The instant website/page rows and a not-ready index do not count: those showed the
// pills on the first letter, before any result, and under the history list.
const showPills = computed(() => selectedPillKeys.value.length > 0 || props.total > 0)

// Positioning: pin left+right to the anchor so the dropdown spans exactly the
// anchor width.
const dropdownStyle = computed(() => ({
  top: props.anchorTop + 'px',
  left: props.anchorLeft + 'px',
  right: props.anchorRight + 'px',
  '--dropdown-max-height': props.maxHeight + 'px',
  '--list-rows': props.total,
}))

// Torat Emet recents show their Hebrew title (Core, one batch; display only).
watch(
  () => props.tabs,
  (tabs) => { void useLocalPathDisplayStore().request((tabs ?? []).map((t) => ({ path: t.localFilePath, isFolder: false }))) },
  { immediate: true },
)

// The rows above the search list: recents, pages, websites. Few and always whole; the search
// list below them is windowed and has as many rows as the search found.
type HeadItem =
  | { kind: 'tab'; id: string }
  | { kind: 'website'; site: Website }
  | { kind: 'page'; label: string }
const headItems = computed(() => {
  const items: HeadItem[] = []
  for (const tab of props.tabs ?? []) items.push({ kind: 'tab', id: tab.id })
  for (const page of visiblePageResults.value) items.push({ kind: 'page', label: page.label })
  for (const site of visibleWebsiteResults.value) items.push({ kind: 'website', site })
  return items
})

const itemCount = () => headItems.value.length + props.total

function activateItem(index: number, openInNewTab = false) {
  const head = headItems.value
  if (index < head.length) {
    const item = head[index]!
    if (item.kind === 'tab') emit('selectTab', item.id, openInNewTab)
    else if (item.kind === 'website') emit('selectWebsite', item.site, openInNewTab)
    else emit('selectPage', item.label)
    return
  }
  const row = props.rowAt(index - head.length)
  if (!row) return
  if (row.kind === 'book') emit('selectCatalogBook', row.bookId, summaryBook(row.bookId).title, openInNewTab)
  else if (row.kind === 'toc') emit('selectCatalogToc', row.item, openInNewTab)
  else if (row.kind === 'hebrewbooks') emit('selectHebrewBook', row.book, openInNewTab)
  else emit('selectFile', row.file, openInNewTab)
}

// Combobox model: focus stays in the parent's input; the parent forwards its
// keydown events here and this component moves the highlight through the head rows,
// then the windowed list (whose rows mostly have no element: its scroller does the landing).
const { activeIndex, onKeydown: onSearchInputKeydown } = useInputListNavigation({
  getCount: itemCount,
  onActivate: activateItem,
  scrollIntoView: (index) => {
    const headCount = headItems.value.length
    if (index >= headCount) { scroller.value?.revealIndex(index - headCount); return }
    dropdownRef.value?.querySelectorAll<HTMLElement>('[data-head-item]')[index]?.scrollIntoView({ block: 'nearest' })
  },
})

// A different list (typing, another pill pick) or other head rows make the old index
// point at a different row — drop the highlight.
watch([() => props.listVersion, () => headItems.value.length], () => {
  activeIndex.value = -1
})

// Issue #440: when the top search row is exactly the typed address ("דף ב :" for "דף ב עמוד ב")
// and the next one is not, highlight it, so Enter opens it instead of a full-text search.
// Only the rows already shown decide: nothing waits for a source still answering.
const exactTopIndex = computed(() => {
  if (props.total === 0) return -1
  const isExact = (row: SearchRow | null) => !!row && (row.kind === 'book' || row.kind === 'toc') && !!row.exact
  if (!isExact(props.rowAt(0)) || isExact(props.rowAt(1))) return -1
  return headItems.value.length
})
watch([exactTopIndex, () => props.listVersion], ([index], [previous]) => {
  if (index >= 0) activeIndex.value = index
  else if (previous !== undefined && previous >= 0 && activeIndex.value === previous) activeIndex.value = -1
}, { flush: 'post' })

/** Is the highlighted entry the head row `match` finds, or the search row at `index`? */
const isHeadFocused = (match: (item: HeadItem) => boolean) =>
  activeIndex.value === headItems.value.findIndex(match)
const isRowFocused = (index: number) => activeIndex.value === headItems.value.length + index

defineExpose({
  onSearchInputKeydown,
  element: dropdownRef,
})

// Both of these read the ONE shared mapping in utils/documentIcons — the
// same table the home tiles use, so a document looks identical wherever it is
// listed. They used to be separate local copies that had drifted apart.
type FileIconInfo = { component: unknown; color: string }

function iconInfo(key: DocumentIconKey): FileIconInfo {
  const icon = documentIcon(key)
  return { component: icon.icon20, color: icon.color }
}

function getFileIcon(item: FileSearchResult): FileIconInfo {
  return iconInfo(iconKeyForFileName(item.fileName, !!item.addinName))
}

function getTabIcon(tab: NavLocation): FileIconInfo {
  return iconInfo(iconKeyForEntry(tab))
}
// The window this is drawn in: its menus and dialogs open there (hostWindow.ts).
const hostWindow = useHostWindow()
</script>

<template>
  <Teleport :to="hostWindow.document.body">
    <div dir="rtl"
      ref="dropdownRef"
      class="global-search-dropdown"
      :class="{ 'is-merged': mergeWithAnchor }"
      :style="dropdownStyle"
      @click.stop
    >
      <div class="global-search-dropdown__head">
        <!-- ── Recents (address-bar mode: empty query / no results) ──
             Locations the reader has been, most recent first. Selecting one navigates
             the CURRENT tab (Ctrl/middle-click opens a new one), like any address-bar
             row. Headerless — it is the only list here, so a header would cost a row. -->
        <template v-if="tabs && tabs.length > 0">
          <!-- Clear-all row — only shown when a tooltip is supplied, so callers
               that don't support bulk-clear simply omit the prop. -->
          <div v-if="clearAllLocationsTitle" class="global-search-dropdown__recents-header ui-chrome">
            <span class="global-search-dropdown__recents-label">{{ $t('globalSearch.recentItems') }}</span>
            <button
              class="global-search-dropdown__clear-all"
              :title="clearAllLocationsTitle"
              @click.stop="emit('clearAllTabs')"
            >
              <IconDelete20Regular />
            </button>
          </div>
          <div
            v-for="tab in tabs"
            :key="tab.id"
            role="option"
            class="global-search-dropdown__item"
            :class="{
              'is-focused': isHeadFocused((i) => i.kind === 'tab' && i.id === tab.id),
            }"
            data-nav-item
            data-head-item
            :title="withNewTabHint(tab.tocPath ? `${catalogBookTitle(tab)} · ${tab.tocPath}` : catalogBookTitle(tab))"
            @click="emit('selectTab', tab.id, wantsNewTab($event))"
            @auxclick.middle="emit('selectTab', tab.id, wantsNewTab($event))"
          >
            <component
              :is="getTabIcon(tab).component"
              class="global-search-dropdown__item-icon"
              :style="getTabIcon(tab).color ? { color: getTabIcon(tab).color } : undefined"
            />
            <span class="global-search-dropdown__item-title">
              {{ catalogBookTitle(tab) }}<span v-if="tab.tocPath" class="global-search-dropdown__item-toc"> · {{ tab.tocPath }}</span>
            </span>
            <!-- Forgets the location. Closes nothing: locations and tabs are
                 independent, so this is "remove from history". -->
            <button
              class="global-search-dropdown__tab-close"
              :title="removeLocationTitle ?? $t('globalSearch.removeFromList')"
              @click.stop="emit('forgetTab', tab.id)"
            >
              <IconDismiss20Regular />
            </button>
          </div>
        </template>

        <FilterPills
          v-if="showPills"
          v-model="selectedPillKeys"
          class="global-search-dropdown__source-pills"
          size="small"
          one-row
          :aria-label="$t('userSpace.rootPills')"
          :items="pillItems"
          :all-label="$t('userSpace.allRoots')"
          item-test-id="global-search-source-pill"
        />

        <!-- ── App pages: only when the query matches one's name ── -->
        <template v-if="visiblePageResults.length">
          <div class="global-search-dropdown__section-header ui-chrome">{{ $t('globalSearch.pages') }}</div>
          <div
            v-for="page in visiblePageResults"
            :key="page.label"
            role="option"
            class="global-search-dropdown__item"
            :class="{ 'is-focused': isHeadFocused((i) => i.kind === 'page' && i.label === page.label) }"
            data-nav-item
            data-head-item
            :title="page.description"
            @click="emit('selectPage', page.label)"
          >
            <component :is="page.icon" class="global-search-dropdown__item-icon" :style="{ color: page.color }" />
            <span class="global-search-dropdown__item-title">{{ page.text }}</span>
            <span class="global-search-dropdown__item-path">{{ page.description }}</span>
          </div>
        </template>

        <!-- ── Websites: only when the query matches one ── -->
        <template v-if="visibleWebsiteResults.length">
          <div class="global-search-dropdown__section-header ui-chrome">{{ $t('websites.settingsTitle') }}</div>
          <div
            v-for="site in visibleWebsiteResults"
            :key="site.id"
            role="option"
            class="global-search-dropdown__item"
            :class="{ 'is-focused': isHeadFocused((i) => i.kind === 'website' && i.site.id === site.id) }"
            data-nav-item
            data-head-item
            :title="withNewTabHint(site.url)"
            @click="emit('selectWebsite', site, wantsNewTab($event))"
            @auxclick.middle="emit('selectWebsite', site, wantsNewTab($event))"
          >
            <WebsiteFavicon :url="site.url" :size="20" class="global-search-dropdown__item-icon" />
            <span class="global-search-dropdown__item-title">{{ websiteName(site) }}</span>
            <span class="global-search-dropdown__item-path">{{ displayHost(site.url) }}</span>
          </div>
        </template>
      </div>

      <!-- ── The search list: windowed. Only the rows near the viewport exist, read from the
           service by range as the list scrolls and dropped when they scroll away. ── -->
      <div v-if="total > 0" class="global-search-dropdown__list">
        <WindowedScroller ref="scroller" :key="listVersion" :count="total" :ensure-rows="ensureRows" thin class="global-search-dropdown__windowed">
          <template #row="{ index }">
            <template v-for="row in [rowAt(index)]" :key="index">
              <div
                v-if="row && row.kind === 'book'"
                role="option"
                class="global-search-dropdown__item"
                :class="{ 'is-focused': isRowFocused(index) }"
                data-nav-item
                :title="withNewTabHint(summaryBook(row.bookId).parentPath ? `${summaryBook(row.bookId).title}\n${summaryBook(row.bookId).parentPath}` : summaryBook(row.bookId).title)"
                @click="emit('selectCatalogBook', row.bookId, summaryBook(row.bookId).title, wantsNewTab($event))"
                @auxclick.middle="emit('selectCatalogBook', row.bookId, summaryBook(row.bookId).title, wantsNewTab($event))"
              >
                <BookGlyph :book-id="row.bookId" class="global-search-dropdown__item-icon global-search-dropdown__item-icon--catalog" />
                <span class="global-search-dropdown__item-title">{{ summaryBook(row.bookId).title }}</span>
                <span v-if="summaryBook(row.bookId).parentPath" class="global-search-dropdown__item-path">
                  {{ summaryBook(row.bookId).parentPath }}
                </span>
              </div>
              <div
                v-else-if="row && row.kind === 'toc'"
                role="option"
                class="global-search-dropdown__item"
                :class="{ 'is-focused': isRowFocused(index) }"
                data-nav-item
                :title="withNewTabHint(`${row.item.book.title} / ${row.item.tocPath}`)"
                @click="emit('selectCatalogToc', row.item, wantsNewTab($event))"
                @auxclick.middle="emit('selectCatalogToc', row.item, wantsNewTab($event))"
              >
                <BookGlyph :book-id="row.item.book.id" class="global-search-dropdown__item-icon global-search-dropdown__item-icon--catalog" />
                <span class="global-search-dropdown__item-title">{{ row.item.book.title }} / {{ row.item.tocPath }}</span>
                <span v-if="row.item.book.parentPath" class="global-search-dropdown__item-path">
                  {{ row.item.book.parentPath }}
                </span>
              </div>
              <div
                v-else-if="row && row.kind === 'hebrewbooks'"
                role="option"
                class="global-search-dropdown__item"
                :class="{ 'is-focused': isRowFocused(index) }"
                data-nav-item
                :title="withNewTabHint(row.book.author ? `${row.book.title}\n${row.book.author}` : row.book.title)"
                @click="emit('selectHebrewBook', row.book, wantsNewTab($event))"
                @auxclick.middle="emit('selectHebrewBook', row.book, wantsNewTab($event))"
              >
                <IconHebrewBooks class="global-search-dropdown__item-icon global-search-dropdown__item-icon--hebrewbooks" />
                <span class="global-search-dropdown__item-title">{{ row.book.title }}</span>
                <span v-if="row.book.author" class="global-search-dropdown__item-path">
                  {{ row.book.author }}
                </span>
                <span v-if="row.book.printingYear" class="global-search-dropdown__item-path">
                  ({{ row.book.printingYear }})
                </span>
              </div>
              <div
                v-else-if="row && row.kind === 'file'"
                role="option"
                class="global-search-dropdown__item"
                :class="{ 'is-focused': isRowFocused(index) }"
                data-nav-item
                :title="withNewTabHint(`${row.file.addinName || row.file.displayName || row.file.fileName}\n${row.file.displayPath || row.file.fullPath}`)"
                @click="emit('selectFile', row.file, wantsNewTab($event))"
                @auxclick.middle="emit('selectFile', row.file, wantsNewTab($event))"
              >
                <component
                  :is="getFileIcon(row.file).component"
                  class="global-search-dropdown__item-icon"
                  :style="{ color: getFileIcon(row.file).color }"
                />
                <span class="global-search-dropdown__item-title">{{ row.file.addinName || row.file.displayName || row.file.fileName }}</span>
                <span class="global-search-dropdown__item-path">{{ row.file.displayPath || row.file.fullPath }}</span>
              </div>
              <!-- A row still being read: blank, at the row height, so the list never jumps. -->
              <div v-else class="global-search-dropdown__item" aria-hidden="true" />
            </template>
          </template>
        </WindowedScroller>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.global-search-dropdown {
  /* Height of one sticky section header. Both the header itself and the rows'
     scroll-margin read this, so the keyboard highlight can never land under a
     header that changed height. */
  --section-header-height: 24px;

  position: fixed;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 20px rgba(0, 0, 0, 0.25), 0 1px 4px rgba(0, 0, 0, 0.12);
  max-height: var(--dropdown-max-height); /* CSS, not inline: the viewport fit clears inline max-height */
  /* A column: the head (recents, pills, pages, websites) on top, the windowed list taking the rest. */
  display: flex;
  flex-direction: column;
  overflow: hidden;
  /* Above the book-view search bar (9999), which is anchored inside the pane:
     the address bar overlays the title bar, so its dropdown covers the pane. */
  z-index: 10000;
}

.global-search-dropdown__head {
  /* Never shrinks: the list asks for one row height per match (thousands), so a shrinking head
     would be squeezed to nothing and take the pills with it. Only the list gives way. */
  flex: 0 0 auto;
  overflow-y: auto;
  /* Never sideways: the pills' hidden full-width measuring row (FilterPills) is wider than the panel. */
  overflow-x: hidden;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
  /* The list keeps at least a few rows when the head is tall. */
  /* Absolute, not a percentage: the panel has only a max-height, so a % here would not resolve. */
  max-height: calc(var(--dropdown-max-height) * 0.6);
}

/* The list is as tall as its rows (one row = the title bar's height) up to what the panel has left. */
.global-search-dropdown__list {
  flex: 0 1 auto;
  min-height: 0;
  height: calc(var(--list-rows) * var(--title-bar-height));
}
.global-search-dropdown__list :deep(.global-search-dropdown__windowed) {
  height: 100%;
}

/* ── Merged (address-bar) mode ────────────────────────────────────────────────
   Continues the field rather than floating under it: square top corners, no top
   border, and no seam of any kind across the join.

   The shadow must not touch the top edge. A normal `0 Ypx Bpx` shadow blurs
   outward in ALL directions, so any blur larger than the offset spills back up
   over the field as a dark band. Clipping it: a large downward offset with the
   spread pulled in by an equal negative amount keeps the visible shadow below
   the panel while the top stays perfectly clean. */
.global-search-dropdown.is-merged {
  border-top: none;
  border-start-end-radius: 0;
  border-start-start-radius: 0;
  box-shadow: 0 24px 20px -20px rgba(0, 0, 0, 0.35);
}

.global-search-dropdown__source-pills {
  /* Stays at the top while the head scrolls under it. */
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 4px 12px;
  background: var(--bg-secondary);
}
.global-search-dropdown__section-header {
  /* Sticks to the top of the head's own scroll box while its rows pass
     under it, so the reader always knows which source they are looking at.
     The tint is composited over --bg-secondary rather than left transparent:
     a sticky header sits above scrolling rows, so it needs to be opaque. */
  position: sticky;
  top: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  gap: 6px;
  height: var(--section-header-height);
  padding: 0 12px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  background: color-mix(in srgb, var(--text-primary) 4%, var(--bg-secondary));
  border-bottom: 1px solid var(--border-color);
  user-select: none;
}

.global-search-dropdown__item {
  /* Keyboard nav scrolls rows with scrollIntoView({block:'nearest'}), which
     aligns to the padding edge and would tuck a row under the sticky header
     when arrowing UPWARDS. Reserving the header's height here pushes that
     alignment down, so the highlighted row always clears it. Costs nothing
     when arrowing down, where 'nearest' uses the bottom edge. */
  scroll-margin-top: var(--section-header-height);

  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  /* Row height matches the title bar (32px). */
  height: var(--title-bar-height);
  padding: 0 12px;
  text-align: start;
  background: transparent;
  border-bottom: 1px solid color-mix(in srgb, var(--border-color) 50%, transparent);
  cursor: pointer;
  overflow: hidden;
  box-sizing: border-box;
}

.global-search-dropdown__item:last-child {
  border-bottom: none;
}

.global-search-dropdown__item:hover,
.global-search-dropdown__item.is-focused {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}

.global-search-dropdown__item:active {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}

.global-search-dropdown__item-icon {
  flex-shrink: 0;
}

.global-search-dropdown__item-icon--catalog {
  color: #b5451b;
}

.global-search-dropdown__item-icon--hebrewbooks {
  color: #D35230; /* the HebrewBooks colour (documentIcons hbooks) */
  font-size: 17px;
}

.global-search-dropdown__item-title {
  flex: 1;
  min-width: 0;
  font-size: 13px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.global-search-dropdown__item-path {
  flex-shrink: 0;
  max-width: 40%;
  font-size: 11px;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── Open-tab rows (address-bar mode) ── */
.global-search-dropdown__item.is-active-tab {
  background: color-mix(in srgb, var(--accent-color) 10%, transparent);
}

/* A closed tab is still a tab — same row, just quieter, so the open ones read
   first. Only the icon fades; the title keeps full contrast to stay legible. */
.global-search-dropdown__item.is-closed-tab .global-search-dropdown__item-icon {
  opacity: 0.45;
}

/* TOC path after the tab title: greyed but the SAME size as the title. */
.global-search-dropdown__item-toc {
  color: var(--text-secondary);
  opacity: 0.8;
}

.global-search-dropdown__recents-header {
  display: flex;
  align-items: center;
  height: 26px;
  padding: 0 10px 0 6px;
  gap: 4px;
}

.global-search-dropdown__recents-label {
  flex: 1;
  font-size: 11px;
  color: var(--text-secondary);
}

.global-search-dropdown__clear-all {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  border-radius: 4px;
  color: var(--text-secondary);
}
.global-search-dropdown__clear-all svg {
  width: 14px;
  height: 14px;
}
.global-search-dropdown__clear-all:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}

.global-search-dropdown__tab-close {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 24px;
  height: 24px;
  border-radius: 4px;
  color: var(--text-secondary);
  visibility: hidden;
}
.global-search-dropdown__item:hover .global-search-dropdown__tab-close,
.global-search-dropdown__item.is-focused .global-search-dropdown__tab-close {
  visibility: visible;
}
.global-search-dropdown__tab-close svg {
  width: 16px;
  height: 16px;
}
.global-search-dropdown__tab-close:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 8%, transparent);
}
</style>
