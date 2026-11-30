<script setup lang="ts">
import { ref, shallowRef, triggerRef, watch } from 'vue'
import { WindowedScroller } from 'vue-windowed-scroller'
import FullTextSearchSnippet from '@/features/full-text-search/FullTextSearchSnippet.vue'
import { highlightFastDocViewSearchMatches } from '@/features/fast-doc-view/fastDocViewSearchHighlight'
import { useLocalPathDisplayStore } from '@/stores/localPathDisplayStore'
import type { FolderTextSearchFile, FolderTextSearchHit } from '@/webview-host/bridge'

/**
 * The folder search's results, drawn like the library search's list (FullTextSearchResultsList): a windowed
 * list (only the rows on screen exist) with ONE ROW PER HIT - every hit paragraph and note of every file,
 * each with its file as the header and the text around the hit as a justified snippet.
 */
const props = defineProps<{
  files: FolderTextSearchFile[]
  /** Bumped when `files` grows in place. */
  version: number
  /** A new search (a new array). */
  generation: number
  query: string
}>()
const emit = defineEmits<{ open: [path: string, blockIndex: number, isNote: boolean] }>()

type Row = { path: string; hit: FolderTextSearchHit }

/**
 * The files' hits as rows, in found order, kept in place: a version bump appends only the NEW files' rows
 * (`filesRead` says how far `files` was read), so a poll costs its new hits, never all of them. A new search
 * (generation) or a new `files` array (the page's scope changed) starts over, once.
 */
const rows = shallowRef<Row[]>([])
const rowCount = ref(0)
let filesRead = 0
let readArray: FolderTextSearchFile[] | null = null
let readGeneration = -1

// Torat Emet files and folders show their Hebrew names (Core LocalPathDisplay), as everywhere else; display only.
const pathDisplay = useLocalPathDisplayStore()
const askedPaths = new Set<string>()

function readRows() {
  if (props.generation !== readGeneration) askedPaths.clear()
  if (props.files !== readArray || props.generation !== readGeneration) {
    readArray = props.files
    readGeneration = props.generation
    filesRead = 0
    rows.value = []
  }
  const out = rows.value
  const names: { path: string; isFolder: boolean }[] = []
  for (; filesRead < props.files.length; filesRead++) {
    const file = props.files[filesRead]!
    for (const hit of file.hits) out.push({ path: file.path, hit })
    if (!askedPaths.has(file.path)) {
      askedPaths.add(file.path)
      names.push({ path: file.path, isFolder: false })
      const folder = folderOf(file.path)
      if (!askedPaths.has(folder)) {
        askedPaths.add(folder)
        names.push({ path: folder, isFolder: true })
      }
    }
  }
  if (names.length) void pathDisplay.request(names)
  rowCount.value = out.length
  triggerRef(rows)
}
watch(() => [props.generation, props.version, props.files], readRows, { immediate: true })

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
  // A query language (wildcards, fuzzy, several words...): the service names the matched words; a plain word is marked by its text.
  const marks = hit.marks
  if (!marks?.length) return highlightFastDocViewSearchMatches(escapeHtml(hit.text), props.query)
  let html = ''
  let at = 0
  for (let i = 0; i + 1 < marks.length; i += 2) {
    const start = marks[i]!
    const end = start + marks[i + 1]!
    if (start < at || end > hit.text.length) continue
    html += escapeHtml(hit.text.slice(at, start)) + '<mark class="search-match">' + escapeHtml(hit.text.slice(start, end)) + '</mark>'
    at = end
  }
  return html + escapeHtml(hit.text.slice(at))
}
</script>

<template>
  <div dir="rtl" class="results-wrap">
    <WindowedScroller
      :key="generation"
      class="scroller"
      :count="rowCount"
      :end-padding-em="1"
      :row-source-version="version"
      tabindex="0"
    >
      <template #row="{ index }">
        <div v-if="rows[index]" class="result-item" @click="emit('open', rows[index]!.path, rows[index]!.hit.blockIndex, rows[index]!.hit.isNote)">
          <div class="result-header" :title="rows[index]!.path">
            <span class="file-title">{{ fileName(rows[index]!.path) }}</span>
            <span class="sep">›</span>
            <span class="folder-text">{{ folderText(rows[index]!.path) }}</span>
          </div>
          <span v-if="rows[index]!.hit.isNote" class="note-label">{{
            $t(rows[index]!.hit.isEndnote ? 'userSpace.folderSearchEndnote' : 'userSpace.folderSearchFootnote', { label: rows[index]!.hit.noteLabel })
          }}</span>
          <FullTextSearchSnippet :html="hitHtml(rows[index]!.hit)" />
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
  cursor: pointer;
}
.result-item:hover {
  background: var(--hover-bg);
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
.note-label {
  display: block;
  font-size: 0.8em;
  color: var(--text-secondary);
}
</style>
