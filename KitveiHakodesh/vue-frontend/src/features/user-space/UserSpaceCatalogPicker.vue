<script setup lang="ts">
import DialogShell from '@/components/DialogShell.vue'
import { computed, onMounted, reactive, ref, shallowRef } from 'vue'
import { IconArrowRight20Regular, IconFolder20Filled } from '@iconify-prerendered/vue-fluent'
import { getCategoryContents } from '@/webview-host/seforimApi'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import { t } from '@/i18n'


// Walks the catalog's folders - the same shelves the catalog page browses - and hands back
// the one the user picks. Folders only: a user-space root is a folder, never a book.
// Each folder's subfolders load from Core when it is entered (GetCategoryContents).
const emit = defineEmits<{ pick: [CategoryNode]; pickAll: []; cancel: [] }>()

const browseRoot = reactive<CategoryNode>({ id: -1, parentId: null, title: '', level: -1, children: [], books: [] }) as CategoryNode
const loadedIds = new Set<number>()
const busy = ref(false)
/** Why the last folder could not be read; cleared on the next try. */
const loadError = ref<string | null>(null)
/** The folder whose read failed, for the retry. */
const failedNode = shallowRef<CategoryNode | null>(null)

async function loadFolder(node: CategoryNode): Promise<boolean> {
  if (loadedIds.has(node.id)) return true
  busy.value = true
  loadError.value = null
  try {
    const top = node === browseRoot
    const contents = await getCategoryContents(top ? null : node.id)
    node.children = contents.folders.map(
      (f) => reactive<CategoryNode>({ id: f.id, parentId: top ? null : node.id, title: f.title, level: node.level + 1, bookCount: f.bookCount, children: [], books: [] }) as CategoryNode,
    )
    loadedIds.add(node.id)
    return true
  } catch (e) {
    loadError.value = (e instanceof Error && e.message) || t('stores.loadError')
    failedNode.value = node
    return false
  } finally {
    busy.value = false
  }
}
onMounted(() => void loadFolder(browseRoot))

/** The folders entered so far, below the root. */
const trail = shallowRef<CategoryNode[]>([])
const current = computed(() => trail.value[trail.value.length - 1] ?? browseRoot)

async function enter(node: CategoryNode) {
  if (busy.value) return
  if (await loadFolder(node)) trail.value = [...trail.value, node]
}
function back() {
  trail.value = trail.value.slice(0, -1)
  loadError.value = null
}
/** The error line retries what failed: the top level, or the folder that could not be entered. */
function retry() {
  if (busy.value) return
  if (failedNode.value === browseRoot) void loadFolder(browseRoot)
  else if (failedNode.value) void enter(failedNode.value)
}

</script>

<template>
  <DialogShell
    width="420px"
    :card-style="{ height: 'min(520px, calc(100vh - 64px))', maxHeight: 'none' }"
    :aria-label="$t('userSpace.picker.title')"
    @close="emit('cancel')"
  >
    <template #title><p class="dlg-title">{{ $t('userSpace.picker.title') }}</p></template>
        <div class="picker-path">
          <button v-if="trail.length" class="bar-btn" :title="$t('userSpace.picker.back')" @click="back">
            <IconArrowRight20Regular />
          </button>
          <span class="picker-path-text">{{ trail.map((n) => n.title).join(' / ') }}</span>
        </div>
        <div class="picker-list">
          <button v-if="loadError" class="picker-empty picker-error" :title="$t('bookCatalog.retry')" @click="retry">{{ loadError }}</button>
          <p v-else-if="!current.children.length && !busy && !loadError" class="picker-empty">{{ $t('userSpace.picker.noSubfolders') }}</p>
          <button v-for="node in current.children" :key="node.id" class="picker-row" @click="enter(node)">
            <IconFolder20Filled class="picker-folder-icon" />
            <span class="picker-row-title">{{ node.title }}</span>
          </button>
        </div>
    <template #actions>
      <div class="dlg-actions">
        <button class="dlg-btn" @click="emit('cancel')">{{ $t('components.cancel') }}</button>
        <!-- At the top: the whole catalog is one root of its own. -->
        <button v-if="!trail.length" class="dlg-btn primary picker-ok-btn" @click="emit('pickAll')">{{ $t('userSpace.picker.addWholeCatalog') }}</button>
        <button
          v-if="trail.length"
          class="dlg-btn primary picker-ok-btn"
          @click="emit('pick', current)"
        >{{ $t('userSpace.picker.addThis', { title: current.title }) }}</button>
      </div>
    </template>
  </DialogShell>
</template>

<style scoped>
.picker-path {
  display: flex;
  align-items: center;
  gap: 6px;
  min-height: 24px;
  font-size: 12px;
  color: var(--text-secondary);
}
.picker-path-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* Compact rows, the same as the commentary panel's book picker (CommentaryFilterTabs .book-tab).
   The list fills the card's height and scrolls itself (the dialog body would otherwise grow with it). */
.picker-list {
  flex: 1 1 0;
  min-height: 120px;
  overflow-y: auto;
  scrollbar-width: thin;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 2px 4px;
}
.picker-empty {
  padding: 16px;
  font-size: 13px;
  color: var(--text-secondary);
  text-align: center;
}
.picker-error {
  width: 100%;
  cursor: pointer;
  color: var(--status-error, var(--text-secondary));
}
.picker-row {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  min-height: 26px;
  padding: 2px 6px;
  border-radius: 4px;
  text-align: start;
  font-size: 12px;
  color: var(--text-primary);
}
.picker-row:hover {
  background: var(--hover-bg);
}
.picker-folder-icon {
  flex-shrink: 0;
  font-size: 16px;
  color: #E3AC2A; /* the catalog list's folder colour */
}
.picker-row-title {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.picker-ok-btn {
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
