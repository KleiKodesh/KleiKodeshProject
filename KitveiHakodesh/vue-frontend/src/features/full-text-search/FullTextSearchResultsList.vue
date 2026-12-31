<script setup lang="ts">
import { t } from '@/i18n'
import { sourceBookOf } from './noteIds'
import { bookCategoryPath } from '@/stores/bookSummaries'
import { ref, shallowRef, computed, watch, onBeforeUnmount, onScopeDispose } from 'vue'
import { IconSearchSparkle24Regular, IconEye24Regular, IconDismiss24Regular, IconArrowReset24Regular } from '@iconify-prerendered/vue-fluent'
import { useSettingsStore } from '@/stores/settingsStore'
import { registerPositionCapture } from '@/webview-host/persistenceFlush'
import { censorDivineNames } from '@/utils/censorDivineNames'
import type { WindowedScrollerApi, WindowedScrollerScrollToOptions } from 'vue-windowed-scroller'
import { wantsNewTab } from '@/composables/useOpenInNewTab'
import { useFullTextSearchPreview } from './useFullTextSearchPreview'
import { wantsPreviewToggle } from './resultsKeyboard'
import FullTextSearchBookInfo from './FullTextSearchBookInfo.vue'
import FullTextSearchResultPreview from './FullTextSearchResultPreview.vue'
import SearchResultRow from './SearchResultRow.vue'
import SearchResultsScroller from './SearchResultsScroller.vue'
import FullTextSearchSnippet, { shownSnippetHtml } from './FullTextSearchSnippet.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import { indexActivityText, type SemanticBuildProgress } from './indexActivityText'
import type { IndexingState } from './useFullTextSearchIndexingStatus'
import { INDEX_REBUILD_BUTTON_LABELS } from '@/composables/useSearchIndexStatus'
import { buildSelectedResultsHtml, resultReference } from './fullTextSearchResultsCopy'
import { ensureSnippets, snippetHtmlOf } from './fullTextSearchSnippets'
import { bookLibraryOf, bookTitleOf, tocPathOf } from './fullTextSearchReferences'
import type { FullTextSearchResult, SearchFailReason } from './fullTextSearchTypes'
import { teamimFontStyle } from '@/utils/teamimFont'
import SemanticGradeButtons from './semantic/SemanticGradeButtons.vue'
import { semanticGrades, semanticStatus, semanticSetConsent } from '@/webview-host/semanticApi'


const props = defineProps<{
  /** Grown IN PLACE while a search streams (its identity only changes on a rebuild):
   *  anything reading its length must depend on `resultsVersion`. */
  results: FullTextSearchResult[]
  /** Bumped on every change to `results`, in-place appends included. */
  resultsVersion: number
  /**
   * Bumped whenever the results array is REBUILT rather than appended to — a new
   * search, a sort change, or a book/@-token filter change. Row indexes address
   * different results after any of those, which the selection pins and the mounted
   * rows must know about; see useFullTextSearchFilters.filteredGeneration.
   */
  resultsGeneration: number
  searchQuery: string
  isSearching: boolean
  hasSearched: boolean
  searchError?: SearchFailReason | null
  /** Where the index stands: shown while a search waits for it, or when only the user can go on. */
  indexingState: IndexingState
  semanticBuild: SemanticBuildProgress | null
  /** The saved row the scroller is created at; undefined = none (row 0). */
  initialScrollIndex?: number
  initialScrollOffset?: number
  zoom?: number
}>()

const emit = defineEmits<{
  resultClick: [FullTextSearchResult, boolean?]
  saveScroll: [{ scrollIndex: number; scrollOffset: number }]
  openSettings: []
}>()

