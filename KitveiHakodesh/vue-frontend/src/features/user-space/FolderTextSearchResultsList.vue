<script setup lang="ts">
import { computed, shallowRef, triggerRef, watch } from 'vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import { IconChevronDown20Regular } from '@iconify-prerendered/vue-fluent'
import FullTextSearchSnippet from '@/features/full-text-search/FullTextSearchSnippet.vue'
import { highlightFastDocViewSearchMatches } from '@/features/fast-doc-view/fastDocViewSearchHighlight'
import { logError } from '@/utils/errorLog'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import { folderTextSearchMoreHits, type FolderTextSearchFile, type FolderTextSearchHit, type FolderTextSearchPosition } from '@/webview-host/bridge'

/**
 * The folder search's results, drawn like the library search's list (FullTextSearchResultsList): a windowed
 * list (only the rows on screen exist), one row per file, the file as the header and its first hit as a
 * justified snippet. The search stops at a file's first hit; "more in this file" reads the next hits on request.
 */
const props = defineProps<{
  files: FolderTextSearchFile[]
  /** Bumped when `files` grows in place. */
  version: number
  /** A new search (a new array). */
  generation: number
  query: string
}>()
const emit = defineEmits<{ open: [path: string, blockIndex: number] }>()

const MORE_PAGE = 20

const count = computed(() => { props.version; return props.files.length })

// Torat Emet files and folders show their Hebrew names (Core LocalPathDisplay), as everywhere else; display only.
const pathDisplay = useLocalPathDisplayStore()
watch(
  () => [props.generation, props.version],
  () => {
    void pathDisplay.request(props.files.flatMap((f) => [
      { path: f.path, isFolder: false },
      { path: folderOf(f.path), isFolder: true },
    ]))
  },
  { immediate: true },
)

/** Further hits read per file (by path), and where the next page starts. Cleared with each search. */
type Expanded = { hits: FolderTextSearchHit[]; next: FolderTextSearchPosition; loading: boolean; error?: string }
const expanded = shallowRef(new Map<string, Expanded>())
watch(() => props.generation, () => { expanded.value = new Map() })
function expandedOf(path: string): Expanded | undefined {
  return expanded.value.get(path)
}
function nextOf(file: FolderTextSearchFile): FolderTextSearchPosition {
  return expandedOf(file.path)?.next ?? file.next
}

async function loadMore(file: FolderTextSearchFile) {
  const current = expandedOf(file.path) ?? { hits: [], next: file.next, loading: false }
  if (current.loading || current.next.done) return
  current.loading = true
  expanded.value.set(file.path, current)
  triggerRef(expanded)
  const asked = props.generation
  try {
    const page = await folderTextSearchMoreHits(file.path, props.query, current.next, MORE_PAGE)
    if (asked !== props.generation) return
    current.hits = [...current.hits, ...page.hits]
    current.next = page.next
    current.error = undefined
  } catch (e) {
    logError(`folder search: more hits in ${file.path}`, e)
    current.error = e instanceof Error ? e.message : String(e)
  } finally {
    current.loading = false
    triggerRef(expanded)
  }
}

