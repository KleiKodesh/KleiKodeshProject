<script setup lang="ts">
/**
 * The book view toolbar's related-books dropdown.
 *
 * Lists every book in a fixed relationship to the current one - its base texts, targumim
 * and commentaries, by category, then the commentaries of each base text - and opens the
 * clicked one at the line matching the current top line: in a new tab, or beside the book
 * (split view) when the "open in split view" switch is on. Ctrl+click opens it the other way once.
 *
 * Both the list and the target line are worked out by the service (Core's
 * SeforimDbQueries.GetRelatedBooks / ResolveRelatedTarget): the list is fetched when the
 * dropdown opens and dropped when it closes; a click is one call.
 */
import { ref, computed, watch } from 'vue'
import { IconLibrary16Regular } from '@iconify-prerendered/vue-fluent'
import { useDropdownClose } from '@/composables/useDropdownClose'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { submenuRow } from '@/composables/useToolbarMoreMenu'
import type { ContextMenuLeafItem } from '@/components/ContextMenu.vue'
import { getRelatedBooks, resolveRelatedTarget } from '@/webview-host/seforimApi'
import type { RelatedBook, RelatedBooksSection } from '@/webview-host/queries.types'
import { displayCommentaryLabel } from './commentary/commentaryLabelDisplay'
import { useI18n } from 'vue-i18n'
import { logged } from '@/utils/errorLog'
import { storeToRefs } from 'pinia'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { isVstoEnvironment } from '@/webview-host/bridge'

const { t } = useI18n()

const props = defineProps<{
  bookId: number | undefined
  /** The book's top line now; a function when it is read only at click time (the PDF view's source book). */
  currentScrollLineIndex: number | (() => number)
}>()

const emit = defineEmits<{ 'open-change': [isOpen: boolean] }>()

const paneNavigation = usePaneNavigation()
const tabStore = useTabStore()
const { relatedSplitView } = storeToRefs(useSettingsStore())

// ── Open / close ──────────────────────────────────────────────────────────────

const isOpen = ref(false)
const dropdownRef = ref<HTMLElement | null>(null)
const toggleButtonRef = ref<HTMLElement | null>(null)

function setOpen(value: boolean) {
  isOpen.value = value
  emit('open-change', value)
}

const { justClosed } = useDropdownClose(dropdownRef, () => setOpen(false), {
  toggleButton: toggleButtonRef,
})

function toggleOpen() {
  if (justClosed.value) return
  setOpen(!isOpen.value)
}

const dropdownPositionClass = computed(() => "dropdown-top")

// ── The list: fetched while open, dropped on close ──────────────────────────────

/** null while loading. */
const sections = ref<RelatedBooksSection[] | null>(null)
let loadToken = 0

async function fetchSections() {
  const token = ++loadToken
  sections.value = null
  const bookId = props.bookId
  if (bookId == null) return
  const list = await getRelatedBooks(bookId).catch(() => ({ sections: [] }))
  if (token === loadToken) sections.value = list.sections
}

watch(
  [isOpen, () => props.bookId],
  ([open]) => {
    loadToken++
    sections.value = null
    if (open) void fetchSections()
  },
)

function sectionKey(section: RelatedBooksSection): string {
  return section.commentariesOfBookId != null ? `of:${section.commentariesOfBookId}` : `label:${section.label ?? ''}`
}

/** Core's label for the parallel-works section (SeforimDbQueries.ParallelWorksLabel). */
const PARALLEL_WORKS_LABEL = 'חיבורים מקבילים'

function sectionCaption(section: RelatedBooksSection): string {
  if (section.commentariesOfBookId != null)
    return t('bookView.related.commentariesOf', { title: section.commentariesOfTitle ?? '' })
  if (section.label === PARALLEL_WORKS_LABEL) return t('bookView.related.parallelWorks')
  return displayCommentaryLabel(section.label ?? '')
}

/**
 * This control as a row of the toolbar's "more" menu: the same list as a submenu - a caption per
 * section, one row per book. The list is fetched when the submenu opens.
 */
function moreMenuRow(): ReturnType<typeof submenuRow> {
  const items: ContextMenuLeafItem[] = []
  if (sections.value == null) items.push({ label: t('bookView.related.scanning'), disabled: true, action: () => {} })
  else if (sections.value.length === 0) items.push({ label: t('bookView.related.empty'), disabled: true, action: () => {} })
  else {
    for (const section of sections.value) {
      items.push({ type: 'heading', label: sectionCaption(section) })
      for (const book of section.books) items.push({ label: book.title, title: book.title, action: () => void onBookClick(book) })
    }
  }
  if (!isVstoEnvironment) {
    items.push({ type: 'separator' })
    items.push({ type: 'checkbox', label: t('bookView.related.splitView'), title: t('bookView.related.splitViewHint'), checked: relatedSplitView.value, onChange: (on) => { relatedSplitView.value = on } })
  }
  return submenuRow(t('bookView.related.title'), IconLibrary16Regular, items, { onOpen: () => void fetchSections() })
}
defineExpose({ moreMenuRow })

// ── Opening a book ────────────────────────────────────────────────────────────

const openingBookId = ref<number | null>(null)