/** Searches cannot succeed until the user does something: what (done in Settings); null = nothing is asked. */
const userActionMessage = computed(() => {
  const state = props.indexingState
  if (state.dbNotFound) return t('fullTextSearch.error.dbNotFound')
  if (!state.buildFailed) return null
  if (state.failure === 'folderUnreachable') return t('composables.index.folderUnreachable')
  if (state.failure === 'sharedFolder') return t('fullTextSearch.error.indexFolderShared')
  return t('fullTextSearch.error.indexBuildFailed', { button: INDEX_REBUILD_BUTTON_LABELS.fullTextSearch })
})
const indexActivity = computed(() => indexActivityText(props.indexingState, props.semanticBuild))
const SEARCH_ERROR_MESSAGES: Record<Exclude<SearchFailReason, 'indexNotReady'>, string> = {
  indexMerging:  t('fullTextSearch.error.indexMerging'),
  searchFailed:  t('fullTextSearch.error.searchFailed'),
  semanticNotReady: t('fullTextSearch.error.semanticNotReady'),
}
const settingsStore = useSettingsStore()

/** Search by meaning alone grades its rows (a combined list is not graded: its lines are not all the model's). */
const gradesShown = computed(() => settingsStore.searchSemantic && !settingsStore.searchCombined)
// Semantic mode: the grades given for this query, shown on the rows' grade buttons.
const semanticGradeOf = ref(new Map<number, number>())
watch(() => [gradesShown.value, props.searchQuery, props.resultsGeneration] as const, async ([semantic, q]) => {
  semanticGradeOf.value = new Map()
  if (semantic && q) semanticGradeOf.value = await semanticGrades(q).catch(() => new Map<number, number>())
}, { immediate: true })
// Sending grades is off until the user agrees: asked once, on the first semantic results (user, 2026-12-08).
const askConsent = ref(false)
watch(() => gradesShown.value && props.results.length > 0 && props.resultsVersion >= 0, async (show) => {
  if (!show || askConsent.value) return
  const s = await semanticStatus().catch(() => null)
  askConsent.value = !!s && !s.feedback.asked
}, { immediate: true })
async function answerConsent(consent: boolean) {
  askConsent.value = false
  await semanticSetConsent(consent, false).catch(() => {/* asked again next time */})
}
function onSemanticGraded(lineId: number, grade: number | undefined) {
  const next = new Map(semanticGradeOf.value)
  if (grade === undefined) next.delete(lineId); else next.set(lineId, grade)
  semanticGradeOf.value = next
}

// The scrolling list itself (windowed rows, tooltips, selection pins, copy, keyboard) is the shared
// SearchResultsScroller; this component feeds it rows and decides what a row shows.
const shell = ref<InstanceType<typeof SearchResultsScroller> | null>(null)
const scroller = (): WindowedScrollerApi | null => shell.value?.scroller ?? null

/** The scrollbar label of a row the pointer reached that is not mounted: its title and path are fetched now. */
function requestLabelAt(index: number): Promise<void> {
  const result = shownResults.value[index]
  return result ? ensureSnippets([result]).catch(() => { /* the label shows what there is */ }) : Promise.resolve()
}

function labelAt(index: number): { bookTitle: string; path: string } {
  const result = shownResults.value[index]
  if (!result) return { bookTitle: '', path: '' }
  return { bookTitle: `${(index + 1).toLocaleString()}. ${bookTitleOf(result)}`, path: tocPathOf(result) ?? '' }
}

/**
 * The results the list SHOWS. Streamed appends pass straight through; a rebuild (new
 * sort, filter change: `resultsGeneration` bumps) is held back until the snippets of the
 * rows that will be on screen have arrived, then swaps in with one render — never a frame
 * of the new order's rows with their snippets still missing.
 */
const shownResults = shallowRef<FullTextSearchResult[]>(props.results)
const shownGeneration = ref(props.resultsGeneration)
// The shown array grows in place during a stream; this is its live length. While a
// rebuild is held back it is the OLD array's length, which no longer changes.
const shownCount = computed(() => { props.resultsVersion; return shownResults.value.length })
let swapToken = 0
watch(
  () => [props.results, props.resultsGeneration] as const,
  async ([results, generation]) => {
    const token = ++swapToken
    if (generation === shownGeneration.value) { shownResults.value = results; return }
    // The scroller keeps its window at the same INDEXES through a rebuild (it re-asks
    // its rows on `rowSourceVersion`), so those are the rows to warm — clamped to the
    // end when the new list is shorter than where the reader was.
    const range = scroller()?.renderedRange
    const visible = range ? Math.max(range.end - range.start, 1) : 0
    if (visible && results.length) {
      const end = Math.min(range!.end, results.length)
      const start = Math.max(0, Math.min(range!.start, end - visible))
      try { await ensureSnippets(results.slice(start, end)) } catch { /* show what there is */ }
    }
    if (token !== swapToken) return
    shownGeneration.value = generation
    shownResults.value = results
  },
)

