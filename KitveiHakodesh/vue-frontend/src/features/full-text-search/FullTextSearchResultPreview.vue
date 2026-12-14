<script setup lang="ts">
/**
 * Fixed-height windowed live preview of a search result — replaces the clamped
 * snippet while open. Scrolling toward either edge loads more lines in that
 * direction (VueUse useInfiniteScroll); the composable trims the opposite edge
 * past its cap, so only a bounded window is ever in memory.
 */
import { computed, ref, watch, nextTick } from 'vue'
import { useSettingsStore } from '@/stores/settingsStore'
import { until } from '@vueuse/core'
import { useHostInfiniteScroll } from '@/composables/useHostInfiniteScroll'
import { usePaneNavigation } from '@/composables/usePaneNavigation'
import WordLinkTooltip from '@/features/book-view/lines/WordLinkTooltip.vue'
import { useWordLinkTooltip } from '@/features/book-view/lines/useWordLinkTooltip'
import { useLineNotesTooltip } from '@/features/book-view/lines/useLineNotes'
import BookViewAbbrevTooltip from '@/features/book-view/lines/BookViewAbbrevTooltip.vue'
import { useBookViewAbbrevTooltip } from '@/features/book-view/lines/useBookViewAbbrevTooltip'
import type { PreviewState } from './useFullTextSearchPreview'
import { SEARCH_LANDING_CLASS } from '@/features/book-view/lines/useBookViewLineRenderer'
import { teamimFontStyle } from '@/utils/teamimFont'

const props = defineProps<{
  state: PreviewState
  /** Censor pass — same one the snippet path uses. */
  renderHtml: (html: string) => string
  loadAbove: () => Promise<number>
  loadBelow: () => Promise<number>
  /** Reload the seed window around the matched line (it may have been trimmed out). */
  reseed: () => Promise<void>
}>()

const boxEl = ref<HTMLElement | null>(null)

// Paragraph mode (settings: lines layout 'flow'), as in the book view's lines view: the lines
// between blocks run on as spans of one paragraph, the same standsAsBlock rule decides which
// line is a block of its own. In 'rows' every line is its own block, as before.
const settingsStore = useSettingsStore()
type PreviewGroup =
  | { key: number; kind: 'block'; line: PreviewState['lines'][number] }
  | { key: number; kind: 'paragraph'; lines: PreviewState['lines'] }
const groups = computed<PreviewGroup[]>(() => {
  const flow = settingsStore.linesLayout === 'flow'
  const out: PreviewGroup[] = []
  for (const line of props.state.lines) {
    if (!flow || line.block) {
      out.push({ key: line.id, kind: 'block', line })
      continue
    }
    const last = out[out.length - 1]
    if (last?.kind === 'paragraph') last.lines.push(line)
    else out.push({ key: line.id, kind: 'paragraph', lines: [line] })
  }
  return out
})

// Blocks the mount-time edge checks until the initial scroll position is applied —
// otherwise the top loader fires at scrollTop 0 before the seed/restore lands.
const ready = ref(false)

useHostInfiniteScroll(boxEl, () => loadAnchored('bottom'), {
  distance: 30,
  direction: 'bottom',
  canLoadMore: () => ready.value && !props.state.atEnd && !props.state.loading,
})

useHostInfiniteScroll(boxEl, () => loadAnchored('top'), {
  distance: 30,
  direction: 'top',
  canLoadMore: () => ready.value && !props.state.atStart && !props.state.loading,
})

// A load can move content on BOTH sides of the viewport: prepends grow the height
// above it, and past the window cap the opposite edge is trimmed as well. Anchor on
// the line nearest the loading edge — it survives both the load and the far-edge
// trim — and shift scrollTop by however far it moved, keeping the visible text still
// (manual anchoring; overflow-anchor is disabled on the box so the browser doesn't
// also try to compensate).
async function loadAnchored(edge: 'top' | 'bottom') {
  const box = boxEl.value
  if (!box) return
  const rows = box.querySelectorAll<HTMLElement>('.preview-line')
  const anchor = edge === 'top' ? rows[0] : rows[rows.length - 1]
  const anchorId = anchor?.dataset.lineId
  const prevOffset = anchor?.offsetTop ?? 0
  if (!(await (edge === 'top' ? props.loadAbove() : props.loadBelow()))) return
  await nextTick()
  // Found again by line id: a paragraph that gained lines may have been re-created, so the old element can be gone.
  const moved = anchorId ? box.querySelector<HTMLElement>(`[data-line-id="${anchorId}"]`) : null
  if (moved) box.scrollTop += moved.offsetTop - prevOffset
}

// Position once lines exist: restore the saved scroll (reopen, or remount after
// virtual-list recycling), else seed with the matched line at the window top.
let positioned = false
watch(
  () => props.state.lines.length,
  async (len) => {
    if (positioned || !len) return
    positioned = true
    await nextTick()
    const box = boxEl.value
    if (!box) return
    if (props.state.scrollTop > 0) {
      box.scrollTop = props.state.scrollTop
    } else {
      centerOnHit(box)
      settleOnHit(box)
    }
    ready.value = true
    // Nudge the edge checks awake — arrivedState only refreshes on scroll events,
    // and setting scrollTop to an unchanged value (e.g. 0) emits none.
    box.dispatchEvent(new Event('scroll'))
  },
  { immediate: true },
)

