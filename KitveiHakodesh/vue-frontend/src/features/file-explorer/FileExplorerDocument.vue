<script setup lang="ts">
import { computed, onMounted, ref, useId } from 'vue'
import { useStyleTag } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import FastDocViewPagedView from '@/features/fast-doc-view/FastDocViewPagedView.vue'
import { useFastDocViewDocument } from '@/features/fast-doc-view/useFastDocViewDocument'
import { useFastDocViewEmbeddedFonts, withoutEmbeddedFonts } from '@/features/fast-doc-view/useFastDocViewEmbeddedFonts'
import { useFastDocViewNotes } from '@/features/fast-doc-view/useFastDocViewNotes'
import { fastDocViewApi } from '@/webview-host/fastDocViewApi'
import { useSettingsStore } from '@/stores/settingsStore'

/** A document's own pages in the preview pane, drawn by FastDocView as in its tab (FastDocViewPage), to look at only. Keyed by its path. */
const props = defineProps<{ path: string }>()
const settingsStore = useSettingsStore()
const hostWindow = useHostWindow()
const doc = useFastDocViewDocument({ api: fastDocViewApi, hostWindow: () => hostWindow })
const { summary, openedTimes, error, isIndexComplete, indexBuildFailed } = doc
const notes = useFastDocViewNotes({ api: fastDocViewApi, summary, openedTimes, reopenIfSourceChanged: doc.reopenIfSourceChanged })

const scopeId = `file-explorer-preview-${useId()}`
useStyleTag(computed(() => {
  const css = summary.value?.stylesheet
  return css ? `@scope ([data-fast-doc-view-root="${scopeId}"]) {\n${withoutEmbeddedFonts(css)}\n}` : ''
}))
useFastDocViewEmbeddedFonts(fastDocViewApi, () => summary.value?.documentId, openedTimes, () => summary.value?.stylesheet, () => hostWindow.document.fonts)

// As in the tab: pages are laid out once, from the finished index.
const ready = computed(() => !!summary.value && (isIndexComplete.value || indexBuildFailed.value))
const zoom = ref(100)
onMounted(() => void doc.open(props.path).catch((err) => console.error('[file explorer] preview failed', props.path, err)))
</script>

<template>
  <p v-if="error" class="none">{{ $t('fileExplorer.noPreview') }}</p>
  <LoadingAnimation v-else-if="!ready" />
  <FastDocViewPagedView
    v-else
    :key="`${summary!.documentId}|${settingsStore.censorCacheKey}|${settingsStore.cleanTextFlags}`"
    class="document"
    :api="fastDocViewApi"
    :read-blocks="doc.readBlocks"
    :read-notes="notes.readNotes"
    :notes-of-blocks="notes.notesOfBlocks"
    :summary="summary!"
    :file-path="path"
    :zoom="zoom"
    fit="width"
    :initial-block="0"
    :scope-id="scopeId"
    :reopen-if-source-changed="doc.reopenIfSourceChanged"
    :dir="summary!.isRightToLeft ? 'rtl' : 'ltr'"
    @zoom-change="zoom = $event"
    @click.capture.prevent
  />
</template>

<style scoped>
.document {
  height: 100%;
}
.none {
  margin-top: 40px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