// Headers only (the bar's toggle) with per-row flips; the flips start over on a new list or a new global choice.
const flippedRows = ref(new Set<number>())
watch(() => [settingsStore.searchHeadersOnly, shownGeneration.value] as const, () => { flippedRows.value = new Set() })
function isCollapsed(index: number): boolean { return settingsStore.searchHeadersOnly !== flippedRows.value.has(index) }
function flipRow(index: number) {
  const next = new Set(flippedRows.value)
  if (!next.delete(index)) next.add(index)
  flippedRows.value = next
}

function renderSnippet(snippet: string): string {
  if (!snippet) return snippet
  return censorDivineNames(snippet, settingsStore.censorOptions)
}

/**
 * The scroller's row source: a range's rows (snippet text, book title, TOC path - one
 * ftsResultRows call) are fetched before the range mounts, so every row arrives complete.
 *
 * Results stream in, so the scroller can ask for rows that are not there yet — a
 * scroller created at a saved row deep in the list asks for that row first. The
 * answer then waits for the stream to reach it (or to end short of it).
 */
async function ensureRows(start: number, end: number): Promise<void> {
  if (start >= shownCount.value) await whenRowHasArrived(start)
  const hits = shownResults.value.slice(start, end)
  scheduleLookahead(start, end)
  return ensureSnippets(hits)
}

/** Resolves once result `index` is in the list, or the search has ended without reaching it. */
function whenRowHasArrived(index: number): Promise<void> {
  const hasArrivedOrNeverWill = () =>
    shownCount.value > index || (props.hasSearched && !props.isSearching && shownCount.value > 0)
  if (hasArrivedOrNeverWill()) return Promise.resolve()
  return new Promise<void>((resolve) => {
    const stop = watch(hasArrivedOrNeverWill, (settled) => {
      if (!settled) return
      stop()
      resolve()
    })
  })
}

// ── Lookahead ──────────────────────────────────────────────────────────────────
//
// The scroller asks for a range only when the viewport nears the mounted edge, and
// waits for its rows (one service round trip) before mounting it — so a steady
// wheel scroll caught up with the fetch and SAT at the edge for the wait. Each asked
// range therefore also warms, without being awaited, the next windows in the scroll
// direction (and a smaller margin behind): by the time the scroller asks for them,
// their snippets are already here and the range mounts at once. Debounced so a fast
// fling warms only the window it is heading to, not every window it passed; the
// request itself is bounded (LOOKAHEAD_AHEAD + LOOKAHEAD_BEHIND hits at most).
const LOOKAHEAD_AHEAD = 60
const LOOKAHEAD_BEHIND = 20
const LOOKAHEAD_DEBOUNCE_MS = 40
let lookaheadTimer: ReturnType<typeof setTimeout> | null = null
let lastAskedStart = 0
function scheduleLookahead(start: number, end: number) {
  const downward = start >= lastAskedStart
  lastAskedStart = start
  if (lookaheadTimer) clearTimeout(lookaheadTimer)
  lookaheadTimer = setTimeout(() => {
    lookaheadTimer = null
    const list = shownResults.value
    const [aheadFrom, aheadTo] = downward
      ? [end, Math.min(list.length, end + LOOKAHEAD_AHEAD)]
      : [Math.max(0, start - LOOKAHEAD_AHEAD), start]
    const [behindFrom, behindTo] = downward
      ? [Math.max(0, start - LOOKAHEAD_BEHIND), start]
      : [end, Math.min(list.length, end + LOOKAHEAD_BEHIND)]
    const hits = [...list.slice(aheadFrom, aheadTo), ...list.slice(behindFrom, behindTo)]
    if (!hits.length) return
    // Rides on the next shown rows' request: a lookahead never takes the request slot itself.
    ensureSnippets(hits, { lookahead: true }).catch(() => { /* the real ask retries on its own */ })
  }, LOOKAHEAD_DEBOUNCE_MS)
}
onScopeDispose(() => { if (lookaheadTimer) clearTimeout(lookaheadTimer) })

