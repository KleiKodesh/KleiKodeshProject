<script setup lang="ts">
import { computed, ref, shallowRef, watch } from 'vue'
import { useIntervalFn, useTimeoutFn } from '@vueuse/core'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import PdfReaderView from './PdfReaderView.vue'
import TopProgressBar from '@/components/TopProgressBar.vue'
import ConfirmDialog from '@/components/ConfirmDialog.vue'
import IconHebrewBooks from '@/components/IconHebrewBooks.vue'
import { useLocalFileStore } from '@/stores/localFileStore'
import { useSettingsStore } from '@/stores/settingsStore'
import { isSameOrUnder } from '@/features/user-space/folderSearchScope'
import DocumentCommentaryShell from '@/features/book-view/commentary/DocumentCommentaryShell.vue'
// After PdfReaderView (and so pdf_viewer.css): the viewer in the app's theme and page filter.
import './pdfReaderTheme.css'
import '@/assets/styles/pageNumberPlace.css'

/**
 * The /pdf-view route on the new viewer: the tab's PDF in PdfReaderView. Keyed by the tab, not
 * the url: the view reopens a new url itself, and a Save As re-points the tab at the new file
 * while the view keeps showing it (no remount, page and zoom kept).
 */
const paneNavigation = usePaneNavigation()
const url = computed(() => paneNavigation.activeTab.localFileVirtualUrl ?? null)
const tabStore = useTabStore()
const localFileStore = useLocalFileStore()
const settings = useSettingsStore()

/** The file on disk of the HebrewBooks book shown (the reader's HebrewBooks folder, else the app's cache). */
const hebrewBookPath = computed(() => (paneNavigation.activeTab.localFileHbBookId ? (paneNavigation.activeTab.localFileHbPath ?? null) : null))
/**
 * The file Save writes into: the tab's own, or the book's in the reader's HebrewBooks folder. Never the app's cache
 * (HebrewBooksDownloader.EvictCache deletes from it: what was saved there would be lost): there Save asks where.
 */
const savePath = computed(() => {
  const own = paneNavigation.activeTab.localFilePath
  if (own) return own
  const folder = settings.hebrewBooksLocalFolder
  return hebrewBookPath.value && folder && isSameOrUnder(hebrewBookPath.value, folder) ? hebrewBookPath.value : null
})

// ── Commentary panels around the PDF (DocumentCommentaryShell) ───────────────
const pdfView = shallowRef<InstanceType<typeof PdfReaderView> | null>(null)
/** The book a HebrewBooks edition is of, else the file's name: the panels' default book. */
const defaultBookName = computed(() => paneNavigation.activeTab.localFileHbBookTitle ?? paneNavigation.activeTab.localFileName ?? null)
/** The reader's place: the titles of the outline entry of the page shown and of its parents, root first. */
function outlinePlace(): readonly string[] | null {
  const view = pdfView.value
  const nodes = view?.outlineNodes ?? []
  const active = view?.activeOutlineNodeId
  if (active == null || !nodes.length) return null
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const path: string[] = []
  const seen = new Set<number>()
  let node = byId.get(active as number)
  while (node && !seen.has(node.id)) {
    seen.add(node.id)
    path.unshift(node.text)
    node = node.parentId == null ? undefined : byId.get(node.parentId)
  }
  return path
}
/** Why this tab's HebrewBooks download failed (or hung): shown in a popup on this page, Try again / Close. */
const downloadFailure = computed(() => (url.value ? null : localFileStore.downloadFailures[paneNavigation.activeTab.id] ?? null))

// ONE loading bar for the whole opening: first while the file is prepared (a HebrewBooks download, a Word conversion),
// then while the viewer loads the document (PdfReaderView says when it is done). It is the same element all along, at
// the top of the pane, so it does not restart or jump when the viewer takes over. The viewer's part fills by its
// steps to the first drawn page (not bytes of the file: only the needed parts are read, so that never reaches 100 %).
const viewerLoading = ref(true)
const viewerPercent = ref(0)
watch(() => [paneNavigation.activeTab.id, url.value] as const, () => { viewerLoading.value = true; viewerPercent.value = 0 })

// One-shot outline jump (tab.pdfInitialOutlineTarget, set when a HebrewBooks edition is opened
// from a text book): taken off the tab as soon as the view is about to show the file and handed
// to the view, which jumps there once the document is in. Cleared from the tab so a reload or a
// session restore opens at the saved reading place instead of jumping again.
const outlineTarget = ref<string | null>(null)
watch(
  () => [paneNavigation.activeTab.id, url.value, paneNavigation.activeTab.pdfInitialOutlineTarget] as const,
  ([tabId, fileUrl, target], previous) => {
    // Another tab or another file: the target taken earlier belongs to that one.
    if (previous && (previous[0] !== tabId || previous[1] !== fileUrl)) outlineTarget.value = null
    if (!fileUrl || !target) return
    outlineTarget.value = target
    tabStore.updateTabWithoutHistory(tabId, { pdfInitialOutlineTarget: undefined })
  },
  { immediate: true },
)

