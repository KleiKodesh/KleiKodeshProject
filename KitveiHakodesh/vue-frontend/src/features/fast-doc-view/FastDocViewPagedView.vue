<script setup lang="ts">
import { fastDocViewPaperColors } from './fastDocViewPaperColors'
// The FastDocView page's Pages view: the shared Pages view (components/pagedView/PagedViewHost.vue) over the same windowed
// service calls as the continuous view. This file adds what Word / LibreOffice files bring: the service as the paginator's
// source, pictures, footnotes at each page's foot, endnotes after the text, headers and footers, tab stops, equations,
// Fontwork and shape text, and the document's own colour variables.
import { nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { withEndnotes, type PagedAnchor, type PagedDocumentSource, type PagedSection, type ReadingAnchor, type PagedFit, type PagedScrollMode, type PagedSpreadMode } from '@fast-doc-view-paged'
import PagedViewHost, { type PagedLayoutStore } from '@/components/pagedView/PagedViewHost.vue'
import type { FastDocViewApi, FastDocViewBlock, FastDocViewNote, FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { logged } from '@/utils/errorLog'
import { FAST_DOC_VIEW_PICTURE_ATTRIBUTE } from './useFastDocViewPictures'
import { fastDocViewDisplayHtml } from './fastDocViewDisplayHtml'
import { useSettingsStore } from '@/stores/settingsStore'
import { layoutTabs } from './fastDocViewTabs'
import { layoutMath } from './fastDocViewMath'
import { layoutFontwork } from './fastDocViewFontwork'
import { layoutShapeText } from './fastDocViewShapeText'
import { highlightFastDocViewSearchMatches } from './fastDocViewSearchHighlight'
import type { ReadAloudWordMark } from '@/composables/readAloud/readAloudWordMark'

const props = defineProps<{
  api: FastDocViewApi
  /** The page's block cache (useFastDocViewDocument.readBlocks): the continuous view's blocks, fetched once for both views. */
  readBlocks: (first: number, count: number) => Promise<FastDocViewBlock[]>
  /** The page's notes cache (useFastDocViewNotes.readNotes): notes [first, first + count) in body order. */
  readNotes: (first: number, count: number) => Promise<FastDocViewNote[]>
  /** The notes of blocks [first, end) by block, from the same cache; `noteCounts`: the blocks with notes and how many. */
  notesOfBlocks: (first: number, end: number, noteCounts: ReadonlyMap<number, number>) => Promise<ReadonlyMap<number, readonly FastDocViewNote[]>>
  summary: FastDocViewSummary
  /** The file's path: .docx keeps 5 % of a page for its text under footnotes, the other formats 20 % (LibreOffice). */
  filePath: string | null
  /** The page's zoom (ZOOM_CONFIG percent); applied as a transform, nothing is laid out again. */
  zoom: number
  /** Where to start (the reading position of the tab, shared with the continuous view). */
  initialBlock: number
  /** The exact reading position saved with it (used when its block is `initialBlock`). */
  initialAnchor?: ReadingAnchor | null
  /** The zoom follows the window (fit width / page / text / actual / auto); null = the reader's own zoom. */
  fit?: PagedFit | null
  /** How the pages are arranged: one column / as many per row as fit / snapping to page tops; one page or two side by side. */
  scrollMode?: PagedScrollMode
  spread?: PagedSpreadMode
  /** The paper: the theme's colours, white with black text, or a custom colour ("#rrggbb") with text readable on it. */
  paper?: string
  /** Flat pages: no shadow around each page. */
  flat?: boolean
  /** The in-document search to mark in the text (null = none): the typed text, and the words a query language matched. */
  highlight?: { query: string; words: readonly string[] | null } | null
  /** The match the search bar is on (null = none): its block and which of that block's matches. */
  currentMatch?: { block: number; occurrence: number } | null
  /** The word being read aloud (null = none): its block and its letters - coloured on the page, followed. */
  readAloudWord?: ReadAloudWordMark | null
  /** The page's stylesheet scope (data-fast-doc-view-root): the document's CSS applies inside it only. */
  scopeId: string
  /** A call that failed because the document was closed or changed on disk: the page reopens it (a new document id remounts this view). */
  reopenIfSourceChanged?: (caught: unknown, documentId: string) => Promise<boolean>
  /** Editing (a notebook): the pages are edited in place (PagedViewHost editable). */
  editable?: boolean
  /** A page was drawn (its text is in): editing marks its text and puts the caret back. */
  pageFilled?: (page: HTMLElement) => void
}>()

const emit = defineEmits<{
  topBlock: [block: number]
  position: [anchor: ReadingAnchor]
  zoomChange: [percent: number]
  pageInfo: [info: { page: number; total: number; laidOut: number }]
  selectAll: [on: boolean]
}>()

/** The document's id now: a save gives it a new one and this view goes on (FastDocViewPage keys it by the open). */
const documentId = () => props.summary.documentId

const customPaperExtras = fastDocViewPaperColors

/** Blocks / notes per service call: the service answers at most 100 (FastDocViewOpenDocuments.MaxBlocksPerRequest). */
const MAX_PER_CALL = 100

/**
 * The finished page index is saved beside the document's lines index (the service's cache folder): opening the file again
 * shows the same pages at once. A file that changed has another path / size / write time, so its old index is not found.
 */
const settingsStore = useSettingsStore()
/** The clean-text and divine-name settings change line lengths: each combination keeps its own saved page breaks. */
const textKey = (key: string) => `${key}|${settingsStore.cleanTextFlags}|${settingsStore.censorCacheKey}`
// editing: the pages change with the text, so no page index is saved or loaded
const layoutStore: PagedLayoutStore | undefined = !props.editable && props.api.pagedLayout && props.api.savePagedLayout
  ? { load: key => props.api.pagedLayout!(documentId(), textKey(key)), save: (key, data) => props.api.savePagedLayout!(documentId(), textKey(key), data) }
  : undefined

// ── Pictures: the pages keep their HTML (measured once), so each picture keeps its source while the view is open ──
const pictureSources = new Map<string, Promise<string | null>>()
const PICTURE_PATTERN = new RegExp(`${FAST_DOC_VIEW_PICTURE_ATTRIBUTE}="([^"]*)"`, 'g')
const decodeAttribute = (value: string) => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const encodeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
/**
 * A block's or note's shown HTML, made once per object: the page's caches hand back the same block and note objects, so a
 * block the paginator asks for again (its own cache let it go, a page drawn again) is not cleaned and scanned for pictures again.
 */
const shownHtml = new WeakMap<object, Promise<string>>()
function shownHtmlOf(item: { html: string }): Promise<string> {
  let html = shownHtml.get(item)
  if (!html) shownHtml.set(item, (html = withPictures(item.html)))
  return html
}

/** A picture's source. A document closed meanwhile (a save) answers none, not an error: a call that does fail then has it asked again. */
const pictureSourceOf = (id: string) => reopenOnFailure(async () => {
  const asked = documentId()
  const picture = await props.api.pictureSource(asked, id)
  if (picture === null) await props.api.sections(asked)
  return picture
})

/** The HTML with every picture's source in it, loaded first: a page is measured with its pictures at their size. */
async function withPictures(raw: string): Promise<string> {
  // the clean-text options and divine-name settings first, as in the continuous view (the page remounts this view when they change)
  const html = fastDocViewDisplayHtml(raw)
  if (!html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE)) return html
  const ids = [...html.matchAll(PICTURE_PATTERN)].map(match => decodeAttribute(match[1]!))
  for (const id of ids) {
    if (!pictureSources.has(id)) pictureSources.set(id, pictureSourceOf(id).catch(() => null))
  }
  const sources = new Map<string, string | null>()
  for (const id of ids) sources.set(id, await pictureSources.get(id)!)
  return html.replace(PICTURE_PATTERN, (attribute, encoded: string) => {
    const source = sources.get(decodeAttribute(encoded))
    return source ? `${attribute} src="${encodeAttribute(source)}"` : attribute
  })
}

// ── The service as the paginator's source ─────────────────────────────────────
// The page builds the index in the background (useFastDocViewDocument); the count, the completion and the index data
// follow its summary, so the paginator never scans itself.
let indexChanged: (() => void) | null = null
const indexChange = () => new Promise<void>(resolve => { indexChanged = resolve })

/**
 * A failed service call: a closed or changed document is reopened by the page; the error still reaches the caller. A save
 * closes the old id before the new one is known here: the page's answer comes after it, and the call is asked again under the new id.
 */
function reopenOnFailure<T>(call: () => Promise<T>): Promise<T> {
  const asked = documentId()
  return call().catch(async (caught: unknown) => {
    if (documentId() === asked) {
      await props.reopenIfSourceChanged?.(caught, asked).catch(logged('FastDocViewPagedView: reopen'))
      await nextTick()      // the page's new id reaches this view with its next draw
    }
    if (documentId() !== asked) return reopenOnFailure(call)
    throw caught
  })
}

function createSource(): PagedDocumentSource & { refresh(): Promise<void>; renumber(first: number, oldLast: number, newLast: number): void } {
  const source = {
    markForDisplay: (_block: number, html: string) => props.highlight?.query.trim() ? highlightFastDocViewSearchMatches(html, props.highlight.query, props.highlight.words, { phrase: true }) : html,
    stylesheet: '',                                            // the page's own scoped stylesheet applies (scopeId)
    isRightToLeft: props.summary.isRightToLeft,
    sections: [] as PagedSection[],
    anchors: [] as PagedAnchor[],
    weights: new Int32Array(0) as Int32Array,
    footnoteBodyMinimum: /\.(docx|docm|dotx|dotm)$/i.test(props.filePath ?? '') ? 0.05 : 0.2,
    // the count, completion and settled blocks as of the last refresh, together with the sections read then: a page is never
    // measured with blocks the sections it was given do not cover yet (its breaks would depend on the index's timing)
    knownBlockCount: () => indexState.known,
    isIndexComplete: () => indexState.complete,
    settledBlockCount: () => indexState.settled,
    /** Waits for the page's index build to go on (at most 2 s), then reads its new index data. */
    async scan() {
      if (!props.summary.isIndexComplete) await Promise.race([indexChange(), new Promise(resolve => setTimeout(resolve, 2000))])
      await source.refresh()
      return indexState.known
    },
    async renderBlocks(first: number, count: number) {
      // the page's caches: a block (or note) the continuous view or the notes pane already has is not fetched again.
      // A block carries its notes' keys only; their HTML comes from the notes cache, for the blocks that have notes.
      const blocks = await reopenOnFailure(() => props.readBlocks(first, count))
      const noteCounts = new Map<number, number>()
      for (const block of blocks) if (block.notes?.length) noteCounts.set(block.index, block.notes.length)
      const notesByBlock = await reopenOnFailure(() => props.notesOfBlocks(first, first + count, noteCounts))
      return Promise.all(blocks.map(async block => ({
        index: block.index,
        html: await shownHtmlOf(block),
        notes: await Promise.all((block.notes?.length ? notesByBlock.get(block.index) ?? [] : []).map(async note => ({
          kind: note.kind as 'footnote' | 'endnote', number: note.number, label: note.label, html: await shownHtmlOf(note),
        }))),
      })))
    },
    renderHeaderFooter: props.api.headerFooter ? async (story: number) => withPictures(await reopenOnFailure(() => props.api.headerFooter!(documentId(), story))) : undefined,
    // story -1: the document's own footnote separator (FastDocViewOpenDocuments.FootnoteSeparatorStory); '' when it has none
    renderFootnoteSeparator: props.api.headerFooter ? async () => (await reopenOnFailure(() => props.api.headerFooter!(documentId(), -1))) || null : undefined,
    findBookmark: (name: string) => reopenOnFailure(() => props.api.bookmark(documentId(), name)),
    /**
     * An edit replaced blocks [first, oldLast] by [first, newLast]: the index data after them moves with the numbering at
     * once (the next refresh brings the service's own), so the pages laid out now start sections where they start.
     */
    renumber(first: number, oldLast: number, newLast: number) {
      const delta = newLast - oldLast
      if (delta === 0) return
      renumbered++
      const move = (block: number) => block > oldLast ? block + delta : Math.min(block, Math.max(first, newLast))
      source.sections = source.sections.map(section => section.firstBlockIndex > first ? { ...section, firstBlockIndex: move(section.firstBlockIndex) } : section)
      source.anchors = source.anchors.map(anchor => anchor.blockIndex > first ? { ...anchor, blockIndex: move(anchor.blockIndex) } : anchor)
      const old = source.weights
      if (old.length > first) {
        const weights = new Int32Array(Math.max(0, old.length + delta))
        weights.set(old.subarray(0, first))
        weights.fill(old[first] ?? 0, first, Math.min(weights.length, newLast + 1))
        if (oldLast + 1 < old.length) weights.set(old.subarray(oldLast + 1), newLast + 1)
        source.weights = weights
      }
      // the counts as of the last refresh move with the edit too, until the next refresh brings the service's own
      const known = Math.max(0, indexState.known + delta)
      indexState = { ...indexState, known,
        settled: indexState.complete ? known : indexState.settled > oldLast ? indexState.settled + delta : Math.min(indexState.settled, known) }
    },
    /** Index data that grows with the index: weights, sections, saved page breaks. */
    async refresh(): Promise<void> {
      const before = renumbered
      const state = { known: props.summary.knownBlockCount, complete: props.summary.isIndexComplete,
        settled: props.summary.settledBlockCount ?? props.summary.knownBlockCount }
      const [weights, sections, anchors] = await reopenOnFailure(() => Promise.all([
        props.api.weights(documentId()),
        props.api.pageSections ? props.api.pageSections(documentId()) : Promise.resolve([]),
        props.api.pageAnchors ? props.api.pageAnchors(documentId()) : Promise.resolve([]),
      ]))
      // an edit renumbered the blocks meanwhile: this is the index from before it, with the old count - asked again
      if (before !== renumbered) return source.refresh()
      source.weights = weights as Int32Array
      source.sections = sections as PagedSection[]
      source.anchors = anchors
      indexState = state
    },
  }
  /** Edits that changed the block count (renumber). */
  let renumbered = 0
  let indexState = { known: 0, complete: false, settled: 0 }
  return source
}

/** The endnotes after the text: endnote k is the k-th note of kind endnote among the note references (index data). */
function createEndnotes() {
  let positions: number[] = []
  return {
    /** Reads which notes are endnotes (again once the index is complete: it lists every note then). */
    async load() {
      if (!props.api.noteKinds) return
      const kinds = await reopenOnFailure(() => props.api.noteKinds!(documentId()))
      positions = [...kinds].map((kind, index) => kind === 1 ? index : -1).filter(index => index >= 0)
    },
    count: () => positions.length,
    positions: () => positions,
    async render(first: number, count: number) {
      const wanted = positions.slice(first, first + count)
      // the runs of consecutive notes, asked together (the page's notes cache), then their pictures together
      const runs: Promise<FastDocViewNote[]>[] = []
      for (let i = 0; i < wanted.length;) {
        let j = i + 1
        while (j < wanted.length && j - i < MAX_PER_CALL && wanted[j] === wanted[j - 1]! + 1) j++
        runs.push(reopenOnFailure(() => props.readNotes(wanted[i]!, j - i)))
        i = j
      }
      const notes = (await Promise.all(runs)).flat()
      return Promise.all(notes.map(async note => ({ label: note.label, html: await shownHtmlOf(note) })))
    },
  }
}

/** The page's own layout of tab stops, equations, Fontwork and shape text: on every measured flow and every page shown. */
function decorate(root: HTMLElement) {
  layoutTabs(root)
  layoutMath(root)
  layoutFontwork(root)
  layoutShapeText(root)
}

let source: ReturnType<typeof createSource> | null = null
let endnotes: ReturnType<typeof createEndnotes> | null = null
async function openSource(): Promise<PagedDocumentSource> {
  source = createSource()
  endnotes = createEndnotes()
  await Promise.all([source.refresh(), endnotes.load()])
  return withEndnotes(source, endnotes)
}

// the index grows: its data again, at most every 2 s, and once more when it completes (every note is listed then)
let lastRefresh = 0
watch(() => [props.summary.knownBlockCount, props.summary.isIndexComplete] as const, async ([, complete], [, wasComplete]) => {
  if (!source) return
  const now = Date.now()
  if (complete && !wasComplete) await Promise.all([source.refresh(), afterNotes(async () => endnotes?.load())]).catch(logged('FastDocViewPagedView: refresh'))
  else if (now - lastRefresh > 2000) { lastRefresh = now; await source.refresh().catch(logged('FastDocViewPagedView: refresh')) }
  indexChanged?.()
})

onBeforeUnmount(() => {
  // the pictures' object URLs end with the view
  for (const request of pictureSources.values()) void request.then(url => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url) })
  pictureSources.clear()
})

