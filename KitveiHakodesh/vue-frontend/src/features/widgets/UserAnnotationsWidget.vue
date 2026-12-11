<script setup lang="ts">
/**
 * The notes and highlights of every book, in one widget: two tabs (notes, highlights), newest
 * first, read one page at a time from Core (getUserAnnotationListPage - never the whole list).
 * Notes: search in the note and its quote; highlights: one color. Both: a creation date range.
 * Each row: open in its book, edit (a note's text, a highlight's color) and delete.
 * Notes kept in Otzaria's shared file are not listed (Core lists ours only).
 */
import { computed, ref, watch } from 'vue'
import { watchDebounced } from '@vueuse/core'
import { t } from '@/i18n'
import {
  getUserAnnotationListPage, updateUserNote, deleteUserNote, applyUserHighlightEdits, userNotesRevision,
  type UserAnnotationListRow,
} from '@/webview-host/userSettingsDb'
import { HIGHLIGHT_COLORS_LIST, highlightColorToThemeColor, argbToCssColor } from '@/features/book-view/lines/bookViewAnnotationColors'
import { annotationRangeText } from '@/features/book-view/lines/useBookViewLineRenderer'
import { useHostSearchStore } from '@/stores/hostSearchStore'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'

const hostWindow = useHostWindow()

const PAGE_SIZE = 50

type Kind = 'notes' | 'highlights'
const kind = ref<Kind>('notes')
const search = ref('')
const fromDate = ref('')
const toDate = ref('')
const color = ref<number | null>(null)

const rows = ref<UserAnnotationListRow[]>([])
const total = ref(0)
const colorsInUse = ref<number[]>([])
const loading = ref(false)
const failed = ref(false)
const editingId = ref<number | null>(null)
const editText = ref('')
const confirmDeleteId = ref<number | null>(null)
const colorPickerId = ref<number | null>(null)
let loadToken = 0

/** yyyy-mm-dd (the date input) to local midnight in ms; end = the day's last ms. */
function dayToMs(day: string, end: boolean): number {
  if (!day) return 0
  const [y, m, d] = day.split('-').map(Number)
  const date = new Date(y!, m! - 1, d!)
  return end ? date.getTime() + 86_400_000 - 1 : date.getTime()
}

async function load(append = false) {
  const token = ++loadToken
  loading.value = true
  failed.value = false
  try {
    const page = await getUserAnnotationListPage({
      kind: kind.value,
      search: kind.value === 'notes' ? search.value : '',
      color: kind.value === 'highlights' ? color.value : null,
      from: dayToMs(fromDate.value, false),
      to: dayToMs(toDate.value, true),
      offset: append ? rows.value.length : 0,
      limit: PAGE_SIZE,
    })
    if (token !== loadToken) return
    rows.value = append ? [...rows.value, ...page.rows] : page.rows
    total.value = page.total
    colorsInUse.value = page.colors ?? []
  } catch (error) {
    if (token !== loadToken) return
    console.error('Reading the notes and highlights list failed', error)
    failed.value = true
    if (!append) { rows.value = []; total.value = 0 }
  } finally {
    if (token === loadToken) loading.value = false
  }
}

watch([kind, fromDate, toDate, color], () => void load(), { immediate: true })
watchDebounced(search, () => void load(), { debounce: 250 })
// A note added, edited or deleted elsewhere (a book view): read the list again.
// Our own delete or edit already updated the rows (ownChange): no reload, the loaded pages stay.
let ownChange = false
watch(userNotesRevision, () => {
  if (ownChange) { ownChange = false; return }
  if (kind.value === 'notes' && editingId.value === null) void load()
})

function switchKind(next: Kind) {
  if (kind.value === next) return
  editingId.value = null
  confirmDeleteId.value = null
  colorPickerId.value = null
  kind.value = next
}