/** Ctrl+click (or Cmd): open the other way this once. Not in the Word pane. */
async function onBookClick(book: RelatedBook, event?: MouseEvent) {
  const other = !isVstoEnvironment && !!event && (event.ctrlKey || event.metaKey)
  const beside = !isVstoEnvironment && relatedSplitView.value !== other
  if (openingBookId.value != null || props.bookId == null) return
  openingBookId.value = book.bookId
  const fromBookId = props.bookId
  const line = props.currentScrollLineIndex
  const topLineIndex = typeof line === 'function' ? line() : line
  setOpen(false)
  try {
    // A failed lookup still opens the book (at its start) rather than nothing.
    const target = await resolveRelatedTarget(fromBookId, topLineIndex, book).catch(logged('BookViewRelatedBooksDropdown: resolveRelatedTarget', null))
    const partial: Omit<Tab, 'id'> = {
      route: '/book-view',
      title: book.title,
      bookId: book.bookId,
      openTocLineIndex: target ?? undefined,
    }
    if (beside) openBeside(partial)
    else paneNavigation.openTab(partial)
  } finally {
    openingBookId.value = null
  }
}

/** In the other pane of this tab; a PDF there with unsaved edits asks first. */
function openBeside(partial: Parameters<typeof tabStore.showBeside>[1]) {
  const tabId = paneNavigation.activeTabId
  const tab = tabStore.tabs.find((t) => t.id === tabId)
  const otherId = tab?.splitOf ?? (tab ? tabStore.splitPaneOf(tab.id)?.id : undefined)
  const show = () => tabStore.showBeside(tabId, partial)
  if (otherId && tabStore.guardPdfLeave(otherId, show)) return
  show()
}
</script>

<template>
  <div class="related-books-wrapper">
    <button
      ref="toggleButtonRef"
      :class="{ active: isOpen }"
      :title="$t('bookView.related.title')"
      @click="toggleOpen"
    >
      <IconLibrary16Regular />
    </button>

    <div v-if="isOpen" ref="dropdownRef" class="related-books-dropdown" :class="dropdownPositionClass">
      <div v-if="sections == null" class="loading-message">{{ $t('bookView.related.scanning') }}</div>
      <div v-else-if="sections.length === 0" class="empty-message">{{ $t('bookView.related.empty') }}</div>
      <template v-else v-for="section in sections" :key="sectionKey(section)">
        <div class="section-caption">{{ sectionCaption(section) }}</div>
        <button
          v-for="book in section.books"
          :key="book.bookId"
          class="book-row"
          :disabled="openingBookId === book.bookId"
          @click="onBookClick(book, $event)"
        >
          {{ book.title }}
        </button>
      </template>
      <label v-if="!isVstoEnvironment" class="split-switch" :title="$t('bookView.related.splitViewHint')">
        <input v-model="relatedSplitView" type="checkbox" role="switch" class="switch" />
        <span>{{ $t('bookView.related.splitView') }}</span>
      </label>
    </div>
  </div>
</template>

<style scoped>
.related-books-wrapper {
  position: relative;
}

/* ── Toggle button — inherits toolbar button styles from main.css ── */
button {
  display: flex;
  align-items: center;
  justify-content: center;
  /* The toolbar's button size, not a copy of what it happened to be: the overflow
     arithmetic charges every pinned control one of these, so a button that is its own size
     makes the toolbar believe it has room it does not have. */
  width: var(--toolbar-button-size);
  height: var(--toolbar-button-size);
  padding: 6px;
  border-radius: 4px;
  flex-shrink: 0;
}
button.active {
  color: var(--accent-color);
}

/* ── Dropdown panel ── */
.related-books-dropdown {
  cursor: default; /* not the toolbar's grab cursor: dragging belongs to the bar only */
  position: absolute;
  min-width: 180px;
  max-width: 300px;
  max-height: 320px;
  overflow-y: auto;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.25);
  z-index: 100;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
}

/* ── Positioning based on toolbar position ── */
.dropdown-top {
  top: calc(100% + 4px);
  inset-inline-start: 0;
}

.dropdown-bottom {
  bottom: calc(100% + 4px);
  inset-inline-start: 0;
}

.dropdown-left {
  top: 0;
  inset-inline-end: calc(100% + 4px);
}

.dropdown-right {
  top: 0;
  inset-inline-start: calc(100% + 4px);
}

.empty-message {
  padding: 6px 10px;
  font-size: 12px;
  color: var(--text-secondary);
}

.loading-message {
  padding: 6px 10px;
  font-size: 12px;
  color: var(--text-secondary);
}

/* ── Section captions ── */
.section-caption {
  padding: 4px 10px 2px;
  font-size: 10px;
  color: var(--text-secondary);
  user-select: none;
  pointer-events: none;
}
.section-caption:not(:first-child) {
  border-top: 1px solid var(--border-color);
  margin-top: 2px;
  padding-top: 6px;
}

/* ── "Open in split view" switch: stays in view at the foot ── */
.split-switch {
  position: sticky;
  bottom: 0;
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  padding: 0 10px;
  font-size: 12px;
  color: var(--text-secondary);
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
  cursor: pointer;
}
.split-switch span {
  flex: 1;
}

/* ── Book rows ── */
.book-row {
  display: block;
  width: 100%;
  height: 28px;
  padding: 0 10px;
  text-align: start;
  font-size: 12px;
  color: var(--text-primary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  border-radius: 0;
}
.book-row:hover {
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}
.book-row:active {
  background: color-mix(in srgb, var(--text-primary) 10%, transparent);
}
.book-row:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
</style>
