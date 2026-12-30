<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { isWithdrawn, pageImageWidth, pdfPageImage } from '@/features/user-space/pdfPageImages'
import FileExplorerDocument from './FileExplorerDocument.vue'
import type { ExplorerItem } from './useFileExplorer'

/** Explorer's preview pane: a PDF's first page, or a document's pages (FastDocView). */
const props = defineProps<{ item: ExplorerItem | null }>()
const WIDTH = 320
const hostWindow = useHostWindow()
const picture = ref('')
const loading = ref(false)
const documentPath = computed(() => props.item && !props.item.isFolder && opensInFastDocView(props.item.path) ? props.item.path : null)

watch(() => props.item, async (item, _before, onCleanup) => {
  const asking = new AbortController()
  onCleanup(() => asking.abort())
  picture.value = ''
  loading.value = false
  if (!item || item.isFolder || !/\.pdf$/i.test(item.name)) return
  loading.value = true
  try {
    const page = await pdfPageImage(item.path, 1, pageImageWidth(WIDTH, hostWindow.devicePixelRatio || 1), [], NaN, true, [], false, asking.signal)
    if (!asking.signal.aborted && !isWithdrawn(page)) picture.value = page.url
  } catch (err) {
    if (!asking.signal.aborted) console.error('[file explorer] preview failed', item.path, err)
  } finally {
    if (!asking.signal.aborted) loading.value = false
  }
}, { immediate: true })
</script>

<template>
  <div class="preview" :class="{ pages: documentPath }" data-testid="explorer-preview">
    <FileExplorerDocument v-if="documentPath" :key="documentPath" :path="documentPath" />
    <LoadingAnimation v-else-if="loading" />
    <img v-else-if="picture" class="page" :src="picture" alt="" />
    <p v-else class="none">{{ item ? $t('fileExplorer.noPreview') : $t('fileExplorer.choosePreview') }}</p>
  </div>
</template>

<style scoped>
.preview {
  position: relative;
  flex: 0 0 340px;
  max-width: 45%;
  overflow: auto;
  padding: 10px;
  border-inline-start: 1px solid var(--border-color);
}
.preview.pages {
  overflow: hidden;
  padding: 0;
}
.page {
  display: block;
  width: 100%;
  background: #fff;
  box-shadow: 0 1px 4px rgb(0 0 0 / 25%);
}
.none {
  margin-top: 40px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
