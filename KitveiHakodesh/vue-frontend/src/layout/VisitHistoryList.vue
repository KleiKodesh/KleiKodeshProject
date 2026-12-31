<script setup lang="ts">
/**
 * The history, as Chrome's history page (chrome/browser/resources/history, 2e1ddd3dc1) in a dropdown: a search box, the
 * visits newest first under their day, and for each a check box, its time, icon, title, place and a menu.
 * The title opens it; a click elsewhere on the row selects it (history_item.ts onRowClick_), Shift selects up to it.
 * With rows selected the search box gives way to the selection bar (history_toolbar.html.ts).
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useDebounceFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import { WindowedScroller, type WindowedScrollerApi } from 'vue-windowed-scroller'
import { IconDelete16Regular, IconDismiss16Regular, IconMoreVertical20Regular } from '@iconify-prerendered/vue-fluent'
import AppSelect, { type AppSelectOption } from '@/components/AppSelect.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import ContextMenu, { type ContextMenuItem } from '@/components/ContextMenu.vue'
import { wantsNewTab, withNewTabHint } from '@/composables/useOpenInNewTab'
import SidePanelSearchBar from '@/components/SidePanelSearchBar.vue'
import { displayHost } from '@/features/websites/websitesList'
import { homeRecentTitle } from '@/features/home/useHomeHistoryCards'
import { HOME_CARD_PATH_SEPARATOR } from '@/features/home/homeResumePath'
import { uiLanguage } from '@/i18n'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import type { RecentLocation } from '@/stores/recentLocations'
import { useTabStore, type Tab } from '@/stores/tabStore'
import { deleteVisitRows, deleteVisitsSince, readVisits, VISIT_HISTORY_DB, type Visit, type VisitReader } from '@/stores/visitHistory'
import { boldParts, dayStart, hasTimeGapAfter } from '@/stores/visitHistoryRules'
import { logError } from '@/utils/errorLog'
import { hasTabStrip } from '@/webview-host/tabMode'
import { onSharedChange } from '@/webview-host/sharedData'
import AppTabIcon from './AppTabIcon.vue'

const emit = defineEmits<{ open: [visits: Visit[], openInNewTab: boolean] }>()

const { t } = useI18n()
const tabStore = useTabStore()
const pathDisplay = useLocalPathDisplayStore()

// ── Reading: a page at a time, the next one when the rows on screen come near the end ──

/** Fewer rows than this may not fill the list, so it would never be scrolled for more (loadMoreIfListNotScrollable_). */
const FILLS_LIST = 30
const rows = shallowRef<Visit[]>([])
const typed = ref('')
/** The query the rows on screen answer. */
const query = ref('')
const isRead = ref(false)
const listKey = ref(0)
const scroller = ref<WindowedScrollerApi | null>(null)
const searchBox = ref<HTMLInputElement | null>(null)
let reader: VisitReader | null = null
let isReading = false

async function readMore(from: VisitReader): Promise<void> {
  if (isReading || from.finished()) return
  isReading = true
  try {
    do {
      const more = await from.next()
      if (!more || from !== reader) return
      rows.value = [...rows.value, ...more]
      requestPaths(more)
    } while (rows.value.length < FILLS_LIST && !from.finished())
  } catch (e) {
    logError('visitHistory: read', e)
  } finally {
    if (from === reader) { isReading = false; isRead.value = true }
  }
}

/** Reads the list anew, for `text`; the rows on screen stay until the new ones are here. */
async function restart(text: string): Promise<void> {
  reader?.cancel()
  const fresh = readVisits(text)
  reader = fresh
  isReading = true
  let first: Visit[] | null = []
  try {
    first = await fresh.next()
  } catch (e) {
    logError('visitHistory: read', e)
  }
  if (!first || fresh !== reader) return
  isReading = false
  isRead.value = true
  selected.value = new Set()
  lastSelected = -1
  query.value = text
  rows.value = first
  listKey.value++
  requestPaths(first)
  if (first.length < FILLS_LIST) void readMore(fresh)
}

async function ensureRows(_start: number, end: number): Promise<void> {
  if (reader && end >= rows.value.length - FILLS_LIST) void readMore(reader)
}

const searchSoon = useDebounceFn(() => { if (typed.value.trim() !== query.value) void restart(typed.value.trim()) }, 200)
watch(typed, () => void searchSoon())

onMounted(() => {
  void restart('')
  searchBox.value?.focus()
})
// Deleted in another window or in Word: read anew, unless rows are selected (history_list.ts onHistoryDeleted_).
let stopListening = () => {}
onMounted(() => {
  stopListening = onSharedChange(VISIT_HISTORY_DB, () => { if (!selected.value.size) void restart(query.value) })
})
onBeforeUnmount(() => {
  stopListening()
  reader?.cancel()
})