function centerOnHit(box: HTMLElement) {
  const matched = box.querySelector<HTMLElement>('[data-matched]')
  if (matched) box.scrollTop = hitTop(box, matched)
}

// Fonts and wrapping settle after the first paint and move the hit: centre again on the next
// frame and when fonts are ready, unless the reader has already moved the text themselves.
let userMoved = false
function markUserMoved() { userMoved = true }
function settleOnHit(box: HTMLElement) {
  const again = () => { if (!userMoved && box.isConnected) centerOnHit(box) }
  box.ownerDocument.defaultView?.requestAnimationFrame(again)
  void box.ownerDocument.fonts?.ready.then(again)
}

function onScroll() {
  if (ready.value && boxEl.value) props.state.scrollTop = boxEl.value.scrollTop
}

/** Scroll target for the hit: the spot the search located (its raw offset, placed as an empty
 *  landing element by the preview's line builder), centred in the box. Falls back to the
 *  line's first highlighted word, then to the line start. */
function hitTop(box: HTMLElement, matched: HTMLElement): number {
  const spot = matched.querySelector<HTMLElement>(`.${SEARCH_LANDING_CLASS}`) ?? matched.querySelector<HTMLElement>('mark')
  if (!spot) return Math.max(0, matched.offsetTop - 2)
  const rect = spot.getBoundingClientRect()
  const boxRect = box.getBoundingClientRect()
  // Screen pixels to layout pixels (a zoomed page measures one and scrolls in the other).
  const scale = box.offsetHeight ? boxRect.height / box.offsetHeight : 1
  const mid = ((rect.top + rect.bottom) / 2 - boxRect.top) / scale + box.scrollTop
  return Math.max(0, mid - box.clientHeight / 2)
}

/** Scroll the hit back to the middle of the window (header recenter button).
 *  If the capped window has trimmed the matched line out, reload the seed around it first. */
async function recenter() {
  const box = boxEl.value
  if (!box) return
  let matched = box.querySelector<HTMLElement>('[data-matched]')
  if (!matched) {
    // Reseed no-ops while an edge load is in flight — wait it out so the click isn't
    // silently dropped.
    await until(() => props.state.loading).toBe(false)
    await props.reseed()
    await nextTick()
    matched = box.querySelector<HTMLElement>('[data-matched]')
    if (!matched) return
    // The window was replaced wholesale — jump, don't glide from an unrelated spot.
    box.scrollTop = hitTop(box, matched)
    // Refresh saved scrollTop + edge state even if the assignment landed on the
    // current value (no native scroll event fires then).
    box.dispatchEvent(new Event('scroll'))
    return
  }
  box.scrollTo({ top: hitTop(box, matched), behavior: 'smooth' })
}

defineExpose({ recenter })

// ── Word-level links (hover preview + click-through) ─────────────────────────

const paneNavigation = usePaneNavigation()
const {
  wordLinkTooltip,
  closeWordLinkTooltip,
  keepOpen: keepWordLinkTooltipOpen,
  releaseOpen: releaseWordLinkTooltip,
  beginSelection: beginWordLinkTooltipSelection,
} = useWordLinkTooltip(boxEl, {
  onNavigate: (target, bookTitle) => {
    paneNavigation.openBookTarget({
      title: bookTitle,
      route: '/book-view',
      bookId: target.bookId,
      openTocLineIndex: target.lineIndex,
    })
  },
})

const { abbrevTooltip } = useBookViewAbbrevTooltip(boxEl)

// Inline notes (footnotes): hover preview of a marker's note, as in the book view.
const {
  lineNoteTooltip,
  closeLineNoteTooltip,
  keepLineNoteTooltipOpen,
  releaseLineNoteTooltip,
  beginLineNoteTooltipSelection,
} = useLineNotesTooltip(
  boxEl,
  (marker) => {
    const row = marker.closest<HTMLElement>('[data-line-id]')
    return row ? { row, lineId: Number(row.dataset.lineId) } : null
  },
  (lineId) => props.state.lines.find((line) => line.id === lineId)?.notes ?? [],
)
</script>

