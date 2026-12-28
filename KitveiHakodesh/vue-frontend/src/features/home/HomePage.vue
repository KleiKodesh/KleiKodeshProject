<script setup lang="ts">
import { useTabText } from '@/composables/useTabText'
import { useHostElementSize } from '@/composables/useHostResizeObserver'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useBookCatalogCategoryNavigation } from '@/features/book-catalog/useBookCatalogCategoryNavigation'
import { ref, computed, onMounted, watch } from 'vue'
import { useEventListener } from '@vueuse/core'
import { IconSearch20Regular } from '@iconify-prerendered/vue-fluent'
import HomeSuggestionCard from './HomeSuggestionCard.vue'
import { APP_NAV_ITEMS, APP_NAV_SETTINGS_ITEM } from '@/layout/appNavItems'
import { loadWebsites, matchWebsites, websiteName, type Website } from '@/features/websites/websitesList'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import ViewModeDropdown from '@/components/ViewModeDropdown.vue'
import { t } from '@/i18n'
import GlobalSearchDropdown from '@/features/global-search/GlobalSearchDropdown.vue'
import InputSpinner from '@/components/InputSpinner.vue'
import HomePageDateBar from './HomePageDateBar.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { useUserSpaceStore } from '@/stores/userSpaceStore'
import { useGlobalSearch } from '@/features/global-search/useGlobalSearch'
import { summaryBook } from '@/stores/bookSummaries'
import type { FileSearchResult } from '@/features/global-search/useGlobalSearch'
import { fileFromAddress, isDiskPath, looksLikeFile, normalizePastedPath } from '@/layout/addressBarPath'
import { useHomeSearchBar } from './useHomeSearchBar'
import { useHomeSearchNavigation } from './useHomeSearchNavigation'
import { useHomeSuggestionCards } from './useHomeSuggestionCards'
import { useCardGridLayout } from '@/composables/useCardGridLayout'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { useAppNavigation } from '@/composables/useAppNavigation'
// The window this is drawn in (an extra app window draws its own, hostWindow.ts).
const hostWindow = useHostWindow()

const settingsStore = useSettingsStore()
const userSpaceStore = useUserSpaceStore()

const VIEW_LABELS = {
  list: t('home.viewMode.list'),
  cards: t('home.viewMode.cards'),
  tiles: t('home.viewMode.tiles'),
}

const { navigate, openFolderPicker } = useAppNavigation()
const { openCatalogCategory } = useBookCatalogCategoryNavigation()

const searchBarRef = ref<HTMLElement | null>(null)
// Cards keep a fixed width; the search bar and the grid both take the width of
// the whole columns that fit, instead of the cards stretching to fill the pane.
const homeInnerRef = ref<HTMLElement | null>(null)
const { width: homeInnerWidth } = useHostElementSize(homeInnerRef)
const contentLayout = useCardGridLayout(homeInnerWidth, () => settingsStore.homeView, 720)
const searchBarInputRef = ref<HTMLInputElement | null>(null)
const searchDropdownRef = ref<InstanceType<typeof GlobalSearchDropdown> | null>(null)
const searchDropdownEl = computed(() => searchDropdownRef.value?.element ?? null)


const homeSearchQuery = ref('')
useTabText('home-search', homeSearchQuery)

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
} = useGlobalSearch(homeSearchQuery)

// The search bar reports user intent (onSubmit / onDropdownKeydown) and this
// shell decides what it means, so the bar itself never imports navigation. Both
// cross-references are passed as arrow functions, which defers resolution to call
// time — neither declaration depends on the other's position.
void loadWebsites()
const websiteMatches = computed(() => matchWebsites(homeSearchQuery.value))
// App pages by name (in the UI language, or the Hebrew routing label).
const pageMatches = computed(() => {
  const q = homeSearchQuery.value.trim().toLowerCase()
  if (q.length < 2) return []
  return [...APP_NAV_ITEMS.value, APP_NAV_SETTINGS_ITEM].filter(
    (item) => item.text.toLowerCase().includes(q) || item.label.includes(q),
  )
})
function onSelectPage(label: string) {
  searchBar.reset()
  void navigate(label)
}
const homePane = usePaneNavigation()
function onSelectWebsite(site: Website, openInNewTab = false) {
  searchBar.reset()
  homePane.openOrUpdateActiveTab({ route: '/web-view', title: websiteName(site), webUrl: site.url }, openInNewTab)
}