// ── What a row shows ──

const locale = uiLanguage === 'he' ? 'he-IL' : 'en-US'
const timeFormat = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' })
const shortDateFormat = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' })
const fullDateFormat = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })

/** "Today - Wednesday, ..." (browsing_history_handler.cc HistoryEntryToMojom). */
function dayTitle(time: number): string {
  const date = fullDateFormat.format(time)
  const today = dayStart(Date.now())
  if (dayStart(time) === today) return `${t('layout.history.today')} - ${date}`
  if (dayStart(time) === dayStart(today - 1)) return `${t('layout.history.yesterday')} - ${date}`
  return date
}

/** The card's title over its first row: the day, or in a search how many were found. '' for the other rows. */
function cardTitle(index: number): string {
  if (query.value) {
    if (index > 0) return ''
    const n = rows.value.length
    return n === 1 ? t('layout.history.foundOne', { q: query.value }) : t('layout.history.found', { n, q: query.value })
  }
  const row = rows.value[index]!
  const previous = rows.value[index - 1]
  return !previous || dayStart(previous.time) !== dayStart(row.time) ? dayTitle(row.time) : ''
}

const titleOf = (visit: Visit) => homeRecentTitle(visit as unknown as RecentLocation)
const asTab = (visit: Visit) => ({ ...visit, id: '' }) as Tab

function placeOf(visit: Visit): string {
  if (visit.route === '/web-view' && visit.webUrl) return displayHost(visit.webUrl)
  if (visit.categoryPath?.length) return visit.categoryPath.join(HOME_CARD_PATH_SEPARATOR)
  return pathDisplay.pathOf(visit.localFilePath, false) || visit.localFilePath || ''
}

function requestPaths(visits: Visit[]): void {
  const files = visits.filter((visit) => visit.localFilePath)
  if (files.length) void pathDisplay.request(files.map((visit) => ({ path: visit.localFilePath, isFolder: false })))
}

// ── Selection ──

const selected = ref(new Set<number>())
let lastSelected = -1

function toggleRow(index: number, isRange: boolean): void {
  const next = new Set(selected.value)
  const isOn = !next.has(index)
  const from = isRange && lastSelected !== -1 ? Math.min(index, lastSelected) : index
  const to = isRange && lastSelected !== -1 ? Math.max(index, lastSelected) : index
  for (let i = from; i <= to; i++) {
    if (isOn) next.add(i)
    else next.delete(i)
  }
  selected.value = next
  lastSelected = index
}

function clearSelection(): void {
  selected.value = new Set()
}
const selectedVisits = () => [...selected.value].sort((a, b) => a - b).map((index) => rows.value[index]!)

// ── Deleting ──

const isConfirmingSelected = ref(false)
const isDeleting = ref(false)

async function deleteRows(indexes: number[]): Promise<void> {
  if (isDeleting.value) return
  isDeleting.value = true
  const list = rows.value
  const gone = new Set(indexes)
  try {
    tabStore.forgetDeletedVisits(await deleteVisitRows(indexes.map((index) => list[index]!)))
  } catch (e) {
    logError('visitHistory: delete', e)
    return
  } finally {
    isDeleting.value = false
  }
  clearSelection()
  lastSelected = -1
  // The list was read anew meanwhile: it is already without them.
  if (!list.every((row, i) => rows.value[i] === row)) return
  for (const index of [...gone].sort((a, b) => b - a)) scroller.value?.replaceRows(index, 1, 0)
  rows.value = rows.value.filter((_, index) => !gone.has(index))
  if (reader && rows.value.length < FILLS_LIST) void readMore(reader)
}

function confirmDeleteSelected(): void {
  isConfirmingSelected.value = false
  void deleteRows([...selected.value])
}

type Range = '15m' | 'hour' | 'day' | 'week' | '4weeks' | 'all'
const HOUR = 3_600_000
const RANGE_MS: Record<Range, number> = { '15m': HOUR / 4, hour: HOUR, day: 24 * HOUR, week: 168 * HOUR, '4weeks': 672 * HOUR, all: Infinity }
const rangeOptions = computed<AppSelectOption<Range>[]>(() => [
  { value: '15m', label: t('layout.history.last15Minutes') },
  { value: 'hour', label: t('layout.history.lastHour') },
  { value: 'day', label: t('layout.history.lastDay') },
  { value: 'week', label: t('layout.history.lastWeek') },
  { value: '4weeks', label: t('layout.history.last4Weeks') },
  { value: 'all', label: t('layout.history.allTime') },
])
const isChoosingRange = ref(false)
/** Chrome's default (browsing_data pref_names.cc: LAST_HOUR). */
const range = ref<Range>('hour')

