<script setup lang="ts">
import { useTabText } from '@/composables/useTabText'
import SideBarSortButton from '@/components/sideBar/SideBarSortButton.vue'
import { useLocalStorage } from '@vueuse/core'
import { IconEdit16Regular, IconDelete16Regular, IconChevronDown12Regular, IconChevronUp12Regular } from '@iconify-prerendered/vue-fluent'
import { highlightFilterWords } from '@/components/sideBar/highlightFilterWords'
import { useClampOverflow } from '@/components/sideBar/useClampOverflow'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { WindowedScroller } from 'vue-windowed-scroller'
import SidePanelSearchBar from '@/components/SidePanelSearchBar.vue'
import { matchesAllWords } from '@/components/sideBar/sideBarFilter'
import { useInputDir } from '@/composables/useInputDir'
import { getUserBookNotes, userNotesRevision, type UserNoteRow } from '@/webview-host/userSettingsDb'
import { getLinePositions, getTocPathsForLines } from '@/webview-host/seforimApi'

/**
 * The book view side bar's notes tab: every user note of this book (one call, in reading
 * order), each row its place (TOC path, else "Line n"), the text it was made on and the note.
 * The search bar on top filters by every word, nikud ignored. Click lands on the note's text.
 * Reads again whenever a note is added, edited or deleted (userNotesRevision).
 */
const props = defineProps<{ bookId: number }>()
/** select: land on the note; edit: land on it and open its editor; delete: delete it. */
const emit = defineEmits<{ select: [note: UserNoteRow]; edit: [note: UserNoteRow]; delete: [note: UserNoteRow] }>()
const { t } = useI18n()

const notes = ref<UserNoteRow[]>([])
/** Notes opened to their full text (the expand button); the rest show three lines. */
const expanded = ref(new Set<number>())
/** Notes whose text is cut by the three-line limit: only they show the expand button. */
const { overflowing, measure } = useClampOverflow<number>()
function toggleExpanded(id: number) {
  const next = new Set(expanded.value)
  if (!next.delete(id)) next.add(id)
  expanded.value = next
}
const locations = ref(new Map<number, string>())
let loadToken = 0

async function load() {
  const token = ++loadToken
  let rows: UserNoteRow[]
  try {
    rows = await getUserBookNotes(props.bookId)
  } catch (error) {
    // An older installed service does not know the call yet: an empty tab.
    console.error('Reading the notes of the book failed', error)
    rows = []
  }
  if (token !== loadToken) return
  notes.value = rows
  const lineIds = [...new Set(rows.map((n) => n.lineId))].filter((id) => !locations.value.has(id))
  if (!lineIds.length) return
  const paths = await getTocPathsForLines(lineIds).catch(() => new Map<number, string>())
  const found = new Map(locations.value)
  // Lines outside any TOC entry are named by their number, all asked in one call.
  const withoutPath = lineIds.filter((id) => !paths.get(id))
  const positions = await getLinePositions(withoutPath).catch(() => new Map<number, { lineIndex: number }>())
  for (const id of lineIds) {
    const path = paths.get(id)
    const index = positions.get(id)?.lineIndex
    if (path) found.set(id, path)
    else if (index != null) found.set(id, t('components.sideBar.line', { n: index + 1 }))
  }
  if (token === loadToken) locations.value = found
}
watch([() => props.bookId, userNotesRevision], () => void load(), { immediate: true })

const filter = ref('')
useTabText(`book-notes-filter|${props.bookId}`, filter)
const filterDir = useInputDir(filter)
/** The list's order (the sort button): position in the book (as the service returns them: line,
 *  then place in the line) - the default - or by date made. Remembered. */
const sortOrder = useLocalStorage<'position' | 'newest' | 'oldest'>('bookView.notesTab.sort', 'position')
const sortOptions = computed(() => [
  { value: 'position' as const, label: t('components.sideBar.sortPosition') },
  { value: 'newest' as const, label: t('components.sideBar.sortNewest') },
  { value: 'oldest' as const, label: t('components.sideBar.sortOldest') },
])
const shown = computed(() => {
  const matching = notes.value.filter((n) => matchesAllWords(filter.value, n.note, n.quote, locations.value.get(n.lineId) ?? ''))
  if (sortOrder.value === 'position') return matching
  const sign = sortOrder.value === 'newest' ? -1 : 1
  return [...matching].sort((a, b) => sign * (a.createdAt - b.createdAt))
})
</script>

