<script setup lang="ts">
import { ref, watch } from 'vue'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import { folderIndexBlocks } from '@/webview-host/bridge'
import { opensInFastDocView } from '@/utils/fastDocViewFiles'
import { isWithdrawn, pageImageWidth, pdfPageImage } from '@/features/user-space/pdfPageImages'
import type { ExplorerItem } from './useFileExplorer'

/** Explorer's preview pane: a PDF's first page, or the beginning of a document's text. */
const props = defineProps<{ item: ExplorerItem | null }>()
const PARAGRAPHS = 60
const WIDTH = 320
const hostWindow = useHostWindow()
const picture = ref('')
const text = ref<string[]>([])
const loading = ref(false)

watch(() => props.item, async (item, _before, onCleanup) => {
  const asking = new AbortController()
  onCleanup(() => asking.abort())
  picture.value = ''
  text.value = []
  loading.value = false
  if (!item || item.isFolder) return
  loading.value = true
  try {
    if (/\.pdf$/i.test(item.name)) {
      const page = await pdfPageImage(item.path, 1, pageImageWidth(WIDTH, hostWindow.devicePixelRatio || 1), [], NaN, true, [], false, asking.signal)
      if (!asking.signal.aborted && !isWithdrawn(page)) picture.value = page.url
    } else if (opensInFastDocView(item.path)) {
      const { texts } = await folderIndexBlocks({ path: item.path, from: 0, count: PARAGRAPHS, indexed: false })
      if (!asking.signal.aborted) text.value = texts.filter((line) => line.trim())
    }
  } catch (err) {
    if (!asking.signal.aborted) console.error('[file explorer] preview failed', item.path, err)
  } finally {
    if (!asking.signal.aborted) loading.value = false
  }
}, { immediate: true })
</script>

<template>
  <div class="preview" data-testid="explorer-preview">
    <LoadingAnimation v-if="loading" />
    <img v-else-if="picture" class="page" :src="picture" alt="" />
    <div v-else-if="text.length" class="text"><p v-for="(line, index) in text" :key="index" dir="auto">{{ line }}</p></div>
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
.page {
  display: block;
  width: 100%;
  background: #fff;
  box-shadow: 0 1px 4px rgb(0 0 0 / 25%);
}
.text {
  font-size: 13px;
  line-height: 1.6;
  color: var(--text-primary);
}
.text p {
  margin: 0 0 6px;
}
.none {
  margin-top: 40px;
  text-align: center;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