// One-shot page jump (tab.pdfInitialPage, set when an indexed folder search's PDF hit or a link to a page is opened):
// taken off the tab as the outline target is, so a reload opens at the saved reading place. The file on screen
// already (a link to it): the view goes there.
const initialPage = ref<number | null>(null)
watch(
  () => [paneNavigation.activeTab.id, url.value, paneNavigation.activeTab.pdfInitialPage] as const,
  ([tabId, fileUrl, page], previous) => {
    if (previous && (previous[0] !== tabId || previous[1] !== fileUrl)) initialPage.value = null
    if (!fileUrl || !page) return
    const onScreen = previous?.[0] === tabId && previous[1] === fileUrl
    if (!onScreen || !pdfView.value?.showPage(page)) initialPage.value = page
    tabStore.updateTabWithoutHistory(tabId, { pdfInitialPage: undefined })
  },
  { immediate: true },
)

// One-shot search (tab.pdfInitialSearch, a folder search's query with its PDF hit): taken off the tab like the page.
const initialSearch = ref<{ query: string; maxWordDistance: number; requireOrdered: boolean; keepFocus?: boolean } | null>(null)
watch(
  () => [paneNavigation.activeTab.id, url.value, paneNavigation.activeTab.pdfInitialSearch] as const,
  ([tabId, fileUrl, search], previous) => {
    if (previous && (previous[0] !== tabId || previous[1] !== fileUrl)) initialSearch.value = null
    if (!fileUrl || !search) return
    initialSearch.value = search
    tabStore.updateTabWithoutHistory(tabId, { pdfInitialSearch: undefined })
  },
  { immediate: true },
)

// Before the file is served (a HebrewBooks download, a Word conversion), the pane shows the
// viewer's own loading bar: filled by the download's percentage when the service reports one
// ("6.2 / 13.2 MB · 47%"), sliding otherwise. The viewer's bar takes over once the file loads.
const preparing = computed(() => !url.value && !!paneNavigation.activeTab.localFileConverting)
const downloadPercent = computed(() => {
  const m = /(\d+(?:\.\d+)?)\s*%/.exec(paneNavigation.activeTab.localFileDownloadProgress ?? '')
  return m ? Math.min(100, Number(m[1])) : NaN
})

// One bar for the whole opening: a download is its first 60 %, the viewer's steps the rest. Until the download
// reports its first percentage (and for a Word conversion, which has none) the bar slides.
const hadDownload = ref(false)
watch(() => paneNavigation.activeTab.id, () => { hadDownload.value = false })
watch(downloadPercent, (p) => { if (preparing.value && !Number.isNaN(p)) hadDownload.value = true })
const DOWNLOAD_SHARE = 60
/** The viewer's next step (usePdfScroller OPEN_STEP_PERCENT): the bar creeps toward it while the step runs. */
const VIEWER_STEPS = [10, 25, 30, 45, 70, 85, 100]
const preparingKnown = computed(() => preparing.value && !Number.isNaN(downloadPercent.value))
const target = computed(() => {
  if (preparing.value) return preparingKnown.value ? downloadPercent.value * DOWNLOAD_SHARE / 100 : NaN
  return hadDownload.value ? DOWNLOAD_SHARE + viewerPercent.value * (100 - DOWNLOAD_SHARE) / 100 : viewerPercent.value
})
const ceiling = computed(() => {
  if (preparing.value) return target.value
  const next = VIEWER_STEPS.find((s) => s > viewerPercent.value) ?? 100
  return hadDownload.value ? DOWNLOAD_SHARE + next * (100 - DOWNLOAD_SHARE) / 100 : next
})
// Shown value: jumps to each reached step, then creeps toward the next one (never reaching it) so the bar
// moves steadily while a step takes its time.
const shown = ref(NaN)
watch(target, (t) => { if (Number.isNaN(t)) shown.value = NaN; else if (!(shown.value >= t)) shown.value = t }, { immediate: true })
const loadingNow = computed(() => preparing.value || (!!url.value && viewerLoading.value))
// When the load ends the bar first fills to 100 %, then goes (after its width transition has run).
const finishing = ref(false)
const { start: finishSoon, stop: cancelFinish } = useTimeoutFn(() => { finishing.value = false; shown.value = NaN }, 400, { immediate: false })
watch(loadingNow, (on) => {
  if (on) { cancelFinish(); finishing.value = false; return }
  if (Number.isNaN(shown.value)) return
  shown.value = 100
  finishing.value = true
  finishSoon()
})
const showBar = computed(() => loadingNow.value || finishing.value)
useIntervalFn(() => {
  if (!loadingNow.value || Number.isNaN(shown.value)) return
  const room = ceiling.value - shown.value
  if (room > 0.5) shown.value += room * 0.08
}, 100)
</script>

