<script setup lang="ts">
import SideBarSortButton from '@/components/sideBar/SideBarSortButton.vue'
import { useLocalStorage } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { highlightFilterWords } from '@/components/sideBar/highlightFilterWords'
import { computed, ref } from 'vue'
import { IconChevronDown12Regular, IconChevronUp12Regular } from '@iconify-prerendered/vue-fluent'
import { useClampOverflow } from '@/components/sideBar/useClampOverflow'
import SidePanelSearchBar from '@/components/SidePanelSearchBar.vue'
import { formatHebrewDateTime } from '@/utils/hebrewDateTime'
import { removeDiacriticsForSearch } from '@/utils/hebrewTextProcessing'
import { WindowedScroller } from 'vue-windowed-scroller'
import type { PdfComment } from './usePdfComments'

/** The document's comments grouped by page, with author and date when the file has them; click jumps there.
 *  A search bar on top filters them (text / author, every word, diacritics ignored). */
const props = defineProps<{
  comments: PdfComment[]
  loading: boolean
  /** A page's label for display (page labels when the document has them). */
  labelOf?: (n: number) => string
}>()
const emit = defineEmits<{ select: [comment: PdfComment] }>()
const { t } = useI18n()

const filter = ref('')
/** Comments opened to their full text (the expand button); the rest show three lines. */
const keyOf = (c: PdfComment) => `${c.pageIndex}:${c.rect.join(',')}:${c.noteKey ?? c.uid ?? ''}`
const expanded = ref(new Set<string>())
/** Comments whose text is cut by the three-line limit: only they show the expand button. */
const { overflowing, measure } = useClampOverflow<string>()
function toggleExpanded(c: PdfComment) {
  const next = new Set(expanded.value)
  const key = keyOf(c)
  if (!next.delete(key)) next.add(key)
  expanded.value = next
}
const normalize = (text: string) => removeDiacriticsForSearch(text).toLowerCase()
/** The list's order (the sort button): position (page, then higher on it first) - the default - or
 *  by date (comments without one last). Remembered. */
const sortOrder = useLocalStorage<'position' | 'newest' | 'oldest'>('pdfReader.commentsTab.sort', 'position')
const sortOptions = computed(() => [
  { value: 'position' as const, label: t('components.sideBar.sortPosition') },
  { value: 'newest' as const, label: t('components.sideBar.sortNewest') },
  { value: 'oldest' as const, label: t('components.sideBar.sortOldest') },
])
const shown = computed(() => {
  const words = normalize(filter.value).split(/\s+/).filter(Boolean)
  const matching = !words.length ? props.comments : props.comments.filter((c) => {
    const text = normalize(`${c.text} ${c.author ?? ''}`)
    return words.every((word) => text.includes(word))
  })
  if (sortOrder.value === 'position') return [...matching].sort((a, b) => a.pageIndex - b.pageIndex || (b.rect[3] ?? 0) - (a.rect[3] ?? 0))
  const sign = sortOrder.value === 'newest' ? -1 : 1
  return [...matching].sort((a, b) => {
    if (!a.date || !b.date) return a.date ? -1 : b.date ? 1 : 0
    return sign * (a.date.getTime() - b.date.getTime())
  })
})

/** One row a comment, two lines: page + author + date, then the text (in the chosen order). */
const rows = shown
</script>

<template>
  <div class="pdf-comments">
    <SidePanelSearchBar>
      <input
        v-model="filter"
        type="search"
        class="filter-input"
        :dir="filter ? 'auto' : undefined"
        :placeholder="$t('components.sideBar.searchNotes')"
        :aria-label="$t('components.sideBar.searchNotes')"
        @keydown.esc.stop="filter = ''"
      />
      <template #right>
        <SideBarSortButton v-model="sortOrder" :options="sortOptions" :title="$t('components.sideBar.sort')" />
      </template>
    </SidePanelSearchBar>
    <div v-if="rows.length === 0" class="empty">{{ loading ? $t('pdfReader.panel.loading') : comments.length ? $t('components.sideBar.noResults') : $t('pdfReader.panel.noComments') }}</div>
    <WindowedScroller v-else class="comment-list" thin :count="rows.length" :row-source-version="[rows, expanded, overflowing]">
      <template #row="{ index }">
        <button
          v-for="comment in rows.slice(index, index + 1)"
          :key="index"
          type="button"
          class="comment"
          :class="{ expanded: expanded.has(keyOf(comment)) }"
          @click="emit('select', comment)"
        >
          <span class="meta">
            <span class="page">{{ $t('pdfReader.panel.page', { n: labelOf?.(comment.pageIndex + 1) ?? comment.pageIndex + 1 }) }}</span>
            <span v-if="comment.author" class="author" v-html="highlightFilterWords(comment.author, filter)" />
            <span v-if="comment.date" class="date">{{ formatHebrewDateTime(comment.date, false) }}</span>
            <span
              v-if="overflowing.has(keyOf(comment)) || expanded.has(keyOf(comment))"
              role="button"
              tabindex="0"
              class="expand-btn"
              :title="expanded.has(keyOf(comment)) ? $t('components.sideBar.collapse') : $t('components.sideBar.expand')"
              :aria-expanded="expanded.has(keyOf(comment))"
              @click.stop="toggleExpanded(comment)"
              @keydown.enter.stop.prevent="toggleExpanded(comment)"
            >
              <IconChevronUp12Regular v-if="expanded.has(keyOf(comment))" /><IconChevronDown12Regular v-else />
            </span>
          </span>
          <span :ref="measure(keyOf(comment))" class="text" dir="auto" v-html="highlightFilterWords(comment.text, filter)" />
        </button>
      </template>
    </WindowedScroller>
    <div v-if="loading && rows.length" class="empty">{{ $t('pdfReader.panel.loading') }}</div>
  </div>
</template>

<style scoped>
/* The expand button: the row's full text (no line limit). */
.expand-btn {
  /* At the far end of the page / author / date line. */
  margin-inline-start: auto;
  display: flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
  width: 18px;
  height: 18px;
  padding: 0;
  border-radius: 4px;
  background: none;
  color: var(--text-secondary);
}
.expand-btn:hover {
  color: var(--text-primary);
  background: var(--control-bg-hover);
}
.expand-btn svg {
  width: 12px;
  height: 12px;
}
.expanded .text,
.expanded .quote {
  -webkit-line-clamp: unset;
  display: block;
}
/* A filter word in a row: colored text, as the search results' match. */
:deep(mark.search-match) {
  background: none;
  color: var(--accent-color);
}
.pdf-comments {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.filter-input {
  flex: 1;
  width: 0;
  min-width: 0;
  user-select: text;
}
.pdf-comments > .windowed-scroller {
  flex: 1;
  min-height: 0;
}
.empty {
  padding: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}
.page {
  font-weight: 600;
  white-space: nowrap;
}
.comment {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 1px;
  width: 100%;
  height: auto;
  padding: 3px 10px;
  text-align: start;
  border-radius: 0;
  background: none;
}
.comment:hover {
  background: var(--hover-bg);
}
.meta {
  display: flex;
  gap: 6px;
  font-size: 10.5px;
  color: var(--text-secondary);
  overflow: hidden;
}
.author {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.date {
  white-space: nowrap;
}
.text {
  font-size: 12px;
  line-height: 1.35;
  color: var(--text-primary);
  /* Up to three lines, as the search results' text. */
  text-align: justify;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
</style>