async function deleteRange(): Promise<void> {
  isChoosingRange.value = false
  try {
    tabStore.forgetDeletedVisits(await deleteVisitsSince(Math.max(0, Date.now() - RANGE_MS[range.value])))
  } catch (e) {
    logError('visitHistory: delete range', e)
  }
  await restart(query.value)
}

// ── A row's menu ──

const menu = ref<InstanceType<typeof ContextMenu> | null>(null)
/** The visit, not its row: the list may be read anew under the open menu. */
const menuVisit = shallowRef<Visit | null>(null)
const menuItems = computed<ContextMenuItem[]>(() => {
  const visit = menuVisit.value
  if (!visit) return []
  const host = visit.route === '/web-view' && visit.webUrl ? displayHost(visit.webUrl) : ''
  return [
    ...(host && query.value !== host ? [{ label: t('layout.history.moreFromSite'), action: () => { typed.value = host } }] : []),
    { label: t('layout.history.remove'), disabled: isDeleting.value, action: () => removeVisit(visit) },
  ]
})

function removeVisit(visit: Visit): void {
  const index = rows.value.findIndex((row) => row.time === visit.time)
  if (index >= 0) void deleteRows([index])
}

async function openMenu(event: MouseEvent, index: number): Promise<void> {
  const button = (event.currentTarget as HTMLElement).getBoundingClientRect()
  menuVisit.value = rows.value[index]!
  await nextTick()
  void menu.value?.showAtPosition(button.left, button.bottom, button.right)
}

// ── Keys (app.ts onKeyDown_) ──

/** Returns whether the key was the list's own. */
function onKey(e: KeyboardEvent): boolean {
  const isTyping = (e.target as HTMLElement | null)?.matches?.('input[type="search"]') ?? false
  const hasModifier = e.ctrlKey || e.altKey || e.shiftKey || e.metaKey
  if ((e.key === 'Delete' || e.key === 'Backspace') && !hasModifier && !isTyping && selected.value.size) {
    if (!isDeleting.value) isConfirmingSelected.value = true
    return true
  }
  if (e.code === 'KeyA' && e.ctrlKey && !e.altKey && !e.shiftKey && !isTyping) {
    selected.value = selected.value.size === rows.value.length ? new Set() : new Set(rows.value.keys())
    return true
  }
  if (e.code === 'Escape' && selected.value.size) {
    clearSelection()
    return true
  }
  return false
}
defineExpose({ onKey })

const rowsVersion = computed(() => [rows.value, selected.value, query.value])
</script>

