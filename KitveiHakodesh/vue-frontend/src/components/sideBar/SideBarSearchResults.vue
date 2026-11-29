<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import SidePanelSearchBar from '@/components/SidePanelSearchBar.vue'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import { useInputListNavigation } from '@/composables/useInputListNavigation'
import { useInputDir } from '@/composables/useInputDir'
import type { ReaderSearchSnippet } from './readerSideBarTypes'

/**
 * A reader side bar's search tab (PDF view, book view, FastDocView): its own search box - the
 * same search as the viewer's toolbar search bar - and one row per match, in document order:
 * where it is and the text around it with the match marked. A click shows that match and makes
 * it the current one. Windowed: only the rows on screen ask for their place and text (by index),
 * so a search with any number of matches costs the same.
 */
const props = defineProps<{
  /** How many matches (rows). */
  count: number
  searching: boolean
  hasQuery: boolean
  /** The current match, 0-based in the rows' order (-1: none). */
  currentIndex: number
  /** A match's identity, stable while results stream in (the current row is kept in view only when it really changed). */
  keyOf: (index: number) => string
  /** A match's place for display (a page, a heading); '' for none. */
  locationOf: (index: number) => string
  /** The text around a match; null while it loads. */
  snippetOf: (index: number) => ReaderSearchSnippet | null
  /** The search text - the same one as the toolbar's search bar. */
  query: string
  /** Changes when snippets or places arrive (the rows redraw). */
  rowsVersion?: unknown
  /** The box's placeholder and the empty panel's hint (defaults: the shared side bar texts). */
  placeholder?: string
  hint?: string
}>()
const emit = defineEmits<{ select: [index: number]; queryChange: [query: string]; next: [previous: boolean] }>()

// The panel's own search box, the same search as the toolbar's bar: typing searches (a short
// pause first, as the bar), Enter / Shift+Enter go to the next / previous match.
const draft = ref(props.query)
watch(() => props.query, (q) => { if (q !== draft.value) draft.value = q })
const draftDir = useInputDir(draft)
const sendQuery = useDebounceFn((q: string) => emit('queryChange', q), 250)
function onInput(e: Event) {
  draft.value = (e.target as HTMLInputElement).value
  void sendQuery(draft.value)
}
function onEnter(e: KeyboardEvent) {
  if (draft.value !== props.query) emit('queryChange', draft.value)
  else emit('next', e.shiftKey)
}

// The catalog's list keys (useInputListNavigation, the combobox model): focus stays in the
// search box, Up / Down / PageUp / PageDown / Ctrl+Home / Ctrl+End move a highlight through the
// results, Enter shows the highlighted one (as a click). With nothing highlighted, Enter keeps
// the box's own meaning (search / next match).
const scroller = ref<WindowedScrollerApi | null>(null)
const select = (index: number) => {
  if (index >= 0 && index < props.count) emit('select', index)
}
let lastNavIndex = -1
const { activeIndex, onKeydown: onListKeydown } = useInputListNavigation({
  getCount: () => props.count,
  onActivate: (index) => select(index),
  // A windowed list: its own scroller lands on the row ('nearest': only when not fully shown).
  scrollIntoView: (index) => {
    const s = scroller.value
    const down = index >= lastNavIndex
    lastNavIndex = index
    if (s && !s.isRowFullyVisible(index)) void s.scrollToIndex(index, { align: down ? 'end' : 'start' })
  },
})
// A new search: the old highlight would point at another result. (Results streaming in for the
// same search only append, so the highlight stays on its row.)
watch(() => props.query, () => {
  activeIndex.value = -1
  lastNavIndex = -1
})
function onBoxKeydown(e: KeyboardEvent) {
  if (onListKeydown(e)) return
  if (e.key === 'Enter') {
    e.preventDefault()
    onEnter(e)
  }
}
function onRowClick(index: number) {
  activeIndex.value = index
  lastNavIndex = index
  select(index)
}

