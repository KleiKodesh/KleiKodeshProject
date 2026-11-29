<script setup lang="ts">
import SearchPageLayout from '@/components/SearchPageLayout.vue'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { t } from '@/i18n'
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import {
  IconSearch20Regular,
  IconArrowSort20Regular,
  IconCheckmark20Regular,
} from '@iconify-prerendered/vue-fluent'
import { storeToRefs } from 'pinia'
import TopSearchBar from '@/components/TopSearchBar.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { useSearchIndexStatus } from '@/composables/useSearchIndexStatus'
import LocalFileSearchResultsList from './LocalFileSearchResultsList.vue'
import { useLocalFileSearch } from './useLocalFileSearch'
import { addinDisplayTitle } from './otzariaAddins'
import type { LocalFileSearchSortOrder, LocalFileSearchResult } from './useLocalFileSearch'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { restoreLocalFile } from '@/webview-host/bridge'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { wantsNewTab } from '@/composables/useOpenInNewTab'

const paneNavigation = usePaneNavigation()
const tabStore = useTabStore()

// Capture this tab's id at mount time (singleton — stable for component lifetime)
const fileSearchTabId = paneNavigation.activeTabId

const searchQuery = ref('')
const settingsStore = useSettingsStore()
const { fileSearchSortOrder: sortOrder } = storeToRefs(settingsStore)

const {
  results, searching, showLoadingAnimation, indexBuilding,
  totalCount, errorMessage,
} = useLocalFileSearch(searchQuery, sortOrder)

// A cold index build takes minutes, and a plain "searching" spinner for that long
// reads as a hang. While the index is being built we say so instead, reusing the
// full-text-search overlay's wording so the two search pages read consistently.
// The shared index status carries the build progress (drives done / total) when known.
const { status: fileIndexStatus, statusText: fileIndexStatusText } = useSearchIndexStatus('localFiles')
const loadingLabel = computed(() => {
  if (fileIndexStatus.value.kind === 'building' && fileIndexStatusText.value) return fileIndexStatusText.value
  return indexBuilding.value ? t('localFileSearch.pleaseWait') : t('localFileSearch.searching')
})

const searchInputElement = ref<HTMLInputElement | null>(null)
const resultsListElement = ref<InstanceType<typeof LocalFileSearchResultsList> | null>(null)
const openingFile = ref(false)

// ── Sort dropdown ─────────────────────────────────────────────────────────────

const isSortDropdownOpen = ref(false)
const sortToggleButtonElement = ref<HTMLElement | null>(null)
const sortControlElement = ref<HTMLElement | null>(null)

const { justClosed } = useDropdownClose(
  sortControlElement,
  () => { isSortDropdownOpen.value = false },
  { toggleButton: sortToggleButtonElement },
)

function toggleSortDropdown() {
  if (justClosed.value) return
  isSortDropdownOpen.value = !isSortDropdownOpen.value
}

const SORT_OPTIONS: { value: LocalFileSearchSortOrder; label: string }[] = [
  { value: 'relevance', label: t('localFileSearch.sort.relevance') },
  { value: 'fileName',  label: t('localFileSearch.sort.fileName') },
  { value: 'fileType',  label: t('localFileSearch.sort.fileType') },
  { value: 'fullPath',  label: t('localFileSearch.sort.fullPath') },
  { value: 'date',      label: t('localFileSearch.sort.date') },
]

function selectSortOrder(value: LocalFileSearchSortOrder) {
  sortOrder.value = value
  isSortDropdownOpen.value = false
}

// ── Animated placeholder ──────────────────────────────────────────────────────
// Same typewriter treatment the full-text search bar uses, so the two search
// pages advertise their query syntax the same way.

const PLACEHOLDERS = [
  t('localFileSearch.placeholderSearch'),
  t('localFileSearch.placeholderAddins'),
]
const placeholder = ref(PLACEHOLDERS[0]!)
let phraseIdx = 0, charIdx = 0, pauseTicks = 0

const { pause: pauseTyping, resume: resumeTyping } = useIntervalFn(() => {
  if (pauseTicks > 0) { pauseTicks--; return }
  const target = PLACEHOLDERS[phraseIdx]!
  if (charIdx < target.length) {
    placeholder.value = target.slice(0, ++charIdx)
  } else {
    pauseTicks = 12
    phraseIdx = (phraseIdx + 1) % PLACEHOLDERS.length
    charIdx = 0
  }
}, 80)

watch(searchQuery, (v) => (v ? pauseTyping() : resumeTyping()))

// ── Query persistence across navigation ───────────────────────────────────────

// Restore from the tab object on mount (singleton route — mounted once)
onMounted(() => {
  const savedQuery = paneNavigation.activeTab.fileSearchQuery
  if (savedQuery) {
    searchQuery.value = savedQuery
    pauseTyping() // the watch above only fires on change, not on this initial set
  }
  nextTick(() => searchInputElement.value?.focus())
})