<template>
  <div class="visit-history">
    <div v-if="selected.size" class="visit-history-selection">
      <button type="button" class="visit-history-icon-btn" :title="t('layout.history.cancel')" @click="clearSelection"><IconDismiss16Regular /></button>
      <span class="visit-history-count" aria-live="polite">{{ t('layout.history.selected', { n: selected.size }) }}</span>
      <button type="button" class="app-pill" :disabled="isDeleting || (selected.size > 1 && !hasTabStrip())" @click="emit('open', selectedVisits(), true)">{{ t('layout.history.open') }}</button>
      <button type="button" class="app-pill" :disabled="isDeleting" @click="isConfirmingSelected = true">{{ t('layout.history.delete') }}</button>
    </div>
    <div v-else class="visit-history-top">
      <SidePanelSearchBar class="visit-history-search">
        <input ref="searchBox" v-model="typed" type="search" :placeholder="t('layout.history.search')" :aria-label="t('layout.history.search')">
      </SidePanelSearchBar>
      <button type="button" class="visit-history-icon-btn" :title="t('layout.history.deleteHistory')" :aria-label="t('layout.history.deleteHistory')" @click="isChoosingRange = true"><IconDelete16Regular /></button>
    </div>

    <WindowedScroller
      v-if="rows.length"
      :key="listKey"
      ref="scroller"
      class="visit-history-list"
      thin
      :count="rows.length"
      :ensure-rows="ensureRows"
      :row-source-version="rowsVersion"
    >
      <template #row="{ index }">
        <div v-for="visit in rows.slice(index, index + 1)" :key="visit.time" class="visit-history-item">
          <div v-if="cardTitle(index)" class="visit-history-day" role="heading" aria-level="2">{{ cardTitle(index) }}</div>
          <div class="visit-history-row" :class="{ selected: selected.has(index) }" @mousedown="$event.shiftKey && $event.preventDefault()" @click="toggleRow(index, $event.shiftKey)">
            <input type="checkbox" class="visit-history-check" :checked="selected.has(index)" :aria-label="titleOf(visit)" @click.stop="toggleRow(index, $event.shiftKey)">
            <span class="visit-history-time" :title="new Date(visit.time).toLocaleString(locale)">{{ query ? shortDateFormat.format(visit.time) : timeFormat.format(visit.time) }}</span>
            <button type="button" class="visit-history-link" :title="withNewTabHint(titleOf(visit))" @click.stop="emit('open', [visit], wantsNewTab($event))" @auxclick.stop="$event.button === 1 && emit('open', [visit], wantsNewTab($event))">
              <AppTabIcon :tab="asTab(visit)" />
              <span class="visit-history-title" dir="auto"><component :is="part.bold ? 'b' : 'span'" v-for="(part, i) in boldParts(titleOf(visit), query)" :key="i">{{ part.text }}</component></span>
            </button>
            <span class="visit-history-place" dir="auto" :title="placeOf(visit)">{{ placeOf(visit) }}</span>
            <button type="button" class="visit-history-icon-btn" aria-haspopup="menu" :title="t('layout.history.actions')" @click.stop="openMenu($event, index)"><IconMoreVertical20Regular /></button>
          </div>
          <div v-if="hasTimeGapAfter(rows, index, !!query)" class="visit-history-gap" />
        </div>
      </template>
    </WindowedScroller>
    <div v-else-if="isRead" class="visit-history-empty">{{ query ? t('layout.history.noSearchResults') : t('layout.history.empty') }}</div>

    <ContextMenu ref="menu" :items="menuItems" />
    <ConfirmDialog
      v-if="isConfirmingSelected"
      :title="t('layout.history.deleteSelectedTitle')"
      :desc="t('layout.history.deleteSelectedText')"
      :confirm-label="t('layout.history.delete')"
      take-focus
      @confirm="confirmDeleteSelected"
      @cancel="isConfirmingSelected = false"
    />
    <ConfirmDialog
      v-if="isChoosingRange"
      :title="t('layout.history.deleteHistory')"
      :confirm-label="t('layout.history.delete')"
      take-focus
      @confirm="deleteRange"
      @cancel="isChoosingRange = false"
    >
      <!-- Enter picks in the open list; it must not reach the dialog, where it confirms. -->
      <label class="visit-history-range" @keydown.enter.stop>{{ t('layout.history.timeRange') }}<AppSelect v-model="range" :options="rangeOptions" /></label>
    </ConfirmDialog>
  </div>
</template>

<style scoped>
.visit-history {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  padding: 4px;
}
.visit-history-top,
.visit-history-selection {
  display: flex;
  align-items: center;
  gap: 6px;
  height: 36px;
  flex-shrink: 0;
  padding-inline-end: 6px;
}
.visit-history-selection {
  padding-inline-start: 6px;
}
.visit-history-search,
.visit-history-count {
  flex: 1;
  min-width: 0;
}
.visit-history-search input {
  flex: 1;
  width: 0;
  min-width: 0;
  user-select: text;
}
.visit-history-count {
  font-size: 12.5px;
}
.visit-history-list {
  flex: 1;
  min-height: 0;
}
/* Chrome's day card: its title with a line under it (shared_style.css .card-title). */
.visit-history-day {
  margin-bottom: 4px;
  padding: 12px 10px 6px;
  border-bottom: 1px solid var(--border-color);
  font-size: 13px;
  font-weight: 600;
}
.visit-history-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 32px;
  padding-inline: 8px 4px;
  border-radius: 6px;
  font-size: 12.5px;
}
.visit-history-row:hover,
.visit-history-row.selected {
  background: var(--hover-bg);
}
.visit-history-check {
  flex-shrink: 0;
  margin: 0;
  accent-color: var(--accent-color);
}
.visit-history-time {
  flex-shrink: 0;
  min-width: 42px;
  font-size: 11.5px;
  color: var(--text-secondary);
}
.visit-history-link {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 1 auto;
  min-width: 60px;
  height: 100%;
  padding: 0;
  border: none;
  background: none;
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.visit-history-link:hover .visit-history-title {
  text-decoration: underline;
}
.visit-history-title,
.visit-history-place {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
.visit-history-place {
  flex: 1 1 0;
  min-width: 0;
  font-size: 11.5px;
  color: var(--text-secondary);
}
/* A pause in the reading (history_item.css #time-gap-separator). */
.visit-history-gap {
  height: 12px;
  margin-inline-start: 50px;
  border-inline-start: 1px solid var(--text-secondary);
  opacity: 0.6;
}
.visit-history-icon-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 24px;
  height: 24px;
  flex-shrink: 0;
  padding: 0;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--text-secondary);
  cursor: pointer;
}
.visit-history-icon-btn:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
}
.visit-history-empty {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  font-size: 13px;
  color: var(--text-secondary);
}
.visit-history-range {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
}
</style>