const searchBar = useHomeSearchBar({
  query: homeSearchQuery,
  searchBarRef,
  // Only real rows open the dropdown: websites matching the query, or search results - never a
  // panel that is only "loading" or an index notice.
  hasAnyResults: () => hasAnyResults() || websiteMatches.value.length > 0 || pageMatches.value.length > 0,
  isLoadingAny: () => false,
  clearResults,
  onSubmit: (query) => {
    // A pasted disk path to a file opens it (html → the html page) instead of searching.
    // A copied address may carry the TOC section after the file name.
    const pasted = normalizePastedPath(query)
    const path = fileFromAddress(pasted) ?? pasted
    if (isDiskPath(path) && looksLikeFile(path)) {
      void navigation.onSelectFile({ fullPath: path, fileName: path.split(/[\\/]/).pop()! } as FileSearchResult)
      return
    }
    navigation.openFullTextSearch(query)
  },
  // Combobox model: focus stays in the input; keydowns are forwarded to the
  // dropdown, which moves its highlight. Once the user is arrowing through
  // results, pause the async sources so late arrivals don't reshuffle the list
  // under the highlight — the next keystroke (onSearchInput) resumes them.
  onDropdownKeydown: (event) => {
    const handled = searchDropdownRef.value?.onSearchInputKeydown(event) ?? false
    if (handled) pauseSearch()
    return handled
  },
})

function onSearchInput() {
  resumeSearch()
  searchBar.onInput()
}

// Ghost completion: the top catalog row's address, when the typed text is its start, shows the rest
// in grey after the caret; Tab takes it. Only the row already shown - nothing is fetched for it.
const searchCompletion = computed(() => {
  const typed = homeSearchQuery.value
  if (!typed.trim() || searchTotal.value === 0) return ''
  const row = rowAt(0)
  if (!row || (row.kind !== 'book' && row.kind !== 'toc')) return ''
  const title = summaryBook(row.kind === 'book' ? row.bookId : row.item.book.id).title
  if (!title) return ''
  const address = row.kind === 'book' ? title : `${title} ${row.item.tocPath.split(' / ').join(' ')}`
  return address.length > typed.length && address.startsWith(typed) ? address.slice(typed.length) : ''
})
/** The ghost lines up with the text only while the field does not scroll it. */
const searchFieldScrolls = ref(false)
function onSearchFieldKeydown(event: KeyboardEvent) {
  const input = event.target as HTMLInputElement
  if (event.key === 'Tab' && !event.shiftKey && !event.ctrlKey && !event.altKey && searchCompletion.value
    && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) {
    event.preventDefault()
    homeSearchQuery.value += searchCompletion.value
    onSearchInput()
    return
  }
  searchBar.onKeydown(event)
}
function measureSearchField() {
  const input = searchBarInputRef.value
  searchFieldScrolls.value = !!input && input.scrollWidth > input.clientWidth
}
// Again after every change of the text (typed or taken with Tab) and of the field's width.
const { width: searchFieldWidth } = useHostElementSize(searchBarInputRef)
watch([homeSearchQuery, searchFieldWidth], measureSearchField, { flush: 'post' })

const navigation = useHomeSearchNavigation(() => searchBar.reset())

searchBar.openWhenAsyncResultsArrive([searchTotal])

useDropdownClose(searchBarRef, searchBar.close, { ignore: [searchDropdownEl], fitToViewport: false })

// History, today's learning and the destinations — one collection, one card style.
const { cards, ready: cardsReady } = useHomeSuggestionCards(
  {
    openRecent: (entry, openInNewTab) => navigation.openRecentEntry(entry, openInNewTab),
    // A folder inside a UserSpace root opens there (like a catalog folder); any other in the file dialog.
    openFolder: async (path, openInNewTab) => {
      if (!(await userSpaceStore.holdsFolder(path))) return void openFolderPicker(path, openInNewTab)
      homePane.navigateToDestination('/user-space', openInNewTab)
      homePane.updateActiveTab({ userSpaceFolderPath: path })
    },
    openCatalogCategory,
  },
  navigate,
)

// Tab off the last card wraps back to the search bar.
function onCardKeydown(event: KeyboardEvent, index: number) {
  const isLastCard = index === cards.value.length - 1
  if (event.code === 'Tab' && !event.shiftKey && isLastCard) {
    event.preventDefault()
    searchBarInputRef.value?.focus()
  }
}

// Focus works even before the window has OS focus: the page keeps it as its
// active element, and the caret shows once the host focuses the WebView2
// (AppViewer.FocusWebContent when the view first shows).
onMounted(() => searchBarInputRef.value?.focus())
// "Close all pages" with home already showing draws nothing anew: the tab's nonce tells of it (tabStore closeAllPages).
watch(() => homePane.activeTab.navNonce, (nonce) => {
  if (nonce !== undefined) searchBarInputRef.value?.focus()
}, { flush: 'post' })

</script>

