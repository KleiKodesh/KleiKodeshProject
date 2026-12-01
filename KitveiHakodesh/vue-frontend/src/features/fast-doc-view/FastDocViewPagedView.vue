<script setup lang="ts">
// The FastDocView page's Pages view: the paginator of the FastDocView repo (KitveiHakodesh/FastDocView/paged-view,
// docs/paged-view/PAGED-VIEW-DESIGN.md there) over the same windowed service calls as the continuous view. Only pages near
// the viewport are measured and drawn; blocks come a window at a time. Footnotes sit at each page's foot, endnotes after
// the text, headers and footers on every page.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { PagedView, withEndnotes, type PagedAnchor, type PagedDocumentSource, type PagedSection } from '@fast-doc-view-paged'
import type { FastDocViewApi, FastDocViewSummary } from '@/webview-host/fastDocViewApi'
import { ZOOM_CONFIG } from '@/composables/useZoom'
import { logged } from '@/utils/errorLog'
import { FAST_DOC_VIEW_PICTURE_ATTRIBUTE } from './useFastDocViewPictures'
import { layoutTabs } from './fastDocViewTabs'
import { layoutMath } from './fastDocViewMath'
import { layoutFontwork } from './fastDocViewFontwork'
import { layoutShapeText } from './fastDocViewShapeText'

const props = defineProps<{
  api: FastDocViewApi
  summary: FastDocViewSummary
  /** The file's path: .docx keeps 5 % of a page for its text under footnotes, the other formats 20 % (LibreOffice). */
  filePath: string | null
  /** The page's zoom (ZOOM_CONFIG percent); applied as a transform, nothing is laid out again. */
  zoom: number
  /** Where to start (the reading position of the tab, shared with the continuous view). */
  initialBlock: number
  /** The page's stylesheet scope (data-fast-doc-view-root): the document's CSS applies inside it only. */
  scopeId: string
}>()

const emit = defineEmits<{
  /** The block at the top changed: the tab's reading position. */
  topBlock: [block: number]
}>()

/** Blocks / notes per service call: the service answers at most 100 (FastDocViewOpenDocuments.MaxBlocksPerRequest). */
const MAX_PER_CALL = 100

const host = ref<HTMLElement | null>(null)
let view: PagedView | null = null
let disposed = false

