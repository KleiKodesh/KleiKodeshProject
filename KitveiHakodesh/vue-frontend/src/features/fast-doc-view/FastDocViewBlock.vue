<script setup lang="ts">
import { onBeforeUpdate, onUpdated, ref, watch, type StyleValue } from 'vue'
import { domOffset, domPosition, placeCaret } from '@/features/notebooks/notebookDomText'
import { vFastDocViewFontwork } from './fastDocViewFontwork'
import { vFastDocViewShapeText } from './fastDocViewShapeText'
import { vFastDocViewMath } from './fastDocViewMath'
import { vFastDocViewTabs } from './fastDocViewTabs'
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE } from './fastDocViewEditableParts'
import { clearBrowserDrawn, mustDrawAnew } from './fastDocViewBrowserDrawn'

/**
 * One FastDocView block as the reader draws it: its column (the section's text width) and its text
 * (useFastDocViewBlockHtml's HTML, laid out at the document's sizes and zoomed). A row is never its own editing
 * host (the caret must cross rows; a changed html would reset it): `editable` only marks the text element as the
 * block's text root, for the scroller's row container to be the one host (fastDocViewEditableParts). The HTML then
 * comes with its drawn-only parts locked, and the tabs directive locks the spans it adds.
 */
const props = defineProps<{
  html: string
  /** Which reading of the block `html` is (FastDocViewBlock.reading). */
  reading?: number
  columnStyle?: StyleValue
  textStyle?: StyleValue
  editable?: boolean
}>()

const textRoot = ref<HTMLElement | null>(null)

// A row the browser drew into, its block read again with the very HTML it was rendered from (an undo or a refusal before the
// typing was ever read): v-html sees no change and would leave the browser's drawing - the element is made anew.
const drawing = ref(0)
watch([() => props.html, () => props.reading], ([html], [renderedHtml]) => {
  const root = textRoot.value
  if (!root) return
  if (html !== renderedHtml) clearBrowserDrawn(root)      // v-html replaces the row's nodes
  else if (mustDrawAnew(root)) drawing.value++
})

// Editing: a block drawn again from the file replaces its text nodes, which would put the caret back at the paragraph's
// start - the selection's ends inside it are kept at the same text offsets.
interface End { node: Node; offset: number; inText: number | null }
let ends: { anchor: End; focus: End } | null = null
const endAt = (root: Element, node: Node, offset: number): End => ({ node, offset, inText: root.contains(node) ? domOffset(root, node, offset) : null })
onBeforeUpdate(() => {
  ends = null
  const root = textRoot.value
  if (!props.editable || !root) return
  const selection = root.ownerDocument.defaultView?.getSelection()
  if (!selection?.anchorNode || !selection.focusNode) return
  const anchor = endAt(root, selection.anchorNode, selection.anchorOffset), focus = endAt(root, selection.focusNode, selection.focusOffset)
  if (anchor.inText !== null || focus.inText !== null) ends = { anchor, focus }
})
onUpdated(() => {
  const kept = ends
  ends = null
  const root = textRoot.value
  const selection = root?.ownerDocument.defaultView?.getSelection()
  if (!kept || !root || !selection) return
  // only when the redraw took an end away (its nodes are gone)
  if ([kept.anchor, kept.focus].every((end) => end.inText === null || root.contains(end.node))) return
  if (kept.anchor.inText === kept.focus.inText) { placeCaret(root, kept.focus.inText!); return }
  const place = (end: End) => end.inText === null ? end : domPosition(root, end.inText) ?? { node: root, offset: root.childNodes.length }
  const anchor = place(kept.anchor), focus = place(kept.focus)
  if (anchor.node.isConnected && focus.node.isConnected) selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset)
})
</script>

<template>
  <div class="reading-column-line fast-doc-view-block" :style="columnStyle">
    <div ref="textRoot" :key="drawing" v-fast-doc-view-tabs v-fast-doc-view-fontwork v-fast-doc-view-shape-text v-fast-doc-view-math class="fast-doc-view-block-text word-document" :class="{ editable }" :style="textStyle" :[FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE]="editable ? '' : undefined" v-html="html" />
  </div>
</template>

<style scoped>
/* Editing: an accent caret and selection, as a word processor's (the text's own colours stay readable under it). */
.fast-doc-view-block-text.editable {
  caret-color: var(--accent-color);
}
.fast-doc-view-block-text.editable::selection,
.fast-doc-view-block-text.editable :deep(*::selection) {
  background: color-mix(in srgb, var(--accent-color) 28%, transparent);
}
.fast-doc-view-block {
  padding-inline: var(--fast-doc-view-column-padding);
  max-width: var(--fast-doc-view-column-max-width, none);
}
/* The library's stylesheet (scoped by the page) styles everything inside `.word-document`: list labels as
   inline-blocks reaching their tab stop, paragraph margins, tables, pictures. Its text colour, family
   and base leading are the page's (theme, reading font, line height setting). */
.fast-doc-view-block-text.word-document {
  /* a floating picture stays inside its own block (rows are laid out one by one, windowed) */
  display: flow-root;
  color: inherit;
  font-family: inherit;
  line-height: inherit;
}
/* note references in the text: clickable (they open their note in the notes pane) */
.fast-doc-view-block :deep(.note-reference) {
  cursor: pointer;
  color: var(--accent-color);
}
/* An empty paragraph keeps one line, as in Word (and an empty block is one line too): a
   zero-height row could never be scrolled into view, so the document's last rows - often
   empty - looked cut off at the end. */
.fast-doc-view-block-text:empty::before,
.fast-doc-view-block :deep(:is(p, h1, h2, h3, h4, h5, h6):empty::before) {
  content: '\200b';
}
/* A line whose whole text sits inside <small> (a Torat Emet note line, nested down to 5 px): the glyphs shrink but the
   line's own strut keeps the full size, so a one-line row stood 40 px tall around 5 px text (big gaps). The strut is
   dropped (line-height 0 on the line) and the <small> sets its own leading, so the line follows its text. */
.fast-doc-view-block :deep(.text-line:has(> small:only-child):has([data-te-block])) {
  line-height: 0;
}
.fast-doc-view-block :deep(.text-line:has(> small:only-child):has([data-te-block]) small) {
  line-height: var(--line-height, 1.6);
}
/* only the <small> that carries the text (data-te-block) keeps leading: the wrappers around it stay open around the line's end, and each with its own leading
   made a phantom empty line under the text */
.fast-doc-view-block :deep(.text-line:has(> small:only-child):has([data-te-block]) small:has(> small:only-child):not([data-te-block])) {
  line-height: 0;
}
/* A text file's line can be an empty run (<div class="text-line"><b></b></div>), which
   :empty does not catch: a zero-width space at its end gives it a line's height and adds
   nothing to a line that has text. */
.fast-doc-view-block :deep(.text-line::after) {
  content: '\200b';
}
</style>