const host = ref<InstanceType<typeof PagedViewHost> | null>(null)

/** One change of the notes after the other: each counts the endnotes the one before left. */
let notesDone: Promise<unknown> = Promise.resolve()
function afterNotes(work: () => Promise<void>): Promise<void> {
  const done = notesDone.then(work)
  notesDone = done.catch(() => undefined)
  return done
}

/**
 * An edit changed the notes: the endnotes after the text are drawn again. 'text': what they say; 'list': a note made or
 * deleted too - which notes are endnotes is read again, and the blocks they are drawn as follow.
 */
async function notesChanged(kind: 'list' | 'text'): Promise<void> {
  if (!source || !endnotes || !source.isIndexComplete()) return
  const before = endnotes.count()
  if (kind === 'list') await endnotes.load()
  const body = source.knownBlockCount(), now = endnotes.count()
  if (now === before) {
    if (now > 0) await host.value?.blocksRefetched(body, body + now - 1)
  // from the body's last block: with no endnote before (or left) there is no endnote block to name
  } else await host.value?.blocksChanged(body - 1, body - 1 + before, body - 1 + now)
}

/** What places a section's pages: the blocks of a section whose page setup differs from the one before are laid out again. */
const pageSetupKey = (section: PagedSection) => [section.pageWidthTwips, section.pageHeightTwips, section.textWidthTwips, section.columnLeftTwips,
  section.topMarginTwips, section.bottomMarginTwips, section.headerDistanceTwips, section.footerDistanceTwips, section.columnCount,
  section.columnSpacingTwips, section.hasColumnSeparator, section.start, section.isRightToLeft, section.hasTitlePage].join(',')