<template>
  <div class="pdf-reader-page">
  <!-- One per tab and file: a new file starts with its own panels (the tab drops the old ones). -->
  <DocumentCommentaryShell
    :key="`${paneNavigation.activeTab.id}|${paneNavigation.activeTab.localFilePath ?? paneNavigation.activeTab.localFileName ?? ''}`"
    :tab-id="paneNavigation.activeTab.id"
    :default-book-name="defaultBookName"
    :default-book-id="paneNavigation.activeTab.pdfSourceBookId ?? null"
    :host-place="outlinePlace"
    :title="paneNavigation.activeTab.title ?? ''"
  >
  <template #default="{ toggle, open, canUseSidePanel }">
  <!-- Up while a HebrewBooks download runs too (url null): the download is part of the viewer, not a page of its own. -->
  <PdfReaderView
    v-if="url || preparing || downloadFailure"
    ref="pdfView"
    :key="paneNavigation.activeTab.id"
    :commentary-panels="{ canUseSidePanel, open }"
    @toggle-commentary="toggle"
    :url="url"
    :tab-id="paneNavigation.activeTab.id"
    :file-name="paneNavigation.activeTab.localFileName ?? null"
    :file-path="paneNavigation.activeTab.localFilePath ?? null"
    :search-path="hebrewBookPath"
    :save-path="savePath"
    :outline-target="outlineTarget"
    :initial-page="initialPage"
    :initial-search="initialSearch"
    @loading="viewerLoading = $event"
    @progress="viewerPercent = $event"
  />
  </template>
  </DocumentCommentaryShell>
  <!-- The download's status in the middle of the viewer: HebrewBooks icon, progress, cancel. -->
  <div v-if="preparing && paneNavigation.activeTab.localFileLoadingType === 'downloading'" class="pdf-reader-download">
    <IconHebrewBooks class="pdf-reader-download-icon" />
    <span class="pdf-reader-download-progress"><template v-if="paneNavigation.activeTab.localFileDownloadProgress">{{ $t('stores.downloading') }} {{ paneNavigation.activeTab.localFileDownloadProgress }}</template><template v-else>{{ $t('stores.preparingDownload') }}</template></span>
    <button class="pdf-reader-cancel" @click="localFileStore.cancelConversion(paneNavigation.activeTab.id)">{{ $t('stores.downloadCancel') }}</button>
  </div>
  <ConfirmDialog
    v-if="downloadFailure"
    :title="$t('stores.downloadFailedTitle')"
    :desc="downloadFailure"
    :extra-label="$t('stores.downloadRetry')"
    :cancel-label="$t('stores.downloadClose')"
    no-confirm
    enter-action="extra"
    @extra="localFileStore.retryHbDownload(paneNavigation.activeTab.id)"
    @cancel="localFileStore.closeFailedDownload(paneNavigation.activeTab.id)"
  />
  <TopProgressBar
    v-if="showBar"
    :label="$t('pdfReader.load.progress')"
    :percent="shown"
    :title="preparing ? (paneNavigation.activeTab.localFileDownloadProgress ?? undefined) : undefined"
    :delay-ms="0"
  />
  </div>
</template>

<style scoped>
.pdf-reader-page {
  position: relative;
  width: 100%;
  height: 100%;
  min-height: 0;
}
/* The download's status: icon, text and cancel, plain, in the middle of the viewer's pages area. */
.pdf-reader-download {
  position: absolute;
  top: 50%;
  left: 50%;
  transform: translate(-50%, -50%);
  z-index: 6;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 10px;
  max-width: calc(100% - 24px);
  box-sizing: border-box;
}
.pdf-reader-download-icon {
  /* greyed like the HebrewBooks catalog empty state (.state-icon) */
  font-size: 36px;
  color: var(--text-secondary);
  opacity: 0.5;
}
.pdf-reader-download-progress {
  font-size: 12px;
  color: var(--text-secondary);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.pdf-reader-cancel {
  height: 26px;
  padding: 0 12px;
  font-size: 12px;
  border: 1px solid var(--border-color);
  background: var(--control-bg);
  color: var(--text-primary);
  border-radius: 4px;
}
.pdf-reader-cancel:hover {
  background: var(--control-bg-hover);
}
</style>
