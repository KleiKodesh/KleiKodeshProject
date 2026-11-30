<script setup lang="ts">
import SideBarSortButton from './SideBarSortButton.vue'
import { useLocalStorage } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { highlightFilterWords } from './highlightFilterWords'
import { computed, nextTick, ref, watch } from 'vue'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import { IconEdit16Regular, IconDelete16Regular } from '@iconify-prerendered/vue-fluent'
import SidePanelSearchBar from '@/components/SidePanelSearchBar.vue'
import { matchesAllWords } from './sideBarFilter'
import { useInputDir } from '@/composables/useInputDir'
import { loadBookBookmarks, loadedBookBookmarks, updateBookBookmarks, type BookBookmark } from '@/stores/bookBookmarks'
import { logged } from '@/utils/errorLog'

/**
 * The readers' side bar bookmarks tab (PDF view, book view): the app's bookmarks store
 * (stores/bookBookmarks), keyed by `owner` (a book id, or `pdf:<path>`), so they last across
 * tabs and sessions. Click jumps, pencil (or double-click) renames, bin deletes. On top: a search
 * bar that filters the list by name / TOC path, with the sort button. Bookmarks are added from
 * the viewers' toolbars.
 */
const props = defineProps<{
  owner: string | number
  /** The text of an empty list. */
  emptyText: string
  /** Show each bookmark's place (its TOC path) even when it is its name too (the book view). */
  alwaysShowPlace?: boolean
}>()
const emit = defineEmits<{ select: [bookmark: BookBookmark] }>()
const { t } = useI18n()

watch(() => props.owner, (owner) => void loadBookBookmarks(owner).catch(logged('SideBarBookmarks: loadBookBookmarks')), { immediate: true })
const allBookmarks = computed(() => loadedBookBookmarks(props.owner) ?? [])
/** The search box's text: the list shows the bookmarks whose name or TOC path holds it. */
const filter = ref('')
const filterDir = useInputDir(filter)
/** The list's order (the sort button): position (line / page, then place in it) - the default -
 *  or by date made (a bookmark's id is the time it was made). Remembered. */
const sortOrder = useLocalStorage<'position' | 'newest' | 'oldest'>('sideBar.bookmarks.sort', 'position')
const sortOptions = computed(() => [
  { value: 'position' as const, label: t('components.sideBar.sortPosition') },
  { value: 'newest' as const, label: t('components.sideBar.sortNewest') },
  { value: 'oldest' as const, label: t('components.sideBar.sortOldest') },
])
/** Position: the line (a PDF: the page), then the letters before the point; on a PDF page, the
 *  higher (larger pdfTop) first. */
function byPosition(a: BookBookmark, b: BookBookmark) {
  return a.lineIndex - b.lineIndex || (a.letterOffset ?? 0) - (b.letterOffset ?? 0) || (b.pdfTop ?? 0) - (a.pdfTop ?? 0)
}
const bookmarks = computed(() => {
  const matching = allBookmarks.value.filter((b) => matchesAllWords(filter.value, b.label, b.tocPath ?? ''))
  if (sortOrder.value === 'position') return [...matching].sort(byPosition)
  const sign = sortOrder.value === 'newest' ? -1 : 1
  return [...matching].sort((a, b) => sign * (a.id - b.id))
})

function update(change: (stored: BookBookmark[]) => BookBookmark[]) {
  return updateBookBookmarks(props.owner, change).then(() => true, (error) => {
    console.error('Saving bookmarks failed', error)
    return false
  })
}

const editingId = ref<number | null>(null)
const editingText = ref('')
const scroller = ref<WindowedScrollerApi | null>(null)
/** The rename box takes focus when it mounts (its row may mount later, once landed on). */
let focusRenameBox = false
function setRenameBox(el: unknown) {
  // (No instanceof: the panel may be drawn in another window, with its own HTMLElement.)
  if (!el || !focusRenameBox) return
  focusRenameBox = false
  const input = el as HTMLInputElement
  // After v-model has filled it (its mounted hook runs after this ref).
  void nextTick(() => {
    input.focus()
    input.select()
  })
}
/** Opens a bookmark's name for typing, starting from its name. */
async function startRename(bookmark: BookBookmark) {
  editingId.value = bookmark.id
  editingText.value = bookmark.label
  focusRenameBox = true
  // The row may be outside the scroller's window: land on it.
  await nextTick()
  const index = bookmarks.value.findIndex((b) => b.id === bookmark.id)
  if (index >= 0 && scroller.value && !scroller.value.isRowFullyVisible(index)) void scroller.value.scrollToIndex(index, { align: 'end' })
}
function commitRename() {
  const id = editingId.value
  if (id == null) return
  editingId.value = null
  const label = editingText.value.trim()
  if (label) void update((stored) => stored.map((b) => (b.id === id ? { ...b, label } : b)))
}
function remove(bookmark: BookBookmark) {
  if (editingId.value === bookmark.id) editingId.value = null
  void update((stored) => stored.filter((b) => b.id !== bookmark.id))
}
</script>