/**
 * An edit in place over blocks [first, last] that holds a section's end (its w:sectPr: Layout > Margins / Orientation / Size, or
 * their undo) may have changed that section's page setup: the sections are read again (index data, a few numbers each), and the
 * blocks of each section whose setup or extent differs are laid out again - the shown pages now, the rest when idle
 * (PagedView.sectionsChanged). Run only when the service flags a page setup (FastDocViewEditResult.PageSetupChanged: the edit or its
 * undo / redo): typing in a paragraph that ends a section reads nothing again.
 */
/**
 * One queue for every layout call and every sections refresh, across edits: a refresh (sectionsChanged) never runs beside an
 * edit's layout, and reads the sections and block count only when its turn comes. A failed step does not stop the queue.
 */
let layoutQueue: Promise<unknown> = Promise.resolve()
function queued<T>(step: () => Promise<T> | undefined): Promise<T | null> {
  const run = layoutQueue.then(() => step() ?? null)
  layoutQueue = run.catch(() => {})
  return run
}
/** The sections read again after the queued layout, off to the side: the caller's promise does not wait for the service. */
function sectionsAfter(ranges: readonly number[]): void {
  void queued(() => followSections(ranges))
}

async function followSections(ranges: readonly number[]): Promise<void> {
  if (!source || ranges.length < 2) return
  const before = source.sections
  const blocks = source.knownBlockCount()
  const holdsEnd = (first: number, last: number) => last >= blocks - 1
    || before.some((section, i) => { const end = (before[i + 1]?.firstBlockIndex ?? blocks) - 1; return end >= first && end <= last })
  let endsSection = false
  for (let k = 0; k + 1 < ranges.length && !endsSection; k += 2) endsSection = ranges[k + 1]! >= ranges[k]! && holdsEnd(ranges[k]!, ranges[k + 1]!)
  if (!endsSection) return
  const first = ranges[0]!, last = ranges[ranges.length - 1]!
  try {
    await source.refresh()
    const after = source.sections
    if (after === before) return
    const pairs: number[] = []
    after.forEach((section, i) => {
      const end = (after[i + 1]?.firstBlockIndex ?? blocks) - 1
      const old = before.find((one, j) => one.firstBlockIndex === section.firstBlockIndex && ((before[j + 1]?.firstBlockIndex ?? blocks) - 1) === end)
      if (end < section.firstBlockIndex || (old && pageSetupKey(old) === pageSetupKey(section))) return
      if (pairs.length > 0 && pairs[pairs.length - 1]! + 1 >= section.firstBlockIndex) pairs[pairs.length - 1] = end
      else pairs.push(section.firstBlockIndex, end)
    })
    if (pairs.length > 0) await host.value?.sectionsChanged(pairs)
  } catch (error) {
    console.error('[FastDocView] laying out the pages after a page setup change failed', { first, last, error })
  }
}