// The page unmounts on every switch away. Two cases:
//  • Tab SWITCH — the tab is still a file-search tab, so persist the query and
//    restore it when the user switches back.
//  • In-place NAVIGATION (opened a file in this tab) — the tab's route has
//    already changed to a viewer, so the query is stale and must be cleared, not
//    saved. Opening in a NEW tab (Ctrl+click) leaves this tab a file-search tab
//    with its query intact, which is the whole point of that path.
onBeforeUnmount(() => {
  const tab = tabStore.tabs.find((t) => t.id === fileSearchTabId)
  const stillFileSearch = tab?.route === '/file-search'
  tabStore.updateTab(fileSearchTabId, {
    fileSearchQuery: stillFileSearch ? searchQuery.value || undefined : undefined,
  })
})

// Combobox model: focus stays in the input; arrows/paging move the results
// highlight, Enter opens the highlighted file.
function onSearchKeydown(event: KeyboardEvent) {
  if (resultsListElement.value?.onSearchInputKeydown(event)) return
  // An Enter the list did not consume (nothing highlighted) opens a lone result,
  // like the catalog's single-result shortcut.
  if (event.code === 'Enter' && results.value.length === 1) {
    event.preventDefault()
    void onOpenFile(results.value[0]!, wantsNewTab(event))
  }
}

// No isHosted guard: it is TRUE in dev so it never gated anything, and opening a local file
// works in both modes (hosted serves it from its virtual host, dev from the service's
// capability-gated /khs-file proxy — restoreLocalFile picks the path).
async function onOpenFile(item: LocalFileSearchResult, openInNewTab = false) {
  openingFile.value = true

  try {
    const extension = item.fileName.substring(item.fileName.lastIndexOf('.')).toLowerCase()
    const dotIndex = item.fileName.lastIndexOf('.')
    const titleWithoutExtension = dotIndex > 0 ? item.fileName.substring(0, dotIndex) : item.fileName

    const isHtmlLike = extension === '.htm' || extension === '.html'
    const route = opensInFastDocView(item.fullPath)
    ? '/fast-doc-view'
    : isHtmlLike ? '/html-view' : '/pdf-view'

    // The addin name is known synchronously, so the placeholder tab gets it too —
    // otherwise a Ctrl/⌘-clicked addin reads "index" until restoreLocalFile returns.
    const displayTitle = item.addinName ? addinDisplayTitle(item.addinName) : (item.displayName || titleWithoutExtension)

    // For a Ctrl/⌘-click, open a fresh tab up front and patch it by id. The PDF/
    // HTML path awaits restoreLocalFile, during which the active tab may change,
    // so we must never rely on "the active tab" after the await — always target
    // the captured id. .txt has no async step but takes the same path for parity.
    const targetTabId = openInNewTab
      ? paneNavigation.openTab({ route, title: displayTitle }).id
      : paneNavigation.openTargetTabId

    if (route === '/fast-doc-view') {
      tabStore.updateTab(targetTabId, {
        route,
        title: displayTitle,
        localFileName: item.fileName,
        localFilePath: item.fullPath,
        localFileVirtualUrl: undefined,
        isOtzariaAddin: false,
      })
      return
    }

    const restored = await restoreLocalFile(item.fullPath)
    if (!restored?.url) return

    // Route by what is actually served: dev Word docs may come back as HTML
    // (Office-free fallback) — res.kind reports it. Fall back to the extension.
    const servedRoute =
      restored.kind === 'html' ? '/html-view' : restored.kind === 'pdf' ? '/pdf-view' : route

    // isOtzariaAddin is written unconditionally (updateTab merges, so omitting the
    // key would leave a previous addin's `true` on this tab) and gated on the
    // served route, since only /html-view ever reads it.
    tabStore.updateTab(targetTabId, {
      route: servedRoute as '/html-view' | '/pdf-view',
      title: displayTitle,
      localFileName: item.fileName,
      localFilePath: item.fullPath,
      localFileVirtualUrl: restored.url,
      isOtzariaAddin: !!item.addinName && servedRoute === '/html-view',
    })
  } finally {
    openingFile.value = false
  }
}
</script>

