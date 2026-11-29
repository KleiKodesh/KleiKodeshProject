<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useTabStore } from '@/stores/tabStore'
import PdfReaderView from './PdfReaderView.vue'
import TopProgressBar from '@/components/TopProgressBar.vue'
// After PdfReaderView (and so pdf_viewer.css): the viewer in the app's theme and page filter.
import './pdfReaderTheme.css'

/**
 * The /pdf-view route on the new viewer: the tab's PDF in PdfReaderView. Keyed by the tab, not
 * the url: the view reopens a new url itself, and a Save As re-points the tab at the new file
 * while the view keeps showing it (no remount, page and zoom kept).
 */
const paneNavigation = usePaneNavigation()
const url = computed(() => paneNavigation.activeTab.localFileVirtualUrl ?? null)
const tabStore = useTabStore()

// ONE loading bar for the whole opening: first while the file is prepared (a HebrewBooks download, a Word conversion),
// then while the viewer loads the document (PdfReaderView says when it is done). It is the same element all along, at
// the top of the pane, so it does not restart or jump when the viewer takes over. The viewer's own load progress is
// not shown as a percentage: only the needed parts of the file are read, so it never reaches 100 % (it stalled at
// 16-20 %); only a download's percentage is real.
const viewerLoading = ref(true)
watch(() => [paneNavigation.activeTab.id, url.value] as const, () => { viewerLoading.value = true })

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

// Before the file is served (a HebrewBooks download, a Word conversion), the pane shows the
// viewer's own loading bar: filled by the download's percentage when the service reports one
// ("6.2 / 13.2 MB · 47%"), sliding otherwise. The viewer's bar takes over once the file loads.
const preparing = computed(() => !url.value && !!paneNavigation.activeTab.localFileConverting)
const downloadPercent = computed(() => {
  const m = /(\d+(?:\.\d+)?)\s*%/.exec(paneNavigation.activeTab.localFileDownloadProgress ?? '')
  return m ? Math.min(100, Number(m[1])) : NaN
})
</script>

<template>
  <div class="pdf-reader-page">
  <PdfReaderView
    v-if="url"
    :key="paneNavigation.activeTab.id"
    :url="url"
    :tab-id="paneNavigation.activeTab.id"
    :file-name="paneNavigation.activeTab.localFileName ?? null"
    :file-path="paneNavigation.activeTab.localFilePath ?? null"
    :outline-target="outlineTarget"
    @loading="viewerLoading = $event"
  />
  <div v-else-if="preparing" class="pdf-reader-preparing" />
  <TopProgressBar
    v-if="preparing || (url && viewerLoading)"
    :label="$t('pdfReader.load.progress')"
    :percent="preparing ? downloadPercent : undefined"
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
/* The pages area while the file is being prepared, with the shared loading bar (TopProgressBar). */
.pdf-reader-preparing {
  position: relative;
  width: 100%;
  height: 100%;
  background: var(--bg-secondary);
}
</style>
