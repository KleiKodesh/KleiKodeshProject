<script setup lang="ts">
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { ref, computed, watch } from 'vue'
import { catalogBookTitle } from '@/stores/catalogBookTitle'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import {
  IconLibrary20Filled,
  IconBookOpen20Filled,
  IconDismiss20Regular,
  IconDelete20Regular,
} from '@iconify-prerendered/vue-fluent'
import {
  documentIcon,
  iconKeyForRoute,
  iconKeyForFileName,
  type DocumentIconKey,
} from '@/utils/documentIcons'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import { useSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import { wantsNewTab, withNewTabHint } from '@/composables/useOpenInNewTab'
import type {
  CatalogSearchResult,
  HebrewBooksSearchResult,
  FileSearchResult,
  SearchSourcePriority,
} from './useGlobalSearch'
import type { TocFsItem } from '@/features/book-catalog/useBookCatalogSearch'
import type { HebrewBook } from '@/features/hebrewbooks/hebrewBooksCatalog'
import FilterPills from '@/components/FilterPills.vue'
import type { AppNavItem } from '@/layout/appNavItems'
import { useI18n } from 'vue-i18n'
import { useCatalogShelves } from '@/features/book-catalog/useCatalogShelves'
import type { NavLocation } from '@/stores/navLocation'
import WebsiteFavicon from '@/features/websites/WebsiteFavicon.vue'
import { displayHost, websiteName, type Website } from '@/features/websites/websitesList'

const props = defineProps<{
  catalogResults: CatalogSearchResult[]
  /**
   * TOC heuristics results — from the zero-results fallback (books empty) or
   * the additive keyword trigger (shown below the book results).
   */
  catalogTocResults: TocFsItem[]
  hebrewBooksResults: HebrewBooksSearchResult[]
  fileResults: FileSearchResult[]
  /** Websites matching the query (matchWebsites): shown first, only when there are any. */
  websiteResults?: Website[]
  /** App pages whose name matches the query (home search): shown first, only when passed. */
  pageResults?: AppNavItem[]
  sourcePriority: SearchSourcePriority
  isLoadingCatalogToc: boolean
  isLoadingHebrewBooks: boolean
  isLoadingFiles: boolean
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
}>()

const dropdownRef = ref<HTMLElement | null>(null)

// Shelf pills under the catalog header (as on the catalog page): narrow the catalog
// section to some top-level shelves. Optional: only when the parent binds the model.
const catalogCategoryIds = defineModel<number[]>('catalogCategoryIds')
const catalogShelves = useCatalogShelves()
const { t } = useI18n()

// ONE pill strip picks what the results show: websites and add-ins (one pill), computer files and
// HebrewBooks, then the catalog's top-level shelves. Nothing picked = everything. A shelf
// narrows the catalog (in the index); picking only other pills hides the catalog, picking
// only shelves hides the rest.
type PillSource = 'websitesAddins' | 'files' | 'hebrewbooks'
const selectedSourceKeys = ref<string[]>([])
const sourcePills = computed(() => {
  const pills: { key: PillSource; label: string }[] = []
  pills.push(
    // One pill for both, as the app's own "websites and add-ins" page.
    { key: 'websitesAddins', label: t('layout.nav.globe.label') },
    { key: 'files', label: t('globalSearch.files') },
    { key: 'hebrewbooks', label: t('globalSearch.hebrewBooks') },
  )
  return pills
})
const isSourceKey = (k: string) => sourcePills.value.some((p) => p.key === k)
const pillItems = computed(() => [
  ...sourcePills.value,
  ...(catalogCategoryIds.value !== undefined ? catalogShelves.value : []),
])
const selectedPillKeys = computed({
  get: () => [...selectedSourceKeys.value, ...(catalogCategoryIds.value ?? []).map(String)],
  set: (keys: string[]) => {
    selectedSourceKeys.value = keys.filter(isSourceKey)
    if (catalogCategoryIds.value !== undefined) catalogCategoryIds.value = keys.filter((k) => !isSourceKey(k)).map(Number)
  },
})
function isShown(source: SearchSourcePriority | PillSource): boolean {
  if (!selectedPillKeys.value.length) return true
  if (source === 'catalog') return (catalogCategoryIds.value ?? []).length > 0
  return selectedSourceKeys.value.includes(source)
}
// Pages have no pill: they show only while nothing is picked.
const visiblePageResults = computed(() => (selectedPillKeys.value.length ? [] : props.pageResults ?? []))
const visibleWebsiteResults = computed(() => (isShown('websitesAddins') ? props.websiteResults ?? [] : []))
// Only with a search on screen (results, a pending source, or a pick that emptied them).
const showPills = computed(
  () =>
    selectedPillKeys.value.length > 0 ||
    props.catalogResults.length + props.catalogTocResults.length + props.hebrewBooksResults.length + props.fileResults.length > 0 ||
    (props.pageResults?.length ?? 0) + (props.websiteResults?.length ?? 0) > 0 ||
    props.isLoadingCatalogToc || props.isLoadingHebrewBooks || props.isLoadingFiles,
)

// Positioning: pin left+right to the anchor so the dropdown spans exactly the
// anchor width.
const dropdownStyle = computed(() => ({
  top: props.anchorTop + 'px',
  left: props.anchorLeft + 'px',
  right: props.anchorRight + 'px',
  '--dropdown-max-height': props.maxHeight + 'px',
}))

// The three sections in priority order. The prioritized source comes first;
// the other two follow in their natural default order — local file results
// rank above HebrewBooks, which is the remote/last-resort source.
const sectionOrder = computed<SearchSourcePriority[]>(() => {
  const priority = props.sourcePriority
  const all: SearchSourcePriority[] = ['catalog', 'files', 'hebrewbooks']
  return [priority, ...all.filter((source) => source !== priority)]
})

// Shown in place of an endless spinner: "building the index (n%)" or why it is unavailable.
const { statusText: catalogIndexStatusText, isUnavailable: isCatalogIndexUnavailable } = useSearchIndexStatus('catalogToc')
const { statusText: fileIndexStatusText, isUnavailable: isFileIndexUnavailable } = useSearchIndexStatus('localFiles')

const visibleCatalogResults = computed(() => (isShown('catalog') ? props.catalogResults : []))
const visibleCatalogTocResults = computed(() => (isShown('catalog') ? props.catalogTocResults : []))
const visibleHebrewBooksResults = computed(() => (isShown('hebrewbooks') ? props.hebrewBooksResults : []))
// Add-ins come from the file search too; the websites-and-add-ins pill picks them.
const visibleFileResults = computed(() => props.fileResults.filter((f) => isShown(f.addinName ? 'websitesAddins' : 'files')))

// Torat Emet recents show their Hebrew title (Core, one batch; display only).
watch(
  () => props.tabs,
  (tabs) => { void useLocalPathDisplayStore().request((tabs ?? []).map((t) => ({ path: t.localFilePath, isFolder: false }))) },
  { immediate: true },
)

const allItems = computed(() => {
  const items: Array<
    | { kind: 'tab'; id: string }
    | { kind: 'catalog'; bookId: number; title: string }
    | { kind: 'catalogToc'; item: TocFsItem }
    | { kind: 'hebrewBooks'; book: HebrewBook }
    | { kind: 'file'; item: FileSearchResult }
    | { kind: 'website'; site: Website }
    | { kind: 'page'; label: string }
  > = []
  for (const tab of props.tabs ?? []) {
    items.push({ kind: 'tab', id: tab.id })
  }
  for (const page of visiblePageResults.value) {
    items.push({ kind: 'page', label: page.label })
  }
  for (const site of visibleWebsiteResults.value) {
    items.push({ kind: 'website', site })
  }
  for (const source of sectionOrder.value) {
    if (source === 'catalog') {
      for (const item of visibleCatalogResults.value) {
        items.push({ kind: 'catalog', bookId: item.book.id, title: item.book.title })
      }
      for (const item of visibleCatalogTocResults.value) {
        items.push({ kind: 'catalogToc', item })
      }
    } else if (source === 'hebrewbooks') {
      for (const item of visibleHebrewBooksResults.value) {
        items.push({ kind: 'hebrewBooks', book: item.book })
      }
    } else {
      for (const item of visibleFileResults.value) {
        items.push({ kind: 'file', item })
      }
    }
  }
  return items
})

function activateItem(index: number, openInNewTab = false) {
  const item = allItems.value[index]
  if (!item) return
  if (item.kind === 'tab') emit('selectTab', item.id, openInNewTab)
  else if (item.kind === 'catalog') emit('selectCatalogBook', item.bookId, item.title, openInNewTab)
  else if (item.kind === 'catalogToc') emit('selectCatalogToc', item.item, openInNewTab)
  else if (item.kind === 'hebrewBooks') emit('selectHebrewBook', item.book, openInNewTab)
  else if (item.kind === 'website') emit('selectWebsite', item.site, openInNewTab)
  else if (item.kind === 'page') emit('selectPage', item.label)
  else emit('selectFile', item.item, openInNewTab)
}

// Combobox model: focus stays in the parent's input; the parent forwards its
// keydown events here and this component moves the highlight through allItems.
const { activeIndex, onKeydown: onSearchInputKeydown } = useInputListNavigation({
  getCount: () => allItems.value.length,
  onActivate: activateItem,
  containerElement: dropdownRef,
})

// Any change to the flattened item list (typing, async sources landing) makes
// the old index point at a different row — drop the highlight.
watch(allItems, () => {
  activeIndex.value = -1
})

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

function getTabIcon(route: string): FileIconInfo {
  return iconInfo(iconKeyForRoute(route))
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
      <!-- ── Recents (address-bar mode: empty query / no results) ──
           Locations the reader has been, most recent first. Selecting one navigates
           the CURRENT tab (Ctrl/middle-click opens a new one), like any address-bar
           row. Headerless — it is the only list here, so a header would cost a row. -->
      <template v-if="tabs && tabs.length > 0">
        <!-- Clear-all row — only shown when a tooltip is supplied, so callers
             that don't support bulk-clear simply omit the prop. -->
        <div v-if="clearAllLocationsTitle" class="global-search-dropdown__recents-header ui-chrome">
          <span class="global-search-dropdown__recents-label">{{ $t('globalSearch.history') }}</span>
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
            'is-focused': activeIndex === allItems.findIndex((i) => i.kind === 'tab' && i.id === tab.id),
          }"
          data-nav-item
          :title="withNewTabHint(tab.tocPath ? `${catalogBookTitle(tab)} · ${tab.tocPath}` : catalogBookTitle(tab))"
          @click="emit('selectTab', tab.id, wantsNewTab($event))"
          @auxclick.middle="emit('selectTab', tab.id, wantsNewTab($event))"
        >
          <component
            :is="getTabIcon(tab.route).component"
            class="global-search-dropdown__item-icon"
            :style="getTabIcon(tab.route).color ? { color: getTabIcon(tab.route).color } : undefined"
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
          :class="{ 'is-focused': activeIndex === allItems.findIndex((i) => i.kind === 'page' && i.label === page.label) }"
          data-nav-item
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
          :class="{ 'is-focused': activeIndex === allItems.findIndex((i) => i.kind === 'website' && i.site.id === site.id) }"
          data-nav-item
          :title="withNewTabHint(site.url)"
          @click="emit('selectWebsite', site, wantsNewTab($event))"
          @auxclick.middle="emit('selectWebsite', site, wantsNewTab($event))"
        >
          <WebsiteFavicon :url="site.url" :size="20" class="global-search-dropdown__item-icon" />
          <span class="global-search-dropdown__item-title">{{ websiteName(site) }}</span>
          <span class="global-search-dropdown__item-path">{{ displayHost(site.url) }}</span>
        </div>
      </template>

      <template v-for="source in sectionOrder" :key="source">

        <!-- ── Book catalog section ── -->
        <template v-if="source === 'catalog' && isShown('catalog')">
          <div
            v-if="catalogIndexStatusText && (isLoadingCatalogToc || isCatalogIndexUnavailable)"
            class="global-search-dropdown__index-status ui-chrome"
            :class="{ 'is-error': isCatalogIndexUnavailable }"
          >
            {{ catalogIndexStatusText }}
          </div>
          <div
            v-for="item in visibleCatalogResults"
            :key="item.book.id"
            role="option"
            class="global-search-dropdown__item"
            :class="{ 'is-focused': activeIndex === allItems.findIndex((i) => i.kind === 'catalog' && i.bookId === item.book.id) }"
            data-nav-item
            :title="withNewTabHint(item.book.parentPath ? `${item.book.title}\n${item.book.parentPath}` : item.book.title)"
            @click="emit('selectCatalogBook', item.book.id, item.book.title, wantsNewTab($event))"
            @auxclick.middle="emit('selectCatalogBook', item.book.id, item.book.title, wantsNewTab($event))"
          >
            <IconLibrary20Filled class="global-search-dropdown__item-icon global-search-dropdown__item-icon--catalog" />
            <span class="global-search-dropdown__item-title">{{ item.book.title }}</span>
            <span v-if="item.book.parentPath" class="global-search-dropdown__item-path">
              {{ item.book.parentPath }}
            </span>
          </div>
          <!-- TOC heuristics fallback results (only present when no title matched) -->
          <div
            v-for="item in visibleCatalogTocResults"
            :key="item.uid"
            role="option"
            class="global-search-dropdown__item"
            :class="{ 'is-focused': activeIndex === allItems.findIndex((i) => i.kind === 'catalogToc' && i.item.uid === item.uid) }"
            data-nav-item
            :title="withNewTabHint(`${item.book.title} / ${item.tocPath}`)"
            @click="emit('selectCatalogToc', item, wantsNewTab($event))"
            @auxclick.middle="emit('selectCatalogToc', item, wantsNewTab($event))"
          >
            <IconLibrary20Filled class="global-search-dropdown__item-icon global-search-dropdown__item-icon--catalog" />
            <span class="global-search-dropdown__item-title">{{ item.book.title }} / {{ item.tocPath }}</span>
            <span v-if="item.book.parentPath" class="global-search-dropdown__item-path">
              {{ item.book.parentPath }}
            </span>
          </div>
        </template>

        <!-- ── HebrewBooks section ── -->
        <template v-if="source === 'hebrewbooks' && isShown('hebrewbooks')">
          <div
            v-for="item in visibleHebrewBooksResults"
            :key="item.book.id"
            role="option"
            class="global-search-dropdown__item"
            :class="{ 'is-focused': activeIndex === allItems.findIndex((i) => i.kind === 'hebrewBooks' && i.book.id === item.book.id) }"
            data-nav-item
            :title="withNewTabHint(item.book.author ? `${item.book.title}\n${item.book.author}` : item.book.title)"
            @click="emit('selectHebrewBook', item.book, wantsNewTab($event))"
            @auxclick.middle="emit('selectHebrewBook', item.book, wantsNewTab($event))"
          >
            <IconBookOpen20Filled class="global-search-dropdown__item-icon global-search-dropdown__item-icon--hebrewbooks" />
            <span class="global-search-dropdown__item-title">{{ item.book.title }}</span>
            <span v-if="item.book.author" class="global-search-dropdown__item-path">
              {{ item.book.author }}
            </span>
            <span v-if="item.book.printingYear" class="global-search-dropdown__item-path">
              ({{ item.book.printingYear }})
            </span>
          </div>
        </template>

        <!-- ── File search section ── -->
        <template v-if="source === 'files' && isShown('files')">
          <div
            v-if="fileIndexStatusText && (isLoadingFiles || isFileIndexUnavailable)"
            class="global-search-dropdown__index-status ui-chrome"
            :class="{ 'is-error': isFileIndexUnavailable }"
          >
            {{ fileIndexStatusText }}
          </div>
          <div
            v-for="item in visibleFileResults"
            :key="item.fullPath"
            role="option"
            class="global-search-dropdown__item"
            :class="{ 'is-focused': activeIndex === allItems.findIndex((i) => i.kind === 'file' && i.item.fullPath === item.fullPath) }"
            data-nav-item
            :title="withNewTabHint(`${item.addinName || item.displayName || item.fileName}\n${item.displayPath || item.fullPath}`)"
            @click="emit('selectFile', item, wantsNewTab($event))"
            @auxclick.middle="emit('selectFile', item, wantsNewTab($event))"
          >
            <component
              :is="getFileIcon(item).component"
              class="global-search-dropdown__item-icon"
              :style="{ color: getFileIcon(item).color }"
            />
            <span class="global-search-dropdown__item-title">{{ item.addinName || item.displayName || item.fileName }}</span>
            <span class="global-search-dropdown__item-path">{{ item.displayPath || item.fullPath }}</span>
          </div>
        </template>

      </template>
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
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
  /* Above the book-view search bar (9999), which is anchored inside the pane:
     the address bar overlays the title bar, so its dropdown covers the pane. */
  z-index: 10000;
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
  /* Stays at the top while the results scroll under it. */
  position: sticky;
  top: 0;
  z-index: 2;
  padding: 4px 12px;
  background: var(--bg-secondary);
}
.global-search-dropdown__section-header {
  /* Sticks to the top of the dropdown's own scroll box while its rows pass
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

.global-search-dropdown__index-status {
  padding: 4px 12px;
  font-size: 12px;
  color: var(--text-secondary);
}

.global-search-dropdown__index-status.is-error {
  color: var(--status-danger);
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
  color: #d94f1e;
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