// "הצג עוד" — per-result windowed live preview (replaces the clamped snippet).
const { previewOf, togglePreview, loadAbove, loadBelow, reseedPreview, clearPreviews } = useFullTextSearchPreview()
watch(
  () => props.searchQuery,
  (query, previousQuery) => {
    clearPreviews()
    // The FIRST query this list sees is the tab's own search coming back (a reload, a
    // tab switch): its saved position is exactly what must be restored, not cancelled.
    if (!previousQuery) return
    // A navigation that armed a restore (Back/Forward or a recents pick onto a search)
    // changes the query too — and the query arrives LATER than the arm (the search has to
    // cancel the running one first). That query change is the restore's own, not a new
    // search: it spends the arm, and only NOW is the new scroller created at the saved
    // row — against this query's results. Creating it at the arm would open it on the
    // OUTGOING search's rows, still present at that instant.
    if (armedForNextQuery) {
      armedForNextQuery = false
      createScrollerAtSavedRow(armedStart)
      return
    }
    // A new query means a new result list, and a new list is a new scroller at row 0.
    createScrollerAtTop()
  },
)

/**
 * The clipboard payload for the rows a selection spans, built from the RESULT MODEL rather than the DOM:
 * a selection dragged over many results has only a screenful of them mounted, so serializing the live Range
 * would drop the rest. Gives each result its reference. (The scroller checks the selection is inside it.)
 */
function buildSelectedResultsCopyHtml(rowIndexRange: { firstRowIndex: number; lastRowIndex: number } | null): string | null {
  // An open preview shows text its snippet does not contain: a model rebuild would substitute different
  // content, so a selection crossing one is left to the native copy.
  if (rowIndexRange) {
    for (let rowIndex = rowIndexRange.firstRowIndex; rowIndex <= rowIndexRange.lastRowIndex; rowIndex++) {
      const result = props.results[rowIndex]
      if (result && previewOf(result)) return null
    }
  }
  return buildSelectedResultsHtml(
    props.results,
    rowIndexRange,
    (result) => shownSnippetHtml(renderSnippet(snippetHtmlOf(result) ?? '')),
    referenceOf,
    settingsStore.copyCleanFlags,
  )
}

// Open previews' component instances, keyed by lineId — the header recenter button
// lives outside the preview component, so it reaches the scroll through this map.
const previewRefs = new Map<number, InstanceType<typeof FullTextSearchResultPreview>>()
function setPreviewRef(lineId: number, el: unknown) {
  if (el) previewRefs.set(lineId, el as InstanceType<typeof FullTextSearchResultPreview>)
  else previewRefs.delete(lineId)
}
function recenterPreview(result: FullTextSearchResult) {
  previewRefs.get(result.lineId)?.recenter()
}

/** The row's citation, from the hit's ids (fullTextSearchReferences). '' for the TOC path
 *  while the book's TOC has not arrived yet. */
function referenceOf(result: FullTextSearchResult): string {
  return resultReference(bookTitleOf(result), tocPathOf(result) ?? '')
}

function resultTitle(result: FullTextSearchResult): string {
  // Shares resultReference with the copy path so a citation reads the same whether it
  // is hovered or pasted.
  const library = bookLibraryOf(result)
  // No current-tab / new-tab hint: the search bar's tab toggle says where a click opens.
  return library ? `${referenceOf(result)}\n${library}` : referenceOf(result)
}

function captureScrollPos() {
  const first = scroller()?.readFirstVisible(0)
  if (!first) return null
  return { scrollIndex: first.index, scrollOffset: Math.max(0, first.offsetWithinRow) }
}

/**
 * Lands the list on a row, exactly: the scroller fetches the rows' snippets, mounts
 * them around the target and sets the scroll from the row's real position. The
 * position is not persisted while the landing is in flight (savePos asks the
 * scroller's isLanding).
 */
async function landOn(index: number, landing: WindowedScrollerScrollToOptions = {}) {
  await scroller()?.scrollToIndex(index, landing)
}