<template>
  <SearchPageLayout class="local-file-search-page">
    <template #bar>
      <TopSearchBar>
        <template #left>
          <!-- Sort toggle button -->
          <div ref="sortControlElement" class="sort-control">
            <button
              ref="sortToggleButtonElement"
              class="sort-toggle-button"
              :class="{ 'is-active': sortOrder !== 'relevance' }"
              :title="$t('localFileSearch.sortTitle', { label: SORT_OPTIONS.find((o) => o.value === sortOrder)!.label })"
              @click="toggleSortDropdown"
            >
              <IconArrowSort20Regular />
            </button>

            <!-- Sort dropdown -->
            <div v-if="isSortDropdownOpen" class="sort-dropdown">
              <div
                v-for="option in SORT_OPTIONS"
                :key="option.value"
                role="option"
                class="sort-dropdown__item"
                :class="{ 'is-selected': sortOrder === option.value }"
                @click="selectSortOrder(option.value)"
              >
                <IconCheckmark20Regular
                  class="sort-dropdown__checkmark"
                  :class="{ 'is-visible': sortOrder === option.value }"
                />
                <span>{{ option.label }}</span>
              </div>
            </div>
          </div>
        </template>
        <input
          ref="searchInputElement"
          v-model="searchQuery"
          type="search"
          class="search-input"
          :placeholder="placeholder"
          spellcheck="false"
          autocomplete="off"
          @keydown="onSearchKeydown"
        />
        <template #right>
          <IconSearch20Regular class="search-icon" />
        </template>
      </TopSearchBar>
    </template>

    <div class="local-file-search-content">
      <!-- Results or empty state -->
      <div class="results-container">
        <!-- Loading while any search is in flight for more than 200ms -->
        <div v-if="showLoadingAnimation" class="searching-state">
          <LoadingAnimation :text="loadingLabel" />
        </div>

        <!-- Empty state when idle with no results. A failed search lands here too:
             it leaves nothing to list, so the message belongs in the empty area
             rather than in a banner of its own. -->
        <div v-else-if="!results.length" class="empty-state">
          <IconSearch20Regular class="empty-icon" />
          <MessageBanner v-if="errorMessage" class="empty-error" :message="errorMessage" :dismissible="false" />
          <span v-else class="empty-msg">{{ searchQuery.trim() ? $t('localFileSearch.noResults') : $t('localFileSearch.searchFiles') }}</span>
        </div>

        <!-- Results list -->
        <LocalFileSearchResultsList
          v-else
          ref="resultsListElement"
          :items="results"
          :searching="searching"
          @open-file="onOpenFile"
        />

        <!-- Opening overlay -->
        <div v-if="openingFile" class="opening-overlay">
          <div class="opening-card">
            <div class="opening-spinner" />
            <span class="opening-label">{{ $t('localFileSearch.openingFile') }}</span>
          </div>
        </div>

        <!-- Truncation notice -->
        <div v-if="totalCount > results.length" class="truncation-notice">
          {{ $t('localFileSearch.truncated', { shown: results.length, total: totalCount }) }}
        </div>
      </div>
    </div>
  </SearchPageLayout>
</template>

<style scoped>
/* The sort dropdown drops out of the bar over the results below. Give the bar a layer
   of its own so that stays true: the results wrapper is positioned, and the moment it
   gains a z-index or anything else that forms a stacking context (it already holds a
   backdrop-filter overlay) the dropdown would fall behind it. */
.local-file-search-page > :deep(.top-search-bar) {
  position: relative;
  z-index: 5;
}
.local-file-search-content {
  flex: 1;
  overflow: hidden;
  position: relative;
  display: flex;
  flex-direction: column;
}
.results-container {
  flex: 1;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  position: relative;
}
.search-icon {
  color: var(--text-secondary);
}
/* Fill, border, outline, colors, placeholder and the search-cancel button all come
   from the global `.search-inner input` rule; the type size comes from TopSearchBar. */
.search-input {
  flex: 1;
}

/* Searching state */
.searching-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  flex: 1;
}

/* Empty state */
.empty-state {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.empty-icon {
  width: 56px;
  height: 56px;
  opacity: 0.25;
  font-size: 56px;
}
.empty-msg {
  font-size: 14px;
  color: var(--text-secondary);
  opacity: 0.25;
  font-weight: 500;
}
.empty-error {
  width: min(100% - 32px, 480px);
}

/* Opening overlay */
.opening-overlay {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: color-mix(in srgb, var(--bg-primary) 80%, transparent);
  backdrop-filter: blur(2px);
  z-index: 10;
}
.opening-card {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
  padding: 28px 40px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 12px;
}
.opening-spinner {
  width: 24px;
  height: 24px;
  border: 2px solid var(--border-color);
  border-top-color: var(--text-secondary);
  border-radius: 50%;
  animation: opening-spin 0.7s linear infinite;
}
@keyframes opening-spin {
  to { transform: rotate(360deg); }
}
.opening-label {
  font-size: 13px;
  color: var(--text-secondary);
}

/* Truncation notice */
.truncation-notice {
  padding: 4px 12px;
  font-size: 11px;
  color: var(--text-secondary);
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
  text-align: center;
  flex-shrink: 0;
}

/* Sort control */
.sort-control {
  position: relative;
  display: flex;
  align-items: center;
}

.sort-toggle-button {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  color: var(--text-secondary);
  border-radius: 4px;
  padding: 0;
}

.sort-toggle-button.is-active {
  color: var(--accent-color, #0078d4);
}

.sort-dropdown {
  position: absolute;
  top: calc(100% + 6px);
  inset-inline-start: 0;
  min-width: 160px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.2);
  overflow: hidden;
  z-index: 100;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

.sort-dropdown__item {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 26px;
  padding: 0 10px;
  font-size: 12px;
  color: var(--text-primary);
  cursor: pointer;
  white-space: nowrap;
}

.sort-dropdown__item:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}

.sort-dropdown__item:active {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}

.sort-dropdown__item.is-selected {
  color: var(--accent-color, #0078d4);
}

.sort-dropdown__checkmark {
  flex-shrink: 0;
  opacity: 0;
  color: var(--accent-color, #0078d4);
}

.sort-dropdown__checkmark.is-visible {
  opacity: 1;
}
</style>