const hasMore = computed(() => rows.value.length < total.value)
const dateFormat = new Intl.DateTimeFormat('he-IL', { day: 'numeric', month: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' })
function formatDate(ms: number): string { return ms > 0 ? dateFormat.format(new Date(ms)) : '' }

function highlightText(row: UserAnnotationListRow): string {
  return row.lineContent ? annotationRangeText(row.lineContent, row.startOffset, row.endOffset) : ''
}

const colorChoices = computed(() => {
  const all = [...HIGHLIGHT_COLORS_LIST]
  for (const c of colorsInUse.value) if (!all.includes(c)) all.push(c)
  return all
})

async function openInBook(row: UserAnnotationListRow) {
  const opened = await useHostSearchStore().openBookLink({ scheme: 'otzaria', bookId: row.bookId, lineId: row.lineId })
  if (!opened) hostWindow.alert(t('layout.widgets.annotations.notInLibrary'))
}

function startEdit(row: UserAnnotationListRow) {
  confirmDeleteId.value = null
  editingId.value = row.id
  editText.value = row.note
}

async function saveEdit(row: UserAnnotationListRow) {
  const text = editText.value
  try {
    ownChange = true
    const updatedAt = await updateUserNote(row.id, text)
    row.note = text
    row.updatedAt = updatedAt
    editingId.value = null
  } catch (error) {
    console.error('Saving the note failed', error)
    hostWindow.alert(t('layout.widgets.annotations.loadFailed'))
  }
}

async function confirmDelete(row: UserAnnotationListRow) {
  try {
    if (kind.value === 'notes') { ownChange = true; await deleteUserNote(row.id) }
    else await applyUserHighlightEdits([{ kind: 'delete', id: row.id }])
    confirmDeleteId.value = null
    rows.value = rows.value.filter((r) => r.id !== row.id)
    total.value = Math.max(0, total.value - 1)
  } catch (error) {
    console.error('Deleting failed', error)
    hostWindow.alert(t('layout.widgets.annotations.loadFailed'))
  }
}

async function setColor(row: UserAnnotationListRow, colorArgb: number) {
  colorPickerId.value = null
  if (colorArgb === row.colorArgb) return
  try {
    await applyUserHighlightEdits([{ kind: 'update', id: row.id, startOffset: row.startOffset, endOffset: row.endOffset, colorArgb }])
    row.colorArgb = colorArgb
    if (color.value !== null && color.value !== colorArgb) void load()
  } catch (error) {
    console.error('Changing the color failed', error)
    hostWindow.alert(t('layout.widgets.annotations.loadFailed'))
  }
}
</script>

<template>
  <div class="annotations-widget" dir="rtl" data-testid="user-annotations-widget">
    <div class="annotations-tabs" role="tablist">
      <button role="tab" :aria-selected="kind === 'notes'" :class="{ active: kind === 'notes' }" data-testid="annotations-tab-notes" @click="switchKind('notes')">
        {{ t('layout.widgets.annotations.notes') }}
      </button>
      <button role="tab" :aria-selected="kind === 'highlights'" :class="{ active: kind === 'highlights' }" data-testid="annotations-tab-highlights" @click="switchKind('highlights')">
        {{ t('layout.widgets.annotations.highlights') }}
      </button>
    </div>

    <div class="annotations-filters">
      <input
        v-if="kind === 'notes'" v-model="search" type="search" class="annotations-search"
        :placeholder="t('layout.widgets.annotations.search')" data-testid="annotations-search"
      >
      <div v-else class="annotations-colors">
        <button class="color-chip all" :class="{ active: color === null }" @click="color = null">{{ t('layout.widgets.annotations.allColors') }}</button>
        <button
          v-for="c in colorsInUse" :key="c" class="color-chip" :class="{ active: color === c }"
          :style="{ background: argbToCssColor(c) }" :title="argbToCssColor(c)" @click="color = c"
        />
      </div>
      <div class="annotations-dates">
        <label>{{ t('layout.widgets.annotations.from') }} <input v-model="fromDate" type="date" data-testid="annotations-from"></label>
        <label>{{ t('layout.widgets.annotations.to') }} <input v-model="toDate" type="date" data-testid="annotations-to"></label>
        <button v-if="fromDate || toDate" class="link-button" @click="fromDate = ''; toDate = ''">{{ t('layout.widgets.annotations.clearDates') }}</button>
      </div>
      <div class="annotations-count" data-testid="annotations-count">{{ t('layout.widgets.annotations.count', { n: total }) }}</div>
    </div>

    <div class="annotations-list">
      <div v-if="failed" class="annotations-message">{{ t('layout.widgets.annotations.loadFailed') }}</div>
      <div v-else-if="!loading && rows.length === 0" class="annotations-message">{{ t('layout.widgets.annotations.empty') }}</div>

      <div v-for="row in rows" :key="row.id" class="annotation-row" data-testid="annotation-row">
        <div class="annotation-head">
          <span class="annotation-book">{{ row.bookTitle || '#' + row.bookId }}</span>
          <span class="annotation-date">{{ formatDate(row.createdAt) }}</span>
        </div>

        <template v-if="kind === 'notes'">
          <div v-if="row.quote" class="annotation-quote">{{ row.quote }}</div>
          <div v-if="editingId === row.id" class="annotation-edit">
            <textarea v-model="editText" rows="4" data-testid="annotation-edit-text" @keydown.ctrl.enter="saveEdit(row)" @keydown.esc="editingId = null" />
            <div class="annotation-actions">
              <button class="primary" data-testid="annotation-save" @click="saveEdit(row)">{{ t('layout.widgets.annotations.save') }}</button>
              <button @click="editingId = null">{{ t('layout.widgets.annotations.cancel') }}</button>
            </div>
          </div>
          <div v-else class="annotation-note" :class="{ empty: !row.note }" data-testid="annotation-note">{{ row.note || t('layout.widgets.annotations.emptyNote') }}</div>
        </template>
        <div v-else class="annotation-highlight" :style="{ background: highlightColorToThemeColor(row.colorArgb) }">
          {{ highlightText(row) || t('layout.widgets.annotations.noText') }}
        </div>

        <div v-if="confirmDeleteId === row.id" class="annotation-actions confirm">
          <span>{{ t('layout.widgets.annotations.confirmDelete') }}</span>
          <button class="danger" data-testid="annotation-confirm-delete" @click="confirmDelete(row)">{{ t('layout.widgets.annotations.delete') }}</button>
          <button @click="confirmDeleteId = null">{{ t('layout.widgets.annotations.cancel') }}</button>
        </div>
        <div v-else-if="editingId !== row.id" class="annotation-actions">
          <button data-testid="annotation-open" @click="openInBook(row)">{{ t('layout.widgets.annotations.open') }}</button>
          <button v-if="kind === 'notes'" data-testid="annotation-edit" @click="startEdit(row)">{{ t('layout.widgets.annotations.edit') }}</button>
          <button v-else data-testid="annotation-color" @click="colorPickerId = colorPickerId === row.id ? null : row.id">{{ t('layout.widgets.annotations.changeColor') }}</button>
          <button data-testid="annotation-delete" @click="confirmDeleteId = row.id; editingId = null">{{ t('layout.widgets.annotations.delete') }}</button>
        </div>
        <div v-if="colorPickerId === row.id" class="annotations-colors">
          <button
            v-for="c in colorChoices" :key="c" class="color-chip" :class="{ active: row.colorArgb === c }"
            :style="{ background: argbToCssColor(c) }" @click="setColor(row, c)"
          />
        </div>
      </div>

      <div v-if="loading" class="annotations-message">{{ t('layout.widgets.annotations.loading') }}</div>
      <button v-else-if="hasMore" class="annotations-more" data-testid="annotations-more" @click="load(true)">{{ t('layout.widgets.annotations.more') }}</button>
    </div>
  </div>
</template>

<style scoped>
.annotations-widget { display: flex; flex-direction: column; height: 100%; min-height: 0; font-size: 13px; }
.annotations-tabs { display: flex; border-bottom: 1px solid var(--border-color, rgba(128,128,128,.3)); }
.annotations-tabs button { flex: 1; padding: 6px; background: none; border: none; border-bottom: 2px solid transparent; color: inherit; cursor: pointer; }
.annotations-tabs button.active { border-bottom-color: var(--accent-color, #0f6cbd); font-weight: 600; }
.annotations-filters { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; }
.annotations-search { width: 100%; box-sizing: border-box; padding: 4px 6px; }
.annotations-dates { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
.annotations-dates input { font: inherit; }
.annotations-count { opacity: .7; font-size: 12px; }
.annotations-colors { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.color-chip { width: 20px; height: 20px; border-radius: 50%; border: 2px solid transparent; cursor: pointer; padding: 0; }
.color-chip.all { width: auto; border-radius: 10px; padding: 0 8px; background: none; border-color: rgba(128,128,128,.4); color: inherit; }
.color-chip.active { border-color: var(--accent-color, #0f6cbd); }
.annotations-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 10px 10px; }
.annotations-message { padding: 16px; text-align: center; opacity: .7; }
.annotation-row { padding: 8px 0; border-bottom: 1px solid rgba(128,128,128,.2); display: flex; flex-direction: column; gap: 4px; }
.annotation-head { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; }
.annotation-book { font-weight: 600; }
.annotation-date { opacity: .65; white-space: nowrap; }
.annotation-quote { opacity: .75; border-inline-start: 3px solid rgba(128,128,128,.4); padding-inline-start: 6px; display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.annotation-note { white-space: pre-wrap; }
.annotation-note.empty { opacity: .5; }
.annotation-highlight { padding: 2px 4px; border-radius: 3px; display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.annotation-edit textarea { width: 100%; box-sizing: border-box; font: inherit; }
.annotation-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.annotation-actions button, .annotations-more, .link-button { font: inherit; font-size: 12px; padding: 2px 8px; cursor: pointer; background: none; border: 1px solid rgba(128,128,128,.4); border-radius: 4px; color: inherit; }
.annotation-actions button.primary { background: var(--accent-color, #0f6cbd); color: #fff; border-color: transparent; }
.annotation-actions button.danger { background: #c42b1c; color: #fff; border-color: transparent; }
.annotations-more { display: block; margin: 10px auto; }
.link-button { border: none; text-decoration: underline; }
</style>