// ── Keyboard navigation ───────────────────────────────────────────────────────
// The highlight and the movement keys live in SearchResultsScroller; Enter and a click both open through
// `openResult`, so the book lands on the hit's line by the one path (useFullTextSearchFilters.handleResultClick).

const activeIndex = computed(() => shell.value?.activeIndex ?? -1)

/** A keydown aimed at the results, from the field or the page's window handler. True when consumed. */
function onNavigationKeydown(event: KeyboardEvent): boolean {
  if (wantsPreviewToggle(event, activeIndex.value >= 0)) {
    const result = shownResults.value[activeIndex.value]
    if (!result) return false
    event.preventDefault()
    void togglePreview(result)
    return true
  }
  return shell.value?.onKeydown(event) ?? false
}

/** The one open path, for a click, a middle-click and Enter alike. */
function openResult(index: number, openInNewTab: boolean) {
  const result = shownResults.value[index]
  if (!result) return
  shell.value?.setActive(index)
  emit('resultClick', result, openInNewTab)
}

/** Drops the highlight; the page calls this on every edit of the query text (results stand still until the search is RUN). */
function clearHighlight() {
  shell.value?.clearHighlight()
}

// ── Where the list opens ──────────────────────────────────────────────────────
//
// A WindowedScroller shows "the rows from index N", and N is an argument of its
// creation (WindowedScroller.vue, "THE MODEL"). So a saved position is not something
// that is "restored" into a live list: it is the row the scroller is CREATED with.
//
//   - The scroller is created at once, with the saved row (or row 0). It asks the
//     row source below for that row like for any other; results stream in, and
//     `ensureRows` resolves when the row has arrived — or when the stream has ended
//     short of it, and the scroller then opens on the last row there is.
//   - A navigation into this same, never remounted page that carries a position
//     (Back/Forward, a recents pick) makes a NEW scroller at the new row (the key).
//     So does a new search, at row 0: a new result list is a new list.
//
// Nothing here waits for a row before creating the scroller, moves a live scroller
// to a saved row, or tracks whether the reader moved first. All three are the old
// virtualizer model ("open at the top, then scroll") - do not bring them back.

const TOP = { index: 0, offsetPx: 0 }
function savedStart() {
  return props.initialScrollIndex == null ? TOP : { index: props.initialScrollIndex, offsetPx: props.initialScrollOffset ?? 0 }
}
/** The row the NEXT scroller is created at. Read by the scroller once, at its creation. */
const scrollerStart = shallowRef(savedStart())
const scrollerKey = ref(0)
// Set when the parent announces a saved position for a query that is not shown yet;
// the next query change belongs to that navigation (see the searchQuery watcher).
let armedForNextQuery = false
/** The saved row an armed restore creates its scroller at - handed over by armRestore. */
let armedStart = TOP

/** How many results are loaded — live through the in-place streaming appends. */
const loadedCount = computed(() => { props.resultsVersion; return props.results.length })

/**
 * The saved row has been used: a scroller created later for the same results (the
 * list emptied by a filter and filled again) opens at the top, not back there.
 */
function onScrollerOpened() {
  scrollerStart.value = TOP
}

/** A new scroller at a saved position - the start row is an argument of its creation. */
function createScrollerAtSavedRow(start: { index: number; offsetPx: number }) {
  scrollerStart.value = start
  scrollerKey.value++
}

/** A new scroller at row 0 — a new result list. */
function createScrollerAtTop() {
  armedForNextQuery = false
  scrollerStart.value = TOP
  scrollerKey.value++
}

/**
 * A NEW saved position to open at. A second navigation into this same (never
 * remounted) page — Back/Forward, or picking a search row from the address bar — patches
 * the tab in place; the parent calls this after seeding initialScrollIndex, with the
 * query that navigation shows and the saved row itself (`start`). When it is the query already shown, the rows are the
 * right ones and the new scroller is created now; otherwise when that query arrives
 * (see the searchQuery watcher).
 */
function armRestore(targetQuery: string, start: { index: number; offsetPx: number }) {
  if (targetQuery === props.searchQuery) {
    armedForNextQuery = false
    createScrollerAtSavedRow(start)
  } else {
    armedStart = start
    armedForNextQuery = true
  }
}