defineExpose({
  notesChanged: (kind: 'list' | 'text') => { afterNotes(() => notesChanged(kind)).catch(logged('FastDocViewPagedView: notes changed')) },
  /** The block note `noteIndex` (body order) is drawn as after the text, or null when it is no endnote. */
  endnoteBlock: (noteIndex: number): number | null => {
    const at = source && endnotes ? endnotes.positions().indexOf(noteIndex) : -1
    return at < 0 ? null : source!.knownBlockCount() + at
  },
  /** The note (body order) drawn as block `block` after the text, or null. */
  noteOfEndnoteBlock: (block: number): number | null => source && endnotes ? endnotes.positions()[block - source.knownBlockCount()] ?? null : null,
  jumpToBlock: (block: number) => host.value?.jumpToBlock(block),
  goToPage: (page: number) => host.value?.goToPage(page),
  thumbnailSource: () => host.value?.thumbnailSource(),
  topBlock: () => host.value?.topBlock() ?? props.initialBlock,
  hostElement: () => host.value?.hostElement() ?? null,
  state: () => host.value?.state(),
  /** Blocks [first, last] read again, the count unchanged: the shown pages laid out again now, the others when shown. */
  blocksRefetched: (first: number, last: number) => queued(() => host.value?.blocksRefetched(first, last)),
  /** Blocks changed in place, the count kept ([first, last] pairs): only those laid out again, the shown pages now, the rest when idle. */
  blocksChangedInPlace: (pairs: readonly number[], pageSetup = false) => {
    const done = queued(() => host.value?.blocksChangedInPlace(pairs))
    if (pageSetup) sectionsAfter(pairs)
    return done
  },
  /** An edit replaced blocks [first, oldLast] by [first, newLast]: laid out and drawn again from the edited page on. */
  blocksChanged: (first: number, oldLast: number, newLast: number, keep: HTMLElement | null = null, drawnHtml?: string, pageSetup = false) => {
    source?.renumber(first, oldLast, newLast)
    const done = queued(() => host.value?.blocksChanged(first, oldLast, newLast, keep, drawnHtml))
    if (pageSetup) sectionsAfter([first, newLast])
    return done
  },
})
</script>

