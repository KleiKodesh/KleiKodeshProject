<script setup lang="ts">
import { t } from '@/i18n'
import { watch, ref, computed, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useDebounce } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { IconSearch20Regular } from '@iconify-prerendered/vue-fluent'
import TopSearchBar from '@/components/TopSearchBar.vue'
import DictionaryWordPage from './DictionaryWordPage.vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { useZoomHandler } from '@/composables/useZoom'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import { dictionaryCacheGet, dictionaryCacheSet, dictionaryCacheClear } from './dictionaryCache'
import { dictLookup } from '@/webview-host/dictionaryDb'
import { getWordSynonyms } from '@/webview-host/bridge'
import type { WordPageData } from './dictionaryTypes'

const settingsStore = useSettingsStore()
const paneNavigation = usePaneNavigation()
const paneActiveTab = computed(() => paneNavigation.activeTab)
const { dictionaryZoom: zoom } = storeToRefs(settingsStore)

// Lives in a widget window: zoom keys and Ctrl+wheel act only inside it.
const pageRef = ref<HTMLElement | null>(null)
useZoomHandler({ zoom, target: pageRef })

const fontPx = computed(() => (zoom.value / 100) * 13)

const searchQuery = ref('')
const searchInputRef = ref<HTMLInputElement | null>(null)

function focusSearchInput() {
  nextTick(() => searchInputRef.value?.focus())
}

onMounted(() => {
  dictionaryCacheClear()
  const saved = paneActiveTab.value?.searchQuery
  if (saved) searchQuery.value = saved
  focusSearchInput()
})

const debouncedQuery = useDebounce(searchQuery, 300)

// The lookup saves the word after a pause in typing; a tab switch inside that pause kept the
// older word (issue #416). Saved on unmount too, while the tab still shows this page.
const dictionaryTabId = paneNavigation.activeTabId
const dictionaryRoute = paneNavigation.activeTab?.route
onBeforeUnmount(() => {
  const tabStore = useTabStore()
  if (tabStore.tabs.find((tab) => tab.id === dictionaryTabId)?.route !== dictionaryRoute) return
  tabStore.updateTab(dictionaryTabId, { searchQuery: searchQuery.value.trim() || undefined })
})

const pageData    = ref<WordPageData | null>(null)
const searching   = ref(false)
const noResults   = ref(false)
const suggestions = ref<string[]>([])
// Bumped on every lookup. A callback that resumes after one of its ~6 awaits writes nothing
// unless it is still the latest: without this a slow earlier lookup landing after a faster
// later one overwrote the newer word page, replaced its suggestions, and cleared the spinner
// while the newer lookup was still running.
let lookupGeneration = 0

