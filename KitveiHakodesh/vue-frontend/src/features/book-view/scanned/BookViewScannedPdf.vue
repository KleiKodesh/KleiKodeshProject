<script setup lang="ts">
/**
 * A scanned edition of the book, shown in the book's own tab in the text's place (the editions
 * list's "switch to the PDF"; BookState.scannedPdf). The book view around it stays: its
 * commentary panels, their places and filters, and its TOC, which this matches to the PDF.
 *
 * The PDF is the PDF viewer (PdfReaderView) with the book's own controls on its toolbar: the way
 * back to the text, the book's commentary panels and its related books.
 *
 * When the PDF's outline is the book's TOC (its titles in the same order, a few rows more or less
 * on either side - Otzaria's Talmud scans are), this reports the TOC entry of the page shown (`section`),
 * so the book view can show that section's commentaries. Otherwise it reports null.
 */
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useIntervalFn } from '@vueuse/core'
import { useI18n } from 'vue-i18n'
import PdfReaderView from '@/features/pdf-reader/PdfReaderView.vue'
import TopProgressBar from '@/components/TopProgressBar.vue'
import type { BookPdfControls } from '@/features/pdf-reader/bookPdfControls'
import type { CommentarySlot, ScannedPdfSource } from '../bookViewTypes'
import type { TocEntry } from '@/webview-host/queries.types'
import { disposeLocalFileHost, fetchHbPdfUrl, getHbDownloadProgress, openLocalFile } from '@/webview-host/bridge'
import { useSettingsStore } from '@/stores/settingsStore'
// After PdfReaderView (and so pdf_viewer.css): the viewer in the app's theme and page filter.
import '@/features/pdf-reader/pdfReaderTheme.css'
import '@/assets/styles/pageNumberPlace.css'

const props = defineProps<{
  source: ScannedPdfSource
  /** The book's section the PDF opens at (a breadcrumb path, matched to the PDF's outline). */
  outlineTarget: string | null
  book: BookPdfControls
  tocEntries: readonly TocEntry[]
}>()

const emit = defineEmits<{
  /** The book's TOC entry of the page shown; null while the PDF's outline is not the book's TOC. */
  section: [entry: TocEntry | null]
  backToText: []
  toggleCommentary: [slot: CommentarySlot]
}>()

const { t } = useI18n()
const settings = useSettingsStore()

// ── The PDF's address ────────────────────────────────────────────────────────
const url = ref<string | null>(null)
const failure = ref<string | null>(null)
/** The file registered with the host for this view: given back when it goes. */
let registeredPath: string | null = null
let resolveToken = 0

function releaseFile() {
  if (registeredPath) disposeLocalFileHost(registeredPath)
  registeredPath = null
}

async function resolve(source: ScannedPdfSource) {
  const token = ++resolveToken
  releaseFile()
  url.value = null
  failure.value = null
  if (source.filePath) {
    const res = await openLocalFile(source.filePath)
    if (token !== resolveToken) {
      if (res) disposeLocalFileHost(source.filePath)
      return
    }
    if (!res) {
      failure.value = t('bookView.scanned.openFailed')
      return
    }
    registeredPath = source.filePath
    url.value = res.url
    return
  }
  if (source.hbId) {
    const res = await fetchHbPdfUrl(source.hbId, settings.hebrewBooksLocalFolder || undefined, navigator.onLine)
    if (token !== resolveToken) return
    if (res.url) url.value = res.url
    else if (!res.cancelled) {
      failure.value = res.noInternet ? t('hebrewBooks.error.noInternet')
        : res.notFound ? t('hebrewBooks.error.notOnServer')
        : t('hebrewBooks.error.downloadFailed')
      console.error('[scanned-pdf] HebrewBooks edition could not be fetched', { hbId: source.hbId, result: res })
    }
  }
}

watch(() => [props.source.filePath, props.source.hbId] as const, () => void resolve(props.source), { immediate: true })
onBeforeUnmount(() => {
  resolveToken++
  releaseFile()
})