// The rows redraw when the list, the current match or the loaded snippets change.
const rowsVersion = computed(() => [props.count, props.currentIndex, activeIndex.value, props.rowsVersion, props.keyOf])
// A click, Enter / F3 move the current match: keep its row in view. Keyed on WHICH match is
// current, not its number: while results stream in, matches found earlier in the document raise
// the number of the same match, and that must not move the list.
const currentKey = computed(() => (props.currentIndex >= 0 && props.currentIndex < props.count ? props.keyOf(props.currentIndex) : ''))
watch(currentKey, (key) => {
  const index = props.currentIndex
  if (key && scroller.value && !scroller.value.isRowFullyVisible(index)) {
    void scroller.value.scrollToIndex(index, { align: 'start' })
  }
})

const box = ref<HTMLInputElement | null>(null)
/** Puts the caret in the search box (the page opened this tab by its key). */
function focus() {
  box.value?.focus()
  box.value?.select()
}
defineExpose({ focus })
</script>

<template>
  <div class="side-bar-search-results">
    <SidePanelSearchBar>
      <input
        ref="box"
        type="search"
        class="search-field"
        :dir="draftDir"
        :value="draft"
        :placeholder="placeholder ?? $t('components.sideBar.searchPlaceholder')"
        :aria-label="placeholder ?? $t('components.sideBar.searchPlaceholder')"
        @input="onInput"
        @keydown="onBoxKeydown"
        @keydown.esc.stop
      />
    </SidePanelSearchBar>
    <div v-if="!hasQuery" class="empty">{{ hint ?? $t('components.sideBar.searchHint') }}</div>
    <template v-else>
      <div class="summary" aria-live="polite">
        {{ count ? $t('components.sideBar.resultCount', { n: count }) : searching ? $t('components.sideBar.searching') : $t('components.sideBar.noResults') }}
        <span v-if="searching && count" class="busy">{{ $t('components.sideBar.searching') }}</span>
      </div>
      <WindowedScroller v-if="count" ref="scroller" class="list" thin :count="count" :row-source-version="rowsVersion">
        <template #row="{ index }">
          <button
            :key="keyOf(index)"
            type="button"
            class="hit"
            :class="{ current: index === currentIndex, 'is-focused': index === activeIndex }"
            tabindex="-1"
            @mousedown.prevent
            @click="onRowClick(index)"
          >
            <template v-for="place in [locationOf(index)]" :key="0">
              <span v-if="place" class="place" dir="auto">{{ place }}</span>
            </template>
            <template v-for="s in [snippetOf(index)]" :key="0">
              <span v-if="s" class="snippet" dir="auto">{{ s.before }}<mark>{{ s.match }}</mark>{{ s.after }}</span>
              <span v-else class="snippet loading">&hellip;</span>
            </template>
          </button>
        </template>
      </WindowedScroller>
    </template>
  </div>
</template>

<style scoped>
.side-bar-search-results {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.side-bar-search-results > .windowed-scroller {
  flex: 1;
  min-height: 0;
}
.search-field {
  flex: 1;
  width: 0;
  min-width: 0;
  user-select: text;
}
.empty {
  padding: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}
.summary {
  display: flex;
  gap: 8px;
  padding: 4px 10px;
  font-size: 11px;
  font-weight: 600;
  color: var(--text-secondary);
  background: var(--bg-toolbar);
  flex-shrink: 0;
}
.busy {
  font-weight: normal;
}
.hit {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 2px;
  width: 100%;
  height: auto;
  padding: 5px 10px;
  text-align: start;
  border-radius: 0;
  background: none;
}
.hit:hover {
  background: var(--hover-bg);
}
.hit.current {
  background: var(--hover-bg);
  box-shadow: inset 0 0 0 1px var(--border-color);
}
/* The keyboard highlight: the catalog list's look (BookCatalogView.List .is-focused). */
.hit.is-focused {
  background: var(--item-selected-bg);
  box-shadow: inset 0 0 0 1px var(--item-selected-border);
}
.place {
  font-size: 10.5px;
  color: var(--text-secondary);
  unicode-bidi: isolate;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.snippet {
  font-size: 12px;
  text-align: justify;
  line-height: 1.35;
  color: var(--text-primary);
  unicode-bidi: isolate;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.snippet.loading {
  color: var(--text-secondary);
}
/* The match: colored text, no background. */
mark {
  background: none;
  color: var(--accent-color);
}
</style>