/** The results about to arrive belong to a NEW search: no saved position applies to them. */
function cancelRestore() {
  createScrollerAtTop()
}

function savePos(ignoreHold = false) {
  // Mid-landing (a restore, a book jump) the position is transient: not persisted.
  if (!ignoreHold && scroller()?.isLanding()) return
  const pos = captureScrollPos()
  if (!pos) return
  emit('saveScroll', pos)
}

// Browser hide/unload and the host's close all run through the shared flush.
onScopeDispose(registerPositionCapture(() => savePos()))
// Leaving: whatever the list shows last is the reader's place, landing or not.
onBeforeUnmount(() => savePos(true))

function scrollToBook(bookId: number) {
  const index = props.results.findIndex((r) => sourceBookOf(r.bookId) === bookId)
  if (index >= 0) void landOn(index)
}

defineExpose({
  captureScrollPos,
  scrollToBook,
  armRestore,
  cancelRestore,
  onNavigationKeydown,
  clearHighlight,
})
</script>

<template>
  <div dir="rtl" class="results-wrap">
    <div v-if="userActionMessage || !hasSearched || (!loadedCount && !isSearching)" class="empty-state">
      <IconSearchSparkle24Regular class="empty-icon" />
      <MessageBanner v-if="userActionMessage" class="empty-error" :message="userActionMessage" :dismissible="false">
        <template #actions>
          <button type="button" class="empty-error-action" @click="emit('openSettings')">{{ $t('fullTextSearch.error.openSettings') }}</button>
        </template>
      </MessageBanner>
      <MessageBanner
        v-else-if="searchError === 'indexNotReady'"
        class="empty-error"
        severity="info"
        :message="indexActivity.message"
        :details="indexActivity.details"
        :dismissible="false"
      />
      <MessageBanner
        v-else-if="searchError"
        class="empty-error"
        :message="SEARCH_ERROR_MESSAGES[searchError]"
        :dismissible="false"
      />
      <span v-else-if="hasSearched && !loadedCount" class="empty-msg ui-chrome">{{ $t('fullTextSearch.noResults') }}</span>
    </div>
    <template v-else>
      <div v-if="askConsent && gradesShown" class="semantic-consent ui-chrome">
        <span>{{ $t('fullTextSearch.semantic.consentAsk') }}</span>
        <button @click="answerConsent(true)">{{ $t('fullTextSearch.semantic.consentYes') }}</button>
        <button @click="answerConsent(false)">{{ $t('fullTextSearch.semantic.consentNo') }}</button>
      </div>
      <!-- Created AT its start row; a new one (the key) for another saved row or a
           new search - see "Where the list opens" in the script. -->
      <SearchResultsScroller
        :key="scrollerKey"
        ref="shell"
        :count="shownCount"
        :row-source-version="shownGeneration"
        :generation="shownGeneration"
        :is-searching="isSearching"
        :zoom="zoom"
        :ensure-rows="ensureRows"
        :initial-index="scrollerStart.index"
        :initial-offset-px="scrollerStart.offsetPx"
        :label-at="labelAt"
        :request-label-at="requestLabelAt"
        :build-copy-html="buildSelectedResultsCopyHtml"
        ignore-within=".preview-box"
        @activate="openResult"
        @opened="onScrollerOpened"
      >
        <template #row="{ index, focused }">
          <SearchResultRow
            v-if="shownResults[index]"
            :title="bookTitleOf(shownResults[index]!)"
            :path="tocPathOf(shownResults[index]!) ?? ''"
            :tooltip="resultTitle(shownResults[index]!)"
            :subtitle="bookCategoryPath(sourceBookOf(shownResults[index]!.bookId)).join(' › ')"
            :focused="focused"
            :collapsed="isCollapsed(index)"
            @open="openResult(index, wantsNewTab($event))"
            @toggle-collapsed="flipRow(index)"
          >
            <template #actions>
              <SemanticGradeButtons
                v-if="gradesShown"
                :query="searchQuery"
                :line-id="shownResults[index]!.lineId"
                :book-id="shownResults[index]!.bookId"
                :rank="index"
                :grade="semanticGradeOf.get(shownResults[index]!.lineId)"
                @graded="onSemanticGraded(shownResults[index]!.lineId, $event)"
              />
              <button
                v-if="previewOf(shownResults[index]!)"
                class="preview-recenter-btn"
                :title="$t('fullTextSearch.list.backToResultLine')"
                @click.stop="recenterPreview(shownResults[index]!)"
              >
                <IconArrowReset24Regular />
              </button>
              <button
                class="preview-toggle-btn"
                :title="previewOf(shownResults[index]!) ? $t('fullTextSearch.list.closePreview') : $t('fullTextSearch.list.showMore')"
                @click.stop="togglePreview(shownResults[index]!)"
              >
                <IconDismiss24Regular v-if="previewOf(shownResults[index]!)" />
                <IconEye24Regular v-else />
              </button>
              <FullTextSearchBookInfo :book-id="sourceBookOf(shownResults[index]!.bookId)" />
            </template>
            <FullTextSearchResultPreview
              v-if="previewOf(shownResults[index]!)"
              :ref="(el) => setPreviewRef(shownResults[index]!.lineId, el)"
              :state="previewOf(shownResults[index]!)!"
              :render-html="renderSnippet"
              :load-above="() => loadAbove(shownResults[index]!)"
              :load-below="() => loadBelow(shownResults[index]!)"
              :reseed="() => reseedPreview(shownResults[index]!)"
            />
            <!-- Never a placeholder: the scroller fetched this row's snippet before mounting it. -->
            <FullTextSearchSnippet
              v-else
              :style="teamimFontStyle(snippetHtmlOf(shownResults[index]!) ?? '')"
              :html="renderSnippet(snippetHtmlOf(shownResults[index]!) ?? '')"
            />
          </SearchResultRow>
        </template>
      </SearchResultsScroller>
    </template>
  </div>
