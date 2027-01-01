<script setup lang="ts">
import { onBeforeUnmount, onBeforeUpdate, onUpdated, ref, watch, type StyleValue } from 'vue'
import { domOffset, placeCaret, placesBefore } from '@/features/notebooks/notebookDomText'
import { vFastDocViewFontwork } from './fastDocViewFontwork'
import { vFastDocViewShapeText } from './fastDocViewShapeText'
import { vFastDocViewMath } from './fastDocViewMath'
import { vFastDocViewTabs } from './fastDocViewTabs'
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE } from './fastDocViewEditableParts'
import { isTypedRootLetGo, rootDrawn, rootReplaced } from './fastDocViewTypedRoots'

/**
 * One FastDocView block as the reader draws it: its column (the section's text width) and its text
 * (useFastDocViewBlockHtml's HTML, laid out at the document's sizes and zoomed). A row is never its own editing
 * host (the caret must cross rows; a changed html would reset it): `editable` only marks the text element as the
 * block's text root, for the scroller's row container to be the one host (fastDocViewEditableParts). The HTML then
 * comes with its drawn-only parts locked, and the tabs directive locks the spans it adds.
 */
const props = defineProps<{
  html: string
  /** The block `html` was made from, another object for each read from the file; none while it is to be read again (an old text). */
  block?: object
  columnStyle?: StyleValue
  textStyle?: StyleValue
  editable?: boolean
}>()
/** The text element is about to be written anew: what is selected in it is there for the last time. */
const emit = defineEmits<{ beforeRedraw: [] }>()

// Editing: a block drawn again from the file (after typing is saved) replaces its text nodes, which would put the
// caret back at the paragraph's start - the caret inside it is kept at the same text offset, on its side of a picture and the like there.
const textRoot = ref<HTMLElement | null>(null)
let caret: { offset: number; places: number } | null = null
const placeIn = (root: HTMLElement, node: Node, offset: number) => ({ offset: domOffset(root, node, offset), places: placesBefore(root, node, offset).places ?? 0 })
// The browser's typing changes the text element, not `html`. Read from the file again with the very HTML it had before (a letter
// undone before it was read back), Vue writes nothing: the element is made anew when what it shows is not that HTML - its text or its
// formatting (VS Code viewLine.ts ViewLine.renderLine compares the whole render input, decorations too). Only an element the browser
// typed in, and never while the editor holds that typing (its block is read again once let go).
const redraws = ref(0)
watch([() => props.block, () => props.html] as const, ([block, html], [, before]) => {
  const root = textRoot.value
  if (!root) return
  if (html !== before) { rootReplaced(root); rootDrawn(root); return }
  if (!block || !props.editable || !isTypedRootLetGo(root)) return
  const read = root.ownerDocument.createElement('template')      // inert: no picture in it loads
  read.innerHTML = html
  const shown = read.content.ownerDocument.createDocumentFragment()
  for (const node of root.childNodes) shown.append(shown.ownerDocument.importNode(node, true))
  // the browser cuts a text node in two as it types. A block a directive adds spans to is never equal: drawn again, as any changed one
  shown.normalize()
  read.content.normalize()
  if (shown.isEqualNode(read.content)) rootDrawn(root)
  else redraws.value++
}, { flush: 'post' })
onBeforeUnmount(() => { if (textRoot.value) rootReplaced(textRoot.value) })
onBeforeUpdate(() => {
  if (props.editable) emit('beforeRedraw')
  caret = null
  const root = textRoot.value
  if (!props.editable || !root) return
  const selection = root.ownerDocument.defaultView?.getSelection()
  // the caret is in this row, asked of the DOM's own ends: `isCollapsed` lays out the page, once for each row drawn in the same update (a zoom)
  if (!selection?.focusNode || !root.contains(selection.focusNode) || selection.anchorNode !== selection.focusNode || selection.anchorOffset !== selection.focusOffset) return
  caret = placeIn(root, selection.focusNode, selection.focusOffset)
})
onUpdated(() => {
  if (!caret || !textRoot.value) return
  const root = textRoot.value
  const selection = root.ownerDocument.defaultView?.getSelection()
  // only when the redraw took the caret away (the selection left this paragraph's new nodes)
  const now = selection?.focusNode && root.contains(selection.focusNode) ? placeIn(root, selection.focusNode, selection.focusOffset) : null
  if (now?.offset === caret.offset && now.places === caret.places) return
  placeCaret(root, caret.offset, caret.places)
  caret = null
})
</script>

<template>
  <div class="reading-column-line fast-doc-view-block" :style="columnStyle">
    <div :key="redraws" ref="textRoot" v-fast-doc-view-tabs v-fast-doc-view-fontwork v-fast-doc-view-shape-text v-fast-doc-view-math class="fast-doc-view-block-text word-document" :class="{ editable, 'has-whole-words': html.includes('data-whole-words') }" :style="textStyle" :[FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE]="editable ? '' : undefined" v-html="html" />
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
/* A block nothing is drawn of (a paragraph hidden whole, the markup between two) has no line, and no place for the caret: the browser would stop an arrow in the empty element. */
.fast-doc-view-block-text.word-document.editable:empty {
  display: none;
}
/* Words kept whole beside an object (the library's WordWholeWords) are known to fit a column of 160 pt. A narrower one breaks them again, or they would
   run over it: the column's own width decides (a narrow window or pane, a set reading width, a large zoom), in the document's points - a container's width
   is read inside its zoom. A container for these rows only. */
.fast-doc-view-block-text.has-whole-words {
  container: fast-doc-view-text / inline-size;
}
@container fast-doc-view-text (max-width: 159.99pt) {
  .fast-doc-view-block-text.has-whole-words :deep([data-whole-words]) {
    overflow-wrap: anywhere;
  }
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
