<script setup lang="ts">
import { ref, watch, onBeforeUnmount, defineAsyncComponent } from 'vue'
import { disposeLocalFileHost, restoreLocalFile } from '@/webview-host/bridge'
import { usePaneNavigation } from '@/composables/usePaneNavigation'

// The HTML viewer reads its page off the (stand-in) tab, exactly as in a real tab.
const HtmlViewPage = defineAsyncComponent(() => import('@/features/html-view/HtmlViewPage.vue'))

const props = defineProps<{ filePath: string }>()
const navigation = usePaneNavigation()
const failed = ref(false)
const ready = ref(false)

// The widget's host registration, given back exactly once (the same rule as a tab's: stores/tabFileRegistrations.ts).
// The stand-in tab is not in the tab store, so the widget holds it itself: the earlier file is released only after
// the new one is registered, and the held one when the widget goes away.
let held: string | null = null
let gone = false

async function show(filePath: string) {
  const restored = await restoreLocalFile(filePath)
  if (gone || filePath !== props.filePath) {
    // Unmounted, or the widget moved on to another file while this one was being served: give it straight back.
    if (restored?.url) disposeLocalFileHost(filePath)
    return
  }
  if (!restored?.url) { failed.value = true; ready.value = false; return }
  const previous = held
  held = filePath
  if (previous) disposeLocalFileHost(previous)
  failed.value = false
  // Always run the Otzaria add-in bridge: an add-in needs it, and on a plain page it
  // stays inert (see useOtzariaAddinBridge).
  navigation.updateActiveTab({
    localFilePath: filePath,
    localFileVirtualUrl: restored.url,
    isOtzariaAddin: true,
  })
  ready.value = true
}

watch(() => props.filePath, (filePath) => { void show(filePath) }, { immediate: true })

onBeforeUnmount(() => {
  gone = true
  if (held) disposeLocalFileHost(held)
  held = null
})
</script>

<template>
  <div v-if="failed" class="custom-widget-error">{{ $t('layout.widgets.fileMissing', { path: filePath }) }}</div>
  <HtmlViewPage v-else-if="ready" />
  <div v-else class="custom-widget-error">{{ $t('layout.widgets.loading') }}</div>
</template>

<style scoped>
.custom-widget-error { padding: 16px; font-size: 13px; color: var(--text-secondary); word-break: break-all; }
</style>