<template>
  <PagedViewHost
    ref="host"
    class="fast-doc-view-pages"
    :open-source="openSource"
    :layout-store="layoutStore"
    :decorate="decorate"
    :zoom="zoom"
    :initial-block="initialBlock"
    :initial-anchor="initialAnchor"
    :fit="fit"
    :scroll-mode="scrollMode"
    :spread="spread"
    :paper="paper"
    :flat="flat"
    :custom-paper-extras="customPaperExtras"
    :scope-attributes="{ 'data-fast-doc-view-root': scopeId }"
    :highlight="highlight"
    :current-match="currentMatch"
    :read-aloud-word="readAloudWord"
    :editable="editable"
    :page-filled="pageFilled"
    :on-open-error="(caught: unknown) => void reopenIfSourceChanged?.(caught, documentId())"
    @top-block="emit('topBlock', $event)"
    @position="emit('position', $event)"
    @zoom-change="emit('zoomChange', $event)"
    @page-info="emit('pageInfo', $event)"
    @select-all="emit('selectAll', $event)"
  />
</template>

<style scoped>
/* white paper: none of the theme's adjustments on the document - light-dark() colours take their light (Word's own) value,
   and the page's --fdv-* theme colours fall back to the library stylesheet's own (Word's) values */
.fast-doc-view-pages :deep(.paged-view-scroll.paper-white) {
  --fdv-text: initial;
  --fdv-link: initial;
  --fdv-muted: initial;
  --fdv-muted-strong: initial;
  --fdv-rule: initial;
  --fdv-table-border: initial;
  --fdv-frame-border: initial;
}
/* a reference in the text is clickable (its footnote at the page's foot is flashed); the note it landed on is marked */
.fast-doc-view-pages :deep(.note-reference) { cursor: pointer; color: var(--accent-color); }
.fast-doc-view-pages :deep(.note-reference--current) {
  background: color-mix(in srgb, var(--accent-color) 25%, transparent);
  border-radius: 2px;
}
</style>