<template>
  <div class="home-page">
    <div ref="homeInnerRef" class="home-inner" :class="{ 'home-inner--pending': !cardsReady, 'home-inner--list': settingsStore.homeView === 'list' }" :style="{ '--home-content-width': `${contentLayout.width}px`, '--home-columns': contentLayout.columns }">
      <div class="home-search-blanket">
        <div
          class="home-search-bar-wrapper"
          >
          <!-- The dropdown hangs off the pill itself and continues it (as the address bar's). -->
          <div ref="searchBarRef" class="home-search-bar" :class="{ 'is-merged': searchBar.isDropdownOpen.value }">
            <span class="home-search-bar__field-wrap">
              <input
                ref="searchBarInputRef"
                v-model="homeSearchQuery"
                class="home-search-bar__field"
                type="search"
                :placeholder="searchBar.placeholder.value"
                autocomplete="off"
                @focus="searchBar.onFocus"
                @input="onSearchInput"
                @keydown="onSearchFieldKeydown"
              />
              <span v-if="searchCompletion && !searchFieldScrolls" class="home-search-bar__ghost" aria-hidden="true"><span class="home-search-bar__ghost-typed">{{ homeSearchQuery }}</span>{{ searchCompletion }}</span>
            </span>
            <InputSpinner v-if="isLoading && homeSearchQuery.trim()" />
            <button
              class="bar-btn home-search-bar__search-button"
              tabindex="-1"
              :title="$t('home.searchButtonTitle')"
              @click="searchBar.submit"
            >
              <IconSearch20Regular />
            </button>
            <ViewModeDropdown
              v-model="settingsStore.homeView"
              class="home-search-bar__search-button"
              tabindex="-1"
              :labels="VIEW_LABELS"
              :title="$t('home.viewMode.menu')"
            />
          </div>
          <GlobalSearchDropdown
            v-if="searchBar.isDropdownOpen.value"
            ref="searchDropdownRef"
            merge-with-anchor
            :total="searchTotal"
            :row-at="rowAt"
            :ensure-rows="ensureRows"
            :list-version="listVersion"
            :website-results="websiteMatches"
            :page-results="pageMatches"
            :is-loading="isLoading"
            :anchor-top="searchBar.anchorTop.value"
            :anchor-left="searchBar.anchorLeft.value"
            :anchor-right="searchBar.anchorRight.value"
            :max-height="searchBar.maxHeight.value"
            @select-catalog-book="navigation.onSelectCatalogBook"
            @select-catalog-toc="navigation.onSelectCatalogToc"
            @select-hebrew-book="navigation.onSelectHebrewBook"
            @select-file="navigation.onSelectFile"
            @select-website="onSelectWebsite"
            @select-page="onSelectPage"
            @pick-segments="setSegmentMask"
          />
        </div>
      </div>
      <div class="home-cards" :class="`home-cards--${settingsStore.homeView}`">
        <HomeSuggestionCard
          v-for="(card, index) in cards"
          :key="card.key"
          :card="card"
          :layout="settingsStore.homeView"
          @keydown="onCardKeydown($event, index)"
        />
      </div>
    </div>

    <!-- Pinned, App.vue renders it under every page instead. -->
    <HomePageDateBar v-if="!settingsStore.dateBarPinned" />
  </div>
</template>

<style scoped>
.home-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  outline: none;
  position: relative;
  container-type: inline-size;
  /* Shared width cap of the search bar and the card collection. */
  --home-content-width: 720px;
}

/* Search + cards scroll together as one group. Only the date bar stays fixed.

   Centered or top-anchored is decided purely by WIDTH (see the container query
   below), never by how tall the content is. Narrow is the default: a narrow pane
   needs every row it can get, so the group starts at the top. */
.home-inner {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: flex-start;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
  /* No top padding: the sticky search wrapper supplies its own top spacing so
     it can stick flush to the scroll-area top with nothing peeking above it. */
  padding: 0 clamp(12px, 4cqi, 24px) 16px;
}

/* Wide pane: center the group vertically.

   `safe center`, NOT plain `center`. This is a scroll container (overflow-y:
   auto) in column direction, and plain `center` on one of those splits NEGATIVE
   free space between both ends when the content overflows: the first child's top
   edge goes above the scroll origin, which no scroll offset can reach, so the
   search bar ends up clipped and unscrollable in a short pane. `safe` falls back
   to start-alignment in exactly that case.

   `safe` used to make this read as top-anchored even on a wide screen, but that
   was the 45-tile budget overflowing almost every pane. With the flat card cap
   (useHomeHistoryCards) the content fits, so `safe` centers as intended and only yields in
   the short-pane case where centering cannot be rendered anyway.

   A container query, not a media query, so a split pane is judged on ITS OWN
   width — half a wide monitor is a narrow pane and gets the top layout. */
/* Until every card is known: laid out but unseen (opacity, not visibility, so the
   search input can still take focus and typing). */
.home-inner--pending {
  opacity: 0;
}

/* List view: as the catalog's list - the full pane width from the top, rows from the
   right edge, no centered column. */