watch(debouncedQuery, async (q) => {
  const trimmed = q.trim()
  const mine = ++lookupGeneration
  paneNavigation.updateActiveTab({ searchQuery: trimmed || undefined })
  if (!trimmed) {
    pageData.value = null
    noResults.value = false
    paneNavigation.updateActiveTab({ title: t('dictionary.tabTitle') })
    return
  }
  searching.value = true
  noResults.value = false
  suggestions.value = []
  try {
    const cached = await dictionaryCacheGet(trimmed)
    if (mine !== lookupGeneration) return
    if (cached) {
      pageData.value = cached
      paneNavigation.updateActiveTab({ title: t('dictionary.tabTitleWord', { word: trimmed }) })
      return
    }

    // Core does the whole lookup; Word's thesaurus (desktop app only) adds synonyms on an exact hit.
    const found = await dictLookup(trimmed)
    const thesaurus = found.isExact ? await getWordSynonyms(trimmed) : []
    if (mine !== lookupGeneration) return

    const seen = new Set(found.synonyms)
    const synonyms = [...found.synonyms]
    for (const w of thesaurus) {
      if (!seen.has(w)) { seen.add(w); synonyms.push(w) }
    }
    suggestions.value = found.suggestions

    const hasResults = found.senses.length || found.radak.length || found.metzudat.length || found.malbim.length
      || found.menachemRows.length || found.micropediaRows.length || found.aruchRows.length || synonyms.length
    if (!hasResults) {
      pageData.value = null
      noResults.value = true
      paneNavigation.updateActiveTab({ title: t('dictionary.tabTitle') })
    } else {
      const result: WordPageData = {
        headword:       trimmed,
        senses:         found.senses,
        radak:          found.radak,
        metzudat:       found.metzudat,
        malbim:         found.malbim,
        menchemRows:    found.menachemRows,
        micropediaRows: found.micropediaRows,
        aruchRows:      found.aruchRows,
        links:          found.links,
        synonyms,
        variants:       found.variants,
        ketivSuggestions:       found.ketivSuggestions,
        levenshteinSuggestions: found.levenshteinSuggestions,
      }
      pageData.value = result
      dictionaryCacheSet(trimmed, result)
      paneNavigation.updateActiveTab({ title: t('dictionary.tabTitleWord', { word: trimmed }) })
    }
  } finally {
    // Only the latest lookup owns the spinner.
    if (mine === lookupGeneration) searching.value = false
  }
})

function onSelect(headword: string) {
  searchQuery.value = headword
}
</script>

<template>
  <div ref="pageRef" class="dict-page">
    <TopSearchBar>
      <input
        ref="searchInputRef"
        :value="searchQuery"
        class="dict-search-input"
        type="text"
        :placeholder="$t('dictionary.searchWord')"
        spellcheck="true"
        autocomplete="off"
        @input="searchQuery = ($event.target as HTMLInputElement).value"
      />
      <template #right>
        <IconSearch20Regular class="search-icon" />
      </template>
    </TopSearchBar>

    <div v-if="noResults" class="dict-no-results">
      <template v-if="suggestions.length">
        <span class="dict-suggestions-label">{{ $t('dictionary.didYouMean') }}</span>
        <span v-for="(w, i) in suggestions" :key="w">
          <button class="dict-suggestion-link" @click="onSelect(w)">{{ w }}</button><span v-if="i < suggestions.length - 1">, </span>
        </span>
      </template>
      <span v-else>{{ $t('dictionary.noResults') }}</span>
    </div>

    <div class="dict-body">
      <div v-if="searching" class="dict-state">{{ $t('dictionary.searching') }}</div>

      <DictionaryWordPage
        v-else-if="pageData"
        :data="pageData"
        :font-px="fontPx"
        @select="onSelect"
      />

      <div v-else class="dict-empty">
        <IconSearch20Regular class="dict-empty-icon" />
      </div>
    </div>
  </div>
</template>

<style scoped>
.dict-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  overflow: hidden;
  background: var(--bg-primary);
}
.dict-body { flex: 1; overflow: hidden; }
.dict-state {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 40px 20px;
  font-size: 13px;
  color: var(--text-secondary);
}
.dict-no-results {
  padding: 8px 16px;
  font-size: 12px;
  color: var(--text-secondary);
  flex-shrink: 0;
}
.dict-suggestions-label { font-weight: 600; }
.dict-suggestion-link {
  font-size: 12px;
  font-family: inherit;
  color: var(--accent-color);
  background: none;
  border: none;
  padding: 0;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
  text-decoration-color: color-mix(in srgb, var(--accent-color) 40%, transparent);
}
.dict-suggestion-link:hover { text-decoration-color: var(--accent-color); }
.dict-empty {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: var(--text-secondary);
  opacity: 0.4;
}
.dict-empty-icon { width: 48px; height: 48px; }
.search-icon { color: var(--text-secondary); }
/* Fill, border, outline, colors and placeholder come from the global
   `.search-inner input` rule; the type size comes from TopSearchBar. */
.dict-search-input {
  flex: 1;
}
</style>