// ── Loading bar: the download (HebrewBooks), then the viewer's own steps ──────
const downloadPercent = ref(NaN)
const { pause: stopPolling, resume: startPolling } = useIntervalFn(async () => {
  const hbId = props.source.hbId
  if (!hbId || url.value || failure.value) return
  const p = await getHbDownloadProgress(hbId).catch(() => null)
  downloadPercent.value = p?.active && p.total > 0 ? Math.min(100, (p.received / p.total) * 100) : NaN
}, 500, { immediate: false })
watch([url, failure], ([u, f]) => {
  if (u || f) stopPolling()
  else if (props.source.hbId) startPolling()
}, { immediate: true })
const viewerLoading = ref(true)
const viewerPercent = ref(0)
watch(url, () => { viewerLoading.value = true; viewerPercent.value = 0 })
const showBar = computed(() => !failure.value && (!url.value || viewerLoading.value))
const barPercent = computed(() => (url.value ? viewerPercent.value : downloadPercent.value))

// ── The PDF's outline as the book's TOC ───────────────────────────────────────
const view = shallowRef<InstanceType<typeof PdfReaderView> | null>(null)
/** A title as both lists can agree on it: the Hebrew letters and the amud marks only (spaces, quotes, numbering dropped). */
function titleKey(text: string): string {
  return text.replace(/[^א-ת.:]/g, '')
}
function sameTitle(a: string, b: string): boolean {
  if (!a || !b) return false
  // one may carry more words (the tractate's name, "daf") before the same daf and amud
  return a === b || (b.length >= 2 && a.endsWith(b)) || (a.length >= 2 && b.endsWith(a))
}
/** How far ahead an entry may find its row (a few rows one list has and the other has not). */
const MATCH_LOOKAHEAD = 6
/** The share of TOC entries that must find their row for the PDF to count as this book's. */
const MATCH_MIN_SHARE = 0.9

/** The outline row id of each TOC entry, index for index (null: no row); null when the PDF's outline is not the book's TOC. */
const matchedIds = computed<(number | null)[] | null>(() => {
  const nodes = view.value?.outlineNodes ?? []
  const entries = props.tocEntries
  if (!nodes.length || !entries.length) return null
  const nodeKeys = nodes.map((node) => titleKey(node.text))
  const ids: (number | null)[] = []
  let next = 0
  let found = 0
  for (const entry of entries) {
    const key = titleKey(entry.text)
    let hit = -1
    for (let k = next; k < Math.min(nodes.length, next + MATCH_LOOKAHEAD); k++) {
      if (sameTitle(nodeKeys[k]!, key)) { hit = k; break }
    }
    if (hit < 0) { ids.push(null); continue }
    ids.push(nodes[hit]!.id as number)
    next = hit + 1
    found++
  }
  return found >= MATCH_MIN_SHARE * Math.min(entries.length, nodes.length) ? ids : null
})
const currentEntry = computed<TocEntry | null>(() => {
  const ids = matchedIds.value
  const active = view.value?.activeOutlineNodeId
  if (!ids || active == null) return null
  const index = ids.indexOf(active as number)
  return index < 0 ? null : props.tocEntries[index] ?? null
})
watch(currentEntry, (entry) => emit('section', entry), { immediate: true })

</script>

<template>
  <div class="scanned-pdf">
    <div v-if="!failure" class="scanned-body">
      <PdfReaderView
        ref="view"
        :url="url"
        :file-name="source.title"
        :file-path="source.filePath ?? null"
        :outline-target="outlineTarget"
        :book="book"
        @loading="viewerLoading = $event"
        @progress="viewerPercent = $event"
        @back-to-text="emit('backToText')"
        @toggle-commentary="emit('toggleCommentary', $event)"
      />
    </div>
    <div v-else class="scanned-failure" role="alert">
      <span>{{ failure }}</span>
      <button class="scanned-back" @click="emit('backToText')">{{ $t('pdfReader.backToText') }}</button>
    </div>
    <TopProgressBar v-if="showBar" :label="$t('pdfReader.load.progress')" :percent="barPercent" :delay-ms="0" />
  </div>
</template>

<style scoped>
.scanned-pdf {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.scanned-body {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
}
.scanned-body > :first-child {
  flex: 1;
  min-width: 0;
}
.scanned-failure {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  height: 100%;
  padding: 16px;
  color: var(--text-secondary);
  text-align: center;
}
.scanned-back {
  height: 28px;
  padding: 0 14px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--control-bg);
  color: var(--text-primary);
}
.scanned-back:hover {
  background: var(--control-bg-hover);
}
</style>