.home-inner--list {
  padding-inline: 0;
}
.home-inner--list .home-cards,
.home-inner--list .home-search-bar-wrapper {
  max-width: none;
}
.home-inner--list .home-search-bar-wrapper {
  padding-inline: var(--page-gutter, 12px);
}

@container (min-width: 480px) {
  .home-inner {
    justify-content: safe center;
  }
  .home-inner--list {
    justify-content: flex-start;
  }
}

.home-cards {
  display: grid;
  /* Card min-width scales with the pane (cqi), so narrow panes still fit 2+
     columns instead of collapsing to one full-width card per row. */
  /* Column count and grid width come from useCardGridLayout: cards shrink to fit
     another column, but never stretch past their max. */
  grid-template-columns: repeat(var(--home-columns, 3), minmax(0, 1fr));
  gap: 8px;
  width: 100%;
  max-width: var(--home-content-width);
}
/* Cards: Explorer-like wide columns, tight rows (column gap = useCardGridLayout's). */
.home-cards--cards {
  column-gap: 16px;
  row-gap: 4px;
}
/* List: one full-width row per item, like the catalog's list view. */
.home-cards--list {
  grid-template-columns: 1fr;
  gap: 0;
}
/* Tiles: the catalog's 72px icon tiles. */
.home-cards--tiles {
  grid-template-columns: repeat(var(--home-columns, 9), 72px);
  gap: 6px;
  justify-items: center;
}

/* Search bar — flows with the cards (centered as a group when there's room),
   but sticks to the top of the scroll area once the cards scroll under it.
   The blanket spans the scroll area's full width with an opaque page-colored
   backdrop, so cards scrolling underneath truly disappear instead of peeking
   out around the sides of the search pill. */
.home-search-blanket {
  position: sticky;
  top: 0;
  z-index: 2;
  display: flex;
  justify-content: center;
  width: 100%;
  flex-shrink: 0;
  /* With the wrapper's 6px bottom padding: 18px from the pill to the first row,
     the catalog's gap (TopSearchBar's 6px + the catalog grid's 12px top padding). */
  margin-bottom: 12px;
  background: var(--bg-primary);
}

/* Same width cap as the card collection beneath it. */
.home-search-bar-wrapper {
  display: block;
  width: 100%;
  max-width: var(--home-content-width);
  /* Trimmed with the pill, so the height it saves is not handed straight back as
     whitespace around it. */
  padding: 12px 0 6px;
}

/* The same 30px pill the catalog, dictionary and every other TopSearchBar page
   uses — components/TopSearchBar.vue sets that height explicitly so every page
   agrees, and this page is no exception. The 13px field font already matches, so
   height and padding are all that differ. Keep the two in step: if TopSearchBar's
   height changes, change it here too. */
.home-search-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  height: 30px;
  /* Same insets and inset shadow as TopSearchBar, so the button sits where the FTS
     bar's does. */
  padding-inline: 12px;
  /* The catalog bar's (TopSearchBar) fill and border: a hovered button's fill, no outline.
     Its round ends stay. */
  background: var(--hover-bg);
  border: 1px solid transparent;
  border-radius: 999px;
  overflow: hidden;
  min-width: 0;
}

/* Open: the pill and the dropdown read as one surface (AddressBar's .is-merged). */
.home-search-bar.is-merged {
  background: var(--bg-secondary);
  border-color: var(--border-color);
  border-bottom: none;
  /* The dropdown's 8px corners, not the closed pill's round ends. */
  border-start-start-radius: 8px;
  border-start-end-radius: 8px;
  border-end-end-radius: 0;
  border-end-start-radius: 0;
}

.home-search-bar__field-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  height: 100%;
  display: flex;
}

.home-search-bar__field {
  flex: 1;
  min-width: 0;
  height: 100%;
  padding: 0 2px;
  background: none;
  border: none;
  outline: none;
  font-family: inherit;
  font-size: 13px;
  color: var(--text-primary);
}

/* Same box and font as the field, under no pointer: the typed part is invisible, the rest grey. */
.home-search-bar__ghost {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  /* The end stays clear of the field's clear (X) button. */
  padding: 0 2px;
  padding-inline-end: 22px;
  overflow: hidden;
  white-space: pre;
  pointer-events: none;
  font-family: inherit;
  font-size: 13px;
  color: var(--text-secondary);
  opacity: 0.7;
}

.home-search-bar__ghost-typed {
  visibility: hidden;
}

.home-search-bar__field::placeholder {
  color: var(--text-secondary);
  opacity: 0.7;
}

.home-search-bar__field::-webkit-search-cancel-button {
  filter: grayscale(1) opacity(0.4);
}

/* Box, hover and press come from the global .bar-btn rule — same size as the
   FullTextSearchBar's search button. */
.home-search-bar__search-button {
  flex-shrink: 0;
  width: 20px;
  height: 20px;
  padding: 0;
}
</style>