<template>
  <div class="book-view-notes">
    <SidePanelSearchBar>
      <input
        v-model="filter"
        type="search"
        class="filter-input"
        :dir="filterDir"
        :placeholder="$t('components.sideBar.searchNotes')"
        :aria-label="$t('components.sideBar.searchNotes')"
        @keydown.esc.stop="filter = ''"
      />
      <template #right>
        <SideBarSortButton v-model="sortOrder" :options="sortOptions" :title="$t('components.sideBar.sort')" />
      </template>
    </SidePanelSearchBar>
    <div v-if="shown.length === 0" class="list empty">{{ notes.length ? $t('components.sideBar.noResults') : $t('components.sideBar.noNotes') }}</div>
    <WindowedScroller v-else class="list" thin :count="shown.length" :row-source-version="[shown, locations, expanded, overflowing]">
      <template #row="{ index }">
        <div v-for="note in shown.slice(index, index + 1)" :key="note.id" class="row-wrap" :class="{ expanded: expanded.has(note.id) }">
          <button type="button" class="row" @click="emit('select', note)">
            <span v-if="locations.get(note.lineId)" class="location" v-html="highlightFilterWords(locations.get(note.lineId)!, filter)" />
            <span v-if="note.quote" :ref="measure(note.id)" class="quote" v-html="highlightFilterWords(note.quote, filter)" />
            <span v-if="note.note" :ref="measure(note.id)" class="text" v-html="highlightFilterWords(note.note, filter)" />
          </button>
          <!-- On hover, as the bookmarks rows: edit (the note's editor, at the note) and delete. -->
          <div class="row-actions">
            <button
              v-if="overflowing.has(note.id) || expanded.has(note.id)"
              type="button"
              class="row-action"
              :title="expanded.has(note.id) ? $t('components.sideBar.collapse') : $t('components.sideBar.expand')"
              :aria-expanded="expanded.has(note.id)"
              @click="toggleExpanded(note.id)"
            >
              <IconChevronUp12Regular v-if="expanded.has(note.id)" /><IconChevronDown12Regular v-else />
            </button>
            <button type="button" class="row-action" :title="$t('components.sideBar.editNote')" @click="emit('edit', note)"><IconEdit16Regular /></button>
            <button type="button" class="row-action danger" :title="$t('components.sideBar.delete')" @click="emit('delete', note)"><IconDelete16Regular /></button>
          </div>
        </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
/* A filter word in a row: colored text, as the search results' match. */
:deep(mark.search-match) {
  background: none;
  color: var(--accent-color);
}
.book-view-notes {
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
.book-view-notes > .windowed-scroller,
.list.empty {
  flex: 1;
  min-height: 0;
}
.empty {
  padding: 10px;
  font-size: 12px;
  color: var(--text-secondary);
}
.row {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  gap: 1px;
  width: 100%;
  height: auto;
  padding: 5px 10px;
  text-align: start;
  line-height: 1.3;
  background: none;
  border-radius: 0;
}
.row-wrap {
  position: relative;
}
.row-wrap.expanded .text,
.row-wrap.expanded .quote {
  -webkit-line-clamp: unset;
  display: block;
}
.row-wrap:hover .row {
  background: var(--hover-bg);
}
.row-actions {
  position: absolute;
  top: 0;
  inset-inline-end: 0;
  display: flex;
  align-items: center;
  padding: 3px 4px;
  background: linear-gradient(var(--hover-bg), var(--hover-bg)), var(--bg-toolbar);
  opacity: 0;
}
.row-wrap:hover .row-actions,
.row-actions:focus-within {
  opacity: 1;
}
.row-action {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 22px;
  height: 22px;
  padding: 4px;
  border-radius: 4px;
  color: var(--text-secondary);
}
.row-action:hover {
  color: var(--text-primary);
  background: var(--control-bg-hover);
}
.row-action.danger:hover {
  color: var(--status-danger);
}
.location {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
/* The quoted text: up to three lines, as the search results' text. */
.quote {
  text-align: justify;
  overflow-wrap: anywhere;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
}
.location {
  font-size: 10.5px;
  color: var(--accent-color);
}
.quote {
  font-size: 11px;
  color: var(--text-secondary);
}
.text {
  text-align: justify;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
  overflow: hidden;
  font-size: 12px;
  color: var(--text-primary);
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
</style>