function fileName(path: string): string {
  return pathDisplay.titleOf(path, false) || rawFileName(path)
}
function folderText(path: string): string {
  const folder = folderOf(path)
  return pathDisplay.pathOf(folder, true) || folder
}
function rawFileName(path: string): string {
  return path.substring(Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')) + 1)
}
function folderOf(path: string): string {
  return path.substring(0, Math.max(path.lastIndexOf('\\'), path.lastIndexOf('/')))
}
function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function hitHtml(hit: FolderTextSearchHit): string {
  return highlightFastDocViewSearchMatches(escapeHtml(hit.text), props.query)
}
</script>

<template>
  <div dir="rtl" class="results-wrap">
    <WindowedScroller
      :key="generation"
      class="scroller"
      :count="count"
      :end-padding-em="1"
      :row-source-version="version"
      tabindex="0"
    >
      <template #row="{ index }">
        <div v-if="files[index]" class="result-item">
          <div class="result-header" :title="files[index]!.path" @click="emit('open', files[index]!.path, files[index]!.first.blockIndex)">
            <span class="file-title">{{ fileName(files[index]!.path) }}</span>
            <span class="sep">›</span>
            <span class="folder-text">{{ folderText(files[index]!.path) }}</span>
          </div>
          <div class="hit" @click="emit('open', files[index]!.path, files[index]!.first.blockIndex)">
            <span v-if="files[index]!.first.isNote" class="note-label">{{
              $t(files[index]!.first.isEndnote ? 'userSpace.folderSearchEndnote' : 'userSpace.folderSearchFootnote', { label: files[index]!.first.noteLabel })
            }}</span>
            <FullTextSearchSnippet :html="hitHtml(files[index]!.first)" />
          </div>
          <div
            v-for="(hit, i) in expandedOf(files[index]!.path)?.hits ?? []"
            :key="i"
            class="hit hit--more"
            @click="emit('open', files[index]!.path, hit.blockIndex)"
          >
            <span v-if="hit.isNote" class="note-label">{{
              $t(hit.isEndnote ? 'userSpace.folderSearchEndnote' : 'userSpace.folderSearchFootnote', { label: hit.noteLabel })
            }}</span>
            <FullTextSearchSnippet :html="hitHtml(hit)" />
          </div>
          <div v-if="expandedOf(files[index]!.path)?.error" class="more-error">{{ expandedOf(files[index]!.path)!.error }}</div>
          <button
            v-if="!nextOf(files[index]!).done"
            class="more-btn"
            type="button"
            :disabled="expandedOf(files[index]!.path)?.loading"
            @click="loadMore(files[index]!)"
          >
            <IconChevronDown20Regular />
            {{ $t('userSpace.folderSearchMoreInFile') }}
          </button>
        </div>
      </template>
    </WindowedScroller>
  </div>
</template>

<style scoped>
.results-wrap {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  position: relative;
  display: flex;
  flex-direction: column;
}
.results-wrap > :deep(.windowed-scroller) {
  flex: 1;
  min-height: 0;
}
.scroller {
  overflow-x: hidden;
  outline: none;
}
/* The library search's row (FullTextSearchResultsList): the book view's text measure, centred. */
.result-item {
  padding: 8px var(--page-gutter, 14px);
  max-width: var(--lines-content-max-width, none);
  margin-inline: auto;
  border-radius: 6px;
}
@container app-shell (min-width: 600px) {
  .result-item {
    padding-inline: var(--page-gutter, 24px);
  }
}
.result-header {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-bottom: 4px;
  font-family: var(--header-font);
  font-weight: 500;
  min-width: 0;
  overflow: hidden;
  color: var(--accent-color);
  cursor: pointer;
  transition: color 120ms;
}
.result-header:hover {
  color: color-mix(in srgb, var(--accent-color) 60%, white);
}
.file-title {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 1;
  min-width: 0;
}
.sep {
  color: var(--text-secondary);
  font-size: 0.85em;
  flex-shrink: 0;
}
.folder-text {
  font-size: 0.85em;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  flex-shrink: 2;
  min-width: 0;
  direction: ltr;
  unicode-bidi: plaintext;
}
.hit {
  cursor: pointer;
  border-radius: 4px;
}
.hit:hover {
  background: var(--hover-bg);
}
.hit--more {
  margin-top: 6px;
  padding-inline-start: 10px;
  border-inline-start: 2px solid var(--border-color);
}
.note-label {
  display: block;
  font-size: 0.8em;
  color: var(--text-secondary);
}
.more-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  margin-top: 4px;
  border: none;
  background: none;
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.85em;
  cursor: pointer;
  padding: 2px 4px;
  border-radius: 4px;
}
.more-btn:hover:not(:disabled) {
  color: var(--accent-color);
}
.more-btn:disabled {
  opacity: 0.5;
  cursor: progress;
}
.more-error {
  font-size: 0.85em;
  color: var(--text-secondary);
}
</style>
