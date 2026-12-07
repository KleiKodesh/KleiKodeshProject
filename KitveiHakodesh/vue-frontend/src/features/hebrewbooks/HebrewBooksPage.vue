<script setup lang="ts">
import SearchPageLayout from '@/components/SearchPageLayout.vue'
import { ref, computed, onMounted } from 'vue'
import { IconSearch20Regular } from '@iconify-prerendered/vue-fluent'
import IconHebrewBooks from '@/components/IconHebrewBooks.vue'
import FilterPills from '@/components/FilterPills.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import InputSpinner from '@/components/InputSpinner.vue'
import HebrewBooksListItem from './HebrewBooksListItem.vue'
import HebrewBooksStorageChoice from './HebrewBooksStorageChoice.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import TopSearchBar from '@/components/TopSearchBar.vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import { useHebrewBooks } from './useHebrewBooks'
import { useWindowedListNav } from '@/composables/useWindowedListNav'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useTabSearchQuery } from '@/composables/useTabSearchQuery'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { storeToRefs } from 'pinia'

const localFileStore = useLocalFileStore()
const paneNavigation = usePaneNavigation()
const { downloadErrorMessage } = storeToRefs(localFileStore)
const { hebrewBooksLocalFolder, hebrewBooksStorageChosen } = storeToRefs(useSettingsStore())
// First visit: ask where downloads are kept (a folder already set counts as answered).
const askStorage = computed(() => !hebrewBooksStorageChosen.value && !hebrewBooksLocalFolder.value)

// This tab's id, captured at mount, for per-tab query persistence.

const {
  displayedBooks,
  tagPills,
  selectedTags,
  isLoading,
  isSearching,
  error,
  searchTerm,
  localFileBookIds,
  downloadingBookIds,
  load,
  search,
  openBook,
  downloadBook,
  revealInFolder,
} = useHebrewBooks()

const searchInputRef = ref<HTMLInputElement>()
// Combobox model: focus stays in the search input; its keydown moves the list
// highlight, Enter opens the highlighted book (Ctrl+Enter in a new tab).
const { scroller: windowedScroller, generation, activeIndex, onKeydown: onSearchInputKeydown } = useWindowedListNav({
  source: displayedBooks,
  count: () => displayedBooks.value.length,
  onActivate: (i, openInNewTab) => openBook(displayedBooks.value[i]!, openInNewTab),
})

// Restore the query saved on the tab so switching away and back keeps the input.
// A non-empty saved query runs the catalog search; otherwise load() shows history.
onMounted(() => {
  const saved = paneNavigation.activeTab.hebrewBooksSearchQuery
  if (saved) search(saved)
  else load()
  searchInputRef.value?.focus()
})

// Saved on the tab on unmount, cleared when a book opened in place (useTabSearchQuery).
useTabSearchQuery({ route: '/hebrewbooks', field: 'hebrewBooksSearchQuery', query: () => searchTerm.value })

function onBookClicked(
  i: number,
  book: (typeof displayedBooks.value)[number],
  openInNewTab = false,
) {
  activeIndex.value = i
  openBook(book, openInNewTab)
}
</script>

<template>
  <SearchPageLayout class="hb-page">
    <template v-if="!askStorage" #bar>
      <TopSearchBar>
        <template #left><IconSearch20Regular class="search-icon" /></template>
        <input
          ref="searchInputRef"
          :value="searchTerm"
          type="search"
          :placeholder="$t('hebrewBooks.searchPlaceholder')"
          class="search-input"
          @input="search(($event.target as HTMLInputElement).value)"
          @keydown="onSearchInputKeydown"
        />
        <InputSpinner :active="isSearching" />
      </TopSearchBar>
    </template>

    <FilterPills
      v-if="searchTerm.trim() && tagPills.length > 1"
      v-model="selectedTags"
      class="hb-tag-pills"
      one-row
      :aria-label="$t('hebrewBooks.tagPills')"
      :items="tagPills"
      :all-label="$t('hebrewBooks.allTags')"
    />

    <div class="hb-list">
      <HebrewBooksStorageChoice v-if="askStorage" />

      <LoadingAnimation v-else-if="isLoading" />

      <div v-else-if="error" class="state">{{ error }}</div>

      <!-- Windowed: only the rows near the viewport exist. -->
      <WindowedScroller
        v-else-if="displayedBooks.length"
        ref="windowedScroller"
        :key="generation"
        :count="displayedBooks.length"
        class="hb-scroller"
      >
        <template #row="{ index }">
          <HebrewBooksListItem
            v-if="displayedBooks[index]"
            :book="displayedBooks[index]!"
            :focused="activeIndex === index"
            :has-local-file="localFileBookIds.has(String(displayedBooks[index]!.id))"
            @book-clicked="(clicked, openInNewTab) => onBookClicked(index, clicked, openInNewTab)"
            :downloading="downloadingBookIds.has(String(displayedBooks[index]!.id))"
            @download-clicked="downloadBook"
            @reveal-clicked="revealInFolder"
          />
        </template>
      </WindowedScroller>

      <div v-else class="state">
        <span class="state-icon"><IconHebrewBooks /></span>
        <span v-if="searchTerm" class="state-title">{{ $t('hebrewBooks.noBooksFound') }}</span>
        <span v-else class="state-title">{{ $t('hebrewBooks.noHistory') }}</span>
      </div>
    </div>

    <MessageBanner
      v-if="downloadErrorMessage"
      class="hb-error-banner"
      :message="downloadErrorMessage"
      @dismiss="downloadErrorMessage = null"
    />
  </SearchPageLayout>
</template>

<style scoped>

/* Same spacing as the catalog's root pills. */
.hb-tag-pills {
  /* The search bar already leaves 4px under itself, so 4px here makes 8px above = 8px below. */
  padding: 4px var(--page-gutter, 12px) 8px;
}

.hb-list {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  outline: none;
}
.hb-list > :deep(.windowed-scroller) {
  height: 100%;
}

.state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 100%;
  color: var(--text-secondary);
  font-size: 14px;
  text-align: center;
  padding: 32px var(--page-gutter, 32px);
}
.state-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 64px;
  height: 64px;
  border-radius: 50%;
  font-size: 32px;
  color: var(--text-secondary);
  opacity: 0.5;
}
.state-title {
  font-size: 15px;
  font-weight: 500;
  color: var(--text-secondary);
}

.search-icon {
  color: var(--text-secondary);
}
/* Fill, border, outline, colors, placeholder and the search-cancel button all come
   from the global `.search-inner input` rule; the type size comes from TopSearchBar. */
.search-input {
  flex: 1;
}

/* Docked under the list: squared top corners so it reads as part of the page edge. */
.hb-error-banner {
  border-radius: 0;
  border-inline: none;
  border-bottom: none;
}
</style>
