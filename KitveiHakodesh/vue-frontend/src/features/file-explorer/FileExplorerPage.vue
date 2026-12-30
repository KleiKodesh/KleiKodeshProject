<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { openLocalFileInTab } from '@/composables/openLocalFileInTab'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import { useIsInNavSidePanel } from '@/layout/useNavSidePanel'
import { useSettingsStore } from '@/stores/settingsStore'
import { useTabStore } from '@/stores/tabStore'
import { t } from '@/i18n'
import LoadingAnimation from '@/components/LoadingAnimation.vue'
import MessageBanner from '@/components/MessageBanner.vue'
import FileExplorerAddressBar from './FileExplorerAddressBar.vue'
import FileExplorerDetails from './FileExplorerDetails.vue'
import FileExplorerTree from './FileExplorerTree.vue'
import { clearFileIcons } from './useFileIcons'
import { useFileExplorer, type ExplorerItem } from './useFileExplorer'

// Windows' File Explorer inside the app: its look, the catalog's ways (one click opens, the page returns to where it was).
const pane = usePaneNavigation()
const tabStore = useTabStore()
const { fileExplorerLastPath, fileExplorerTreeWidth, fileExplorerTreeOpen } = storeToRefs(useSettingsStore())
const tabId = pane.activeTabId

const { path, entries, otherFiles, loading, error, crumbs, canBack, canForward, canUp, start, open, back, forward, up, refresh } = useFileExplorer({
  savedPath: pane.activeTab.explorerPath ?? fileExplorerLastPath.value,
  onPath: (folder) => {
    fileExplorerLastPath.value = folder
    tabStore.updateTab(tabId, { explorerPath: folder })
  },
})
onMounted(() => { void start(); focusList() })
// A folder opened here from outside (a home tile, a path in the app's address bar) while the page is on screen.
watch(() => pane.activeTab.explorerPath, (folder) => { if (pane.activeTabId === tabId && folder !== undefined && folder !== path.value) void open(folder) })

// ── Keys: the page has them, whatever was clicked ────────────────────────────
const root = ref<HTMLElement | null>(null)
const details = ref<InstanceType<typeof FileExplorerDetails> | null>(null)
function focusList() {
  root.value?.focus({ preventScroll: true })
}
function onKeydown(event: KeyboardEvent) {
  if (details.value?.onKeydown(event)) event.preventDefault()
}

// ── Opening ──────────────────────────────────────────────────────────────────
function openFolder(folder: string, inNewTab = false) {
  if (inNewTab) pane.openTab({ route: '/file-explorer', title: t('stores.tabTitle.fileExplorer'), explorerPath: folder })
  else void open(folder)
  focusList()
}
function openItem(item: ExplorerItem, inNewTab: boolean) {
  if (item.isFolder) openFolder(item.path, inNewTab)
  else void openLocalFileInTab(pane, item, inNewTab)
}

// ── The side tree: not in the rail's side panel ──────────────────────────────
const inSidePanel = useIsInNavSidePanel()
const showTree = computed(() => !inSidePanel && fileExplorerTreeOpen.value)
const hostWindow = useHostWindow()
const dragging = ref<{ x: number; width: number } | null>(null)
function startDrag(event: PointerEvent) {
  dragging.value = { x: event.clientX, width: fileExplorerTreeWidth.value }
}
useEventListener(hostWindow, 'pointermove', (event: PointerEvent) => {
  if (!dragging.value) return
  const moved = event.clientX - dragging.value.x
  const rtl = hostWindow.getComputedStyle(root.value!).direction === 'rtl'
  fileExplorerTreeWidth.value = Math.min(480, Math.max(140, dragging.value.width + (rtl ? -moved : moved)))
})
useEventListener(hostWindow, ['pointerup', 'pointercancel'], () => (dragging.value = null))
</script>

<template>
  <div ref="root" class="file-explorer" :class="{ dragging }" tabindex="-1" @keydown="onKeydown">
    <FileExplorerAddressBar
      :path="path"
      :crumbs="crumbs"
      :can-back="canBack"
      :can-forward="canForward"
      :can-up="canUp"
      @back="back(); focusList()"
      @forward="forward(); focusList()"
      @up="up(); focusList()"
      @refresh="clearFileIcons(); refresh(); focusList()"
      @open="openFolder($event)"
      @done="focusList"
    />
    <div class="body">
      <template v-if="showTree">
        <div class="tree-pane" :style="{ width: `${fileExplorerTreeWidth}px` }"><FileExplorerTree :path="path" @open="openFolder" /></div>
        <div class="divider" @pointerdown.prevent="startDrag" />
      </template>
      <div class="content">
        <MessageBanner v-if="error" class="message" :message="$t(`fileExplorer.error.${error}`)" :dismissible="false" />
        <LoadingAnimation v-else-if="loading && !entries.length" />
        <p v-else-if="!entries.length" class="empty">{{ $t('fileExplorer.empty') }}</p>
        <FileExplorerDetails v-else ref="details" :items="entries" @open="openItem" />
      </div>
    </div>
    <div class="status-line">
      <span>{{ $t('fileExplorer.items', { n: entries.length }) }}</span>
      <span v-if="otherFiles">{{ $t('fileExplorer.otherFiles', { n: otherFiles }) }}</span>
    </div>
  </div>
</template>

<style scoped>
.file-explorer {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  outline: none;
  background: var(--bg-primary);
}
.file-explorer.dragging {
  cursor: col-resize;
  user-select: none;
}
.body {
  display: flex;
  flex: 1;
  min-height: 0;
  border-top: 1px solid var(--border-color);
}
.tree-pane {
  flex-shrink: 0;
  max-width: 60%;
  padding-top: 6px;
}
.divider {
  flex-shrink: 0;
  width: 5px;
  border-inline-start: 1px solid var(--border-color);
  cursor: col-resize;
}
.content {
  position: relative;
  display: flex;
  flex-direction: column;
  flex: 1;
  min-width: 0;
}
.message {
  margin: 12px;
}
.empty {
  margin: 24px 12px;
  text-align: center;
  font-size: 13px;
  color: var(--text-secondary);
}
.status-line {
  display: flex;
  align-items: center;
  gap: 16px;
  height: 26px;
  flex-shrink: 0;
  padding: 0 14px;
  font-size: 12px;
  color: var(--text-secondary);
}
</style>