</template>

<style scoped>
.semantic-consent { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 8px 14px; font-size: 13px;
  border-bottom: 1px solid var(--border-color); background: var(--bg-secondary); }
.semantic-consent button { padding: 2px 10px; border: 1px solid var(--border-color); border-radius: 4px;
  background: var(--bg-primary); color: inherit; cursor: pointer; }
.results-wrap {
  flex: 1;
  overflow: hidden;
  position: relative;
  display: flex;
  flex-direction: column;
}
.empty-state {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
}
.empty-icon {
  width: 56px;
  height: 56px;
  opacity: 0.25;
}
.empty-msg {
  font-size: 14px;
  color: var(--text-secondary);
}
.empty-error {
  width: min(100% - 32px, 480px);
}
.empty-error-action {
  flex-shrink: 0;
  padding: 2px 10px;
  font: inherit;
  font-size: 12px;
  color: var(--text-primary);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  cursor: pointer;
}
.empty-error-action:hover { background: var(--hover-bg, var(--bg-secondary)); }
.empty-error-action:focus-visible { outline: 2px solid var(--accent-color); outline-offset: 1px; }
/* Header icon buttons (recenter + preview toggle), pushed together to the
   inline-end (far left in RTL) of the header row. Only the toggle's icon
   switches between its two states — no background change. */
.preview-toggle-btn,
.preview-recenter-btn {
  flex-shrink: 0;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: none;
  background: none;
  color: var(--text-secondary);
  cursor: pointer;
  padding: 2px;
  border-radius: 4px;
  opacity: 0.55;
  transition: color 120ms, opacity 120ms;
}
/* The auto margin sits on the first button of the group; the recenter button only
   exists while the preview is open, so the toggle carries it when alone. */
.preview-toggle-btn,
.preview-recenter-btn {
  margin-inline-start: auto;
}
.preview-recenter-btn + .preview-toggle-btn {
  margin-inline-start: 0;
}
.preview-toggle-btn:hover,
.preview-recenter-btn:hover {
  color: var(--accent-color);
  opacity: 1;
}
.preview-toggle-btn:active,
.preview-recenter-btn:active {
  color: color-mix(in srgb, var(--accent-color) 75%, black);
}
.preview-toggle-btn svg,
.preview-recenter-btn svg {
  width: 1.1em;
  height: 1.1em;
  display: block;
  color: inherit; /* theme.css pins svg color globally — restore inheritance so hover shows */
}
</style>