// ── Pictures: the pages keep their HTML (measured once), so each picture keeps its source while the view is open ──
const pictureSources = new Map<string, Promise<string | null>>()
const PICTURE_PATTERN = new RegExp(`${FAST_DOC_VIEW_PICTURE_ATTRIBUTE}="([^"]*)"`, 'g')
const decodeAttribute = (value: string) => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
const encodeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
/** The HTML with every picture's source in it, loaded first: a page is measured with its pictures at their size. */
async function withPictures(html: string): Promise<string> {
  if (!html.includes(FAST_DOC_VIEW_PICTURE_ATTRIBUTE)) return html
  const documentId = props.summary.documentId
  const ids = [...html.matchAll(PICTURE_PATTERN)].map(match => decodeAttribute(match[1]!))
  for (const id of ids) {
    if (!pictureSources.has(id)) pictureSources.set(id, props.api.pictureSource(documentId, id).catch(() => null))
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

function createSource(): PagedDocumentSource & { refresh(): Promise<void> } {
  const documentId = props.summary.documentId
  const source = {
    stylesheet: '',                                            // the page's own scoped stylesheet applies (scopeId)
    isRightToLeft: props.summary.isRightToLeft,
    sections: [] as PagedSection[],
    anchors: [] as PagedAnchor[],
    weights: new Int32Array(0) as Int32Array,
    footnoteBodyMinimum: /\.(docx|docm|dotx|dotm)$/i.test(props.filePath ?? '') ? 0.05 : 0.2,
    knownBlockCount: () => props.summary.knownBlockCount,
    isIndexComplete: () => props.summary.isIndexComplete,
    /** Waits for the page's index build to go on (at most 2 s), then reads its new index data. */
    async scan() {
      if (!props.summary.isIndexComplete) await Promise.race([indexChange(), new Promise(resolve => setTimeout(resolve, 2000))])
      return props.summary.knownBlockCount
    },
    async renderBlocks(first: number, count: number) {
      const blocks = []
      for (let at = first; at < first + count; at += MAX_PER_CALL) blocks.push(...await props.api.blocks(documentId, at, Math.min(MAX_PER_CALL, first + count - at)))
      return Promise.all(blocks.map(async block => ({
        index: block.index,
        html: await withPictures(block.html),
        notes: block.notes && await Promise.all(block.notes.map(async note => ({
          kind: note.kind as 'footnote' | 'endnote', number: note.number, label: note.label, html: await withPictures(note.html),
        }))),
      })))
    },
    renderHeaderFooter: props.api.headerFooter ? async (story: number) => withPictures(await props.api.headerFooter!(documentId, story)) : undefined,
    findBookmark: (name: string) => props.api.bookmark(documentId, name),
    /** Index data that grows with the index: weights, sections, saved page breaks. */
    async refresh() {
      const [weights, sections, anchors] = await Promise.all([
        props.api.weights(documentId),
        props.api.pageSections ? props.api.pageSections(documentId) : Promise.resolve([]),
        props.api.pageAnchors ? props.api.pageAnchors(documentId) : Promise.resolve([]),
      ])
      source.weights = weights as Int32Array
      source.sections = sections as PagedSection[]
      source.anchors = anchors
    },
  }
  return source
}

/** The endnotes after the text: endnote k is the k-th note of kind endnote among the note references (index data). */
function createEndnotes(documentId: string) {
  let positions: number[] = []
  return {
    /** Reads which notes are endnotes (again once the index is complete: it lists every note then). */
    async load() {
      if (!props.api.noteKinds) return
      const kinds = await props.api.noteKinds(documentId)
      positions = [...kinds].map((kind, index) => kind === 1 ? index : -1).filter(index => index >= 0)
    },
    count: () => positions.length,
    async render(first: number, count: number) {
      const wanted = positions.slice(first, first + count)
      const result: { label: string; html: string }[] = []
      for (let i = 0; i < wanted.length;) {
        let j = i + 1
        while (j < wanted.length && j - i < MAX_PER_CALL && wanted[j] === wanted[j - 1]! + 1) j++
        for (const note of await props.api.notes(documentId, wanted[i]!, j - i)) result.push({ label: note.label, html: await withPictures(note.html) })
        i = j
      }
      return result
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

let lastTop = -1
const onScroll = () => {
  if (!view) return
  const top = view.topBlock()
  if (top !== lastTop) { lastTop = top; emit('topBlock', top) }
}

let source: ReturnType<typeof createSource> | null = null
let endnotes: ReturnType<typeof createEndnotes> | null = null
// the index grows: its data again, at most every 2 s, and once more when it completes (every note is listed then)
let lastRefresh = 0
watch(() => [props.summary.knownBlockCount, props.summary.isIndexComplete] as const, async ([, complete], [, wasComplete]) => {
  if (!source) return
  const now = Date.now()
  if (complete && !wasComplete) await Promise.all([source.refresh(), endnotes?.load()]).catch(logged('FastDocViewPagedView: refresh'))
  else if (now - lastRefresh > 2000) { lastRefresh = now; await source.refresh().catch(logged('FastDocViewPagedView: refresh')) }
  indexChanged?.()
})

onMounted(async () => {
  try {
    source = createSource()
    endnotes = createEndnotes(props.summary.documentId)
    await Promise.all([source.refresh(), endnotes.load()])
    if (disposed || !host.value) return
    view = new PagedView(host.value, withEndnotes(source, endnotes), { zoom: props.zoom / ZOOM_CONFIG.DEFAULT, decorate })
    host.value.addEventListener('scroll', onScroll, { passive: true })
    if (props.initialBlock > 0) await view.jumpToBlock(props.initialBlock)
    else await view.ready
  } catch (caught) {
    logged('FastDocViewPagedView: open')(caught)
  }
})

watch(() => props.zoom, zoom => view?.setZoom(zoom / ZOOM_CONFIG.DEFAULT))

onBeforeUnmount(() => {
  disposed = true
  host.value?.removeEventListener('scroll', onScroll)
  view?.dispose()
  view = null
  // the pictures' object URLs end with the view
  for (const request of pictureSources.values()) void request.then(url => { if (url?.startsWith('blob:')) URL.revokeObjectURL(url) })
  pictureSources.clear()
})

defineExpose({
  /** Shows block `block` at the top (the TOC, search, links, line and section steps). */
  jumpToBlock: (block: number) => view?.jumpToBlock(block).catch(logged('FastDocViewPagedView: jumpToBlock')),
  topBlock: () => view?.topBlock() ?? props.initialBlock,
  /** The scrolling element (the page's Ctrl+wheel zoom listens on it). */
  hostElement: () => host.value,
  state: () => view?.state(),
})
</script>

<template>
  <div ref="host" class="fast-doc-view-pages" :data-fast-doc-view-root="scopeId" data-fast-doc-view-pages tabindex="0" />
</template>

<style scoped>
.fast-doc-view-pages {
  /* fills the page's main column as the continuous view's split pane does (SplitPane.vue: flex 1, min-height 0) */
  flex: 1;
  min-height: 0;
  overflow: auto;
  background: var(--bg-secondary);
  /* the paper follows the theme (block colours are theme-aware, as in the continuous view) */
  --paged-page-background: var(--bg-primary);
  --paged-page-color: var(--text-primary);
}
.fast-doc-view-pages:focus { outline: none; }
</style>