<template>
  <div dir="rtl" ref="boxEl" class="preview-box" @scroll.passive="onScroll" @wheel.passive="markUserMoved" @pointerdown="markUserMoved" @keydown="markUserMoved">
    <WordLinkTooltip
      v-if="wordLinkTooltip"
      :key="wordLinkTooltip.id"
      :data="wordLinkTooltip"
      @pointer-enter="keepWordLinkTooltipOpen"
      @pointer-leave="releaseWordLinkTooltip"
      @select-start="beginWordLinkTooltipSelection"
      @close="closeWordLinkTooltip"
    />
    <WordLinkTooltip
      v-if="lineNoteTooltip"
      :key="`line-note-${lineNoteTooltip.id}`"
      :data="lineNoteTooltip"
      @pointer-enter="keepLineNoteTooltipOpen"
      @pointer-leave="releaseLineNoteTooltip"
      @select-start="beginLineNoteTooltipSelection"
      @close="closeLineNoteTooltip"
    />
    <BookViewAbbrevTooltip
      v-if="abbrevTooltip"
      :key="abbrevTooltip.id"
      :data="abbrevTooltip"
    />
    <div v-if="state.loading && !state.lines.length" class="preview-empty ui-chrome">{{ $t('fullTextSearch.loading') }}</div>
    <!-- eslint-disable vue/no-v-html -->
    <template v-for="group in groups" :key="group.key">
      <div
        v-if="group.kind === 'block'"
        class="preview-line"
        :data-line-id="group.line.id"
        :class="{ matched: group.line.lineIndex === state.lineIndex }"
        :data-matched="group.line.lineIndex === state.lineIndex ? '' : undefined"
        :style="teamimFontStyle(group.line.html)"
        v-html="renderHtml(group.line.html)"
      />
      <div v-else class="preview-paragraph">
        <!-- The space after each span is the word gap between one line's text and the next. -->
        <template v-for="line in group.lines" :key="line.id">
          <span
            class="preview-line preview-line-inline"
            :data-line-id="line.id"
            :class="{ matched: line.lineIndex === state.lineIndex }"
            :data-matched="line.lineIndex === state.lineIndex ? '' : undefined"
            :style="teamimFontStyle(line.html)"
            v-html="renderHtml(line.html)"
          />{{ ' ' }}
        </template>
      </div>
    </template>
    <!-- eslint-enable vue/no-v-html -->
  </div>
</template>

<style scoped>
/* Inline notes (book-view/lines/lineNotes.ts) - same look as the book view. */
.preview-line :deep(sup.footnote-marker),
.preview-line :deep(.line-note-marker) {
  color: var(--accent-color);
  cursor: pointer;
}
.preview-line :deep(.line-note-marker) {
  font-size: 0.72em;
  vertical-align: super;
  line-height: 1;
}
.preview-line :deep(.line-note-marker)::before {
  content: '*';
}
/* A footnote hit's note text, under its source line (useFullTextSearchPreview). */
.preview-line :deep(.preview-note) {
  margin-top: 2px;
  padding-top: 2px;
  border-top: 1px dashed var(--border-color);
  font-size: 0.92em;
}
.preview-box {
  position: relative; /* line offsetTop must be box-relative for the seed scroll */
  height: calc(var(--line-height, 1.5) * var(--preview-lines, 4.5) * 1em);
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--border-color) transparent;
  overscroll-behavior: contain;
  overflow-anchor: none;
  direction: rtl;
  padding: 2px var(--preview-pad-inline, 0px);
  font-family: var(--text-font);
  font-size: 0.88em; /* same as the clamped snippet it replaces (FullTextSearchSnippet) */
  line-height: var(--line-height, 1.5);
  color: var(--text-secondary);
  text-align: justify;
  user-select: text;
}
/* main.css sets `* { user-select: none }`: every line and span inside must opt back in. */
.preview-box :deep(*) {
  user-select: text;
}
/* The hit line: full ink and a faint accent tint among the muted context lines (no edge bar). */
.preview-line.matched {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--accent-color) 1.5%, transparent);
}
/* A line of its own: the tint runs edge to edge, across the box's side padding. */
div.preview-line.matched {
  margin-inline: calc(-1 * var(--preview-pad-inline, 0px));
  padding-inline: var(--preview-pad-inline, 0px);
}
.preview-line :deep(mark) {
  background: transparent;
  color: var(--accent-color);
  font-weight: 600;
}
.preview-line :deep(.word-link) {
  color: var(--accent-color);
  cursor: pointer;
  text-decoration: underline dotted transparent;
  text-underline-offset: 3px;
  transition: text-decoration-color 100ms;
}
.preview-line :deep(.word-link:hover) {
  text-decoration-color: currentColor;
}
/* Muted by opacity — matches the reading views. All markers share the same color
   (--text-secondary fallback). */
.preview-line :deep(.word-link-marker) {
  font-size: 0.6em;
  line-height: 1;
  color: var(--wl-marker-color, var(--text-secondary));
  opacity: 0.65;
  cursor: pointer;
  font-style: normal;
  font-weight: var(--wl-marker-weight, normal);
  text-decoration: var(--wl-marker-decoration, none);
  text-underline-offset: 2px;
}
/* Label via CSS content — the marker must contribute zero text characters. */
.preview-line :deep(.word-link-marker)::before {
  content: var(--wl-marker-open, '') attr(data-wl-label) var(--wl-marker-close, '');
}
.preview-empty {
  color: var(--text-secondary);
  opacity: 0.7;
  font-size: 0.9em;
}
</style>