<template>
  <div class="side-bar-bookmarks">
    <SidePanelSearchBar>
      <input
        v-model="filter"
        type="search"
        class="filter-input"
        :dir="filterDir"
        :placeholder="$t('components.sideBar.searchBookmarks')"
        :aria-label="$t('components.sideBar.searchBookmarks')"
        @keydown.esc.stop="filter = ''"
      />
      <template #right>
        <SideBarSortButton v-model="sortOrder" :options="sortOptions" :title="$t('components.sideBar.sort')" />
      </template>
    </SidePanelSearchBar>
    <div v-if="bookmarks.length === 0" class="list empty">{{ allBookmarks.length ? $t('components.sideBar.noResults') : emptyText }}</div>
    <WindowedScroller v-else ref="scroller" class="list" thin :count="bookmarks.length" :row-source-version="bookmarks">
      <template #row="{ index }">
      <div
        v-for="bookmark in bookmarks.slice(index, index + 1)"
        :key="bookmark.id"
        class="row"
      >
        <input
          v-if="editingId === bookmark.id"
          :ref="setRenameBox"
          v-model="editingText"
          class="rename-input"
          :placeholder="$t('components.sideBar.bookmarkNamePlaceholder')"
          @keydown.enter.prevent="commitRename"
          @keydown.esc.stop.prevent="editingId = null"
          @blur="commitRename"
        />
        <button v-else type="button" class="body" :title="bookmark.label" @click="emit('select', bookmark)" @dblclick="startRename(bookmark)">
          <!-- Its place (the TOC path) above the name, as the notes tab's rows - always with
               `alwaysShowPlace` (the book view); else only when it says more than the name. -->
          <span
            v-if="bookmark.tocPath && (alwaysShowPlace || bookmark.tocPath !== bookmark.label)"
            class="place"
            v-html="highlightFilterWords(bookmark.tocPath, filter)"
          />
          <span class="name" v-html="highlightFilterWords(bookmark.label, filter)" />
        </button>
        <div v-if="editingId !== bookmark.id" class="row-actions">
          <button type="button" class="row-action" :title="$t('components.sideBar.rename')" @click="startRename(bookmark)"><IconEdit16Regular /></button>
          <button type="button" class="row-action danger" :title="$t('components.sideBar.delete')" @click="remove(bookmark)"><IconDelete16Regular /></button>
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
.side-bar-bookmarks {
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
.side-bar-bookmarks > .windowed-scroller,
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
  position: relative;
  display: flex;
  align-items: center;
  min-height: 28px;
  padding: 3px 10px;
}
.row:hover {
  background: var(--hover-bg);
}
.body {
  display: flex;
  flex-direction: column;
  align-items: stretch;
  flex: 1;
  min-width: 0;
  height: auto;
  padding: 0;
  text-align: start;
  line-height: 1.3;
  background: none;
  border-radius: 0;
}
.body:hover {
  background: none;
}
.name,
.place {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.name {
  font-size: 12px;
  color: var(--text-primary);
}
/* As the notes tab's place line (BookViewNotesTab .location). */
.place {
  font-size: 10.5px;
  color: var(--accent-color);
}
.row-actions {
  position: absolute;
  top: 0;
  bottom: 0;
  inset-inline-end: 0;
  display: flex;
  align-items: center;
  padding-inline: 4px;
  background: linear-gradient(var(--hover-bg), var(--hover-bg)), var(--bg-toolbar);
  opacity: 0;
}
.row:hover .row-actions,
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
.row-action svg {
  width: 13px;
  height: 13px;
}
.rename-input {
  flex: 1;
  min-width: 0;
  height: 22px;
  padding: 0 6px;
  font-size: 12px;
  color: var(--text-primary);
  background: var(--input-bg-focus);
  border: 1px solid var(--accent-color);
  border-radius: 3px;
  outline: none;
}
</style>
