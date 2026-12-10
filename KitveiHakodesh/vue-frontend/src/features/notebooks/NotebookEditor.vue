<script setup lang="ts">
/**
 * The notebook editor: the notebook's paragraphs as FastDocView draws them, in one contenteditable. The browser
 * never changes the text itself: every input (typing, Enter, Backspace / Delete, paste, Tab, Shift+Enter) becomes an
 * edit of the .docx's runs in the service (useNotebookDocument), and the changed paragraphs are drawn again from it,
 * so what is shown is always what the file holds. Offsets are a paragraph's text offsets (notebookDomText); a
 * paragraph whose drawing shows other text than its runs (a list label, a field) is not edited here.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useEventListener, useStyleTag } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { withoutEmbeddedFonts } from '@/features/fast-doc-view/useFastDocViewEmbeddedFonts'
import { t } from '@/i18n'
import { domOffset, domText, placeCaret } from './notebookDomText'
import { useNotebookDocument, type NotebookLocation } from './useNotebookDocument'

const props = defineProps<{ location: NotebookLocation }>()

const hostWindow = useHostWindow()
const notebook = useNotebookDocument()
const root = ref<HTMLElement | null>(null)
const rootId = `notebook-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`

const scopedStylesheet = computed(() => {
  const css = notebook.summary.value?.stylesheet
  return css ? `@scope ([data-notebook-root="${rootId}"]) {\n${withoutEmbeddedFonts(css)}\n}` : ''
})
useStyleTag(scopedStylesheet, { document: hostWindow.document })

const isEmpty = computed(() => notebook.blocks.value.length === 1 && !notebook.summary.value)

notebook.onSaveFailed((error) => reportSaveFailed(error))

watch(() => [props.location.folder, props.location.title, props.location.categoryPath.join('\u0001')], () => {
  notebook.load(props.location).catch((error) => {
    console.error('[notebooks] open failed', error)
    showToast(t('notebooks.openFailed', { message: messageOf(error) }), { variant: 'error' })
  })
}, { immediate: true })

// Leaving the notebook / the app closing: saved now (the journal keeps the edits when this cannot finish).
const reportSaveFailed = (error: unknown) => {
  console.error('[notebooks] save failed', error)
  showToast(t('notebooks.saveFailed', { message: messageOf(error) }), { variant: 'error', duration: 6000 })
}
onBeforeUnmount(() => { void notebook.close().catch(reportSaveFailed) })
useEventListener(hostWindow, 'pagehide', () => { void notebook.save().catch(reportSaveFailed) })

interface Place { block: number; offset: number }

function blockElement(index: number): HTMLElement | null {
  return root.value?.querySelector<HTMLElement>(`[data-block="${index}"]`) ?? null
}

/** The block and text offset of a DOM position inside the editor, or null outside every block. */
function placeOf(node: Node, offset: number): Place | null {
  const editor = root.value
  if (!editor) return null
  if (node === editor) {
    // between blocks: the start of the block at `offset`, or the end of the last
    const child = editor.children[Math.min(offset, editor.children.length - 1)] as HTMLElement | undefined
    if (!child?.dataset.block) return null
    const block = Number(child.dataset.block)
    return offset < editor.children.length ? { block, offset: 0 } : { block, offset: domText(child).length }
  }
  const element = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>('[data-block]')
  if (!element || !editor.contains(element)) return null
  return { block: Number(element.dataset.block), offset: domOffset(element, node, offset) }
}

function selectionPlaces(): [Place, Place] | null {
  const selection = hostWindow.getSelection()
  if (!selection || selection.rangeCount === 0) return null
  const range = selection.getRangeAt(0)
  const start = placeOf(range.startContainer, range.startOffset)
  const end = placeOf(range.endContainer, range.endOffset)
  return start && end ? [start, end] : null
}

/** Refuses (with a message) a paragraph the editor cannot address: not a paragraph, or drawn with text that is not its runs'. */
async function checkEditable(block: number): Promise<number> {
  if (notebook.blocks.value[block]?.kind !== 'paragraph') throw new RefusedEdit()
  const text = await notebook.paragraphText(block)
  const element = blockElement(block)
  if (!element || domText(element) !== text) throw new RefusedEdit()
  return text.length
}

class RefusedEdit extends Error {}

/** The paragraph before `block`, past body-level markup blocks. */
function previousParagraph(block: number): number {
  let previous = block - 1
  while (previous >= 0 && notebook.blocks.value[previous]?.kind === 'other') previous--
  return previous
}

/** Replaces [start, end) (possibly across paragraphs) with `text`; returns where the caret goes. */
async function replace(start: Place, end: Place, text: string): Promise<Place> {
  if (start.block === end.block) {
    await checkEditable(start.block)
    if (end.offset > start.offset || text.length > 0)
      await notebook.edit({ action: 'text', block: start.block, offset: start.offset, length: end.offset - start.offset, text })
    return { block: start.block, offset: start.offset + text.length }
  }
  // Across paragraphs: every block between must be a paragraph (or markup the join passes over).
  const paragraphs: number[] = []
  for (let block = start.block; block <= end.block; block++) {
    const kind = notebook.blocks.value[block]?.kind
    if (kind === 'other') continue
    if (kind !== 'paragraph') throw new RefusedEdit()
    paragraphs.push(block)
  }
  const lengths = new Map<number, number>()
  for (const block of paragraphs) lengths.set(block, await checkEditable(block))
  // A selection ending in body-level markup (the final section break) ends at the last paragraph's end.
  if (notebook.blocks.value[end.block]?.kind === 'other') end = { block: paragraphs.at(-1)!, offset: lengths.get(paragraphs.at(-1)!)! }
  if (end.block === start.block) return replace(start, end, text)
  // Emptied from the last back, so earlier blocks keep their numbers; then the paragraphs joined into the first.
  await notebook.edit({ action: 'text', block: end.block, offset: 0, length: end.offset, text: '' })
  for (const block of paragraphs.slice(1, -1).reverse())
    await notebook.edit({ action: 'text', block, offset: 0, length: lengths.get(block)!, text: '' })
  await notebook.edit({ action: 'text', block: start.block, offset: start.offset, length: lengths.get(start.block)! - start.offset, text: '' })
  for (let joins = paragraphs.length - 1; joins > 0; joins--) await notebook.edit({ action: 'join', block: start.block })
  if (text.length > 0) await notebook.edit({ action: 'text', block: start.block, offset: start.offset, length: 0, text })
  return { block: start.block, offset: start.offset + text.length }
}

/** Pasted text: its lines become paragraphs. */
async function insertLines(start: Place, end: Place, text: string): Promise<Place> {
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  let place = await replace(start, end, lines[0]!)
  for (const line of lines.slice(1)) {
    await notebook.edit({ action: 'split', block: place.block, offset: place.offset })
    place = { block: place.block + 1, offset: 0 }
    if (line.length > 0) place = await replace(place, place, line)
  }
  return place
}

async function deleteBackward(at: Place): Promise<Place> {
  if (at.offset > 0) {
    const text = await notebook.paragraphText(at.block)
    const length = at.offset >= 2 && /[\uDC00-\uDFFF]/.test(text[at.offset - 1]!) && /[\uD800-\uDBFF]/.test(text[at.offset - 2]!) ? 2 : 1
    return replace({ block: at.block, offset: at.offset - length }, at, '')
  }
  const previous = previousParagraph(at.block)
  if (previous < 0) return at
  const previousLength = await checkEditable(previous)
  await checkEditable(at.block)
  await notebook.edit({ action: 'join', block: previous })
  return { block: previous, offset: previousLength }
}

async function deleteForward(at: Place): Promise<Place> {
  const length = await checkEditable(at.block)
  if (at.offset < length) {
    const text = await notebook.paragraphText(at.block)
    const count = /[\uD800-\uDBFF]/.test(text[at.offset]!) && at.offset + 1 < length ? 2 : 1
    return replace(at, { block: at.block, offset: at.offset + count }, '')
  }
  let next = at.block + 1
  while (next < notebook.blocks.value.length && notebook.blocks.value[next]?.kind === 'other') next++
  if (next >= notebook.blocks.value.length) return at
  await checkEditable(next)
  await notebook.edit({ action: 'join', block: at.block })
  return at
}

// Inputs run one at a time: each reads the caret only when its turn comes, after the edits before it are drawn
// (a fast typist's keys would otherwise all read the same, not yet redrawn, place).
let inputs: Promise<void> = Promise.resolve()
let pendingInputs = 0

/** Queues one input's edits; when it runs, they run and the caret goes where they leave it. */
function run(work: () => Promise<Place | null>): void {
  pendingInputs++
  inputs = inputs.then(() => runNow(work)).finally(() => { pendingInputs-- })
}

async function runNow(work: () => Promise<Place | null>): Promise<void> {
  try {
    const caret = await work()
    if (!caret) return
    await nextTick()
    const element = blockElement(caret.block)
    if (element) placeCaret(element, caret.offset)
  } catch (error) {
    if (error instanceof RefusedEdit) showToast(t('notebooks.cannotEditHere'))
    else {
      console.error('[notebooks] edit failed', error)
      showToast(messageOf(error), { variant: 'error', duration: 6000 })
    }
  }
}

function onBeforeInput(event: InputEvent) {
  if (event.isComposing || event.inputType === 'insertCompositionText') return
  event.preventDefault()
  const type = event.inputType
  // Read now (the event's data is gone after it); the place too when nothing is queued (the DOM is current), so a
  // word delete keeps the browser's range; else the place is read from the selection when the input's turn comes.
  const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
  const target = pendingInputs === 0 ? event.getTargetRanges()[0] : undefined
  const targetPlaces = target ? [placeOf(target.startContainer, target.startOffset), placeOf(target.endContainer, target.endOffset)] as const : null
  run(async () => {
    const places = targetPlaces?.[0] && targetPlaces[1] ? targetPlaces : selectionPlaces()
    const start = places?.[0], end = places?.[1]
    if (!start || !end) return null
    const collapsed = start.block === end.block && start.offset === end.offset
    switch (type) {
      case 'insertText':
      case 'insertReplacementText':
        return replace(start, end, text)
      case 'insertLineBreak':
        return replace(start, end, '\n')
      case 'insertParagraph': {
        const at = await replace(start, end, '')
        await notebook.edit({ action: 'split', block: at.block, offset: at.offset })
        return { block: at.block + 1, offset: 0 }
      }
      case 'insertFromPaste':
      case 'insertFromDrop':
        return insertLines(start, end, text)
      case 'deleteContentBackward':
        return collapsed ? deleteBackward(start) : replace(start, end, '')
      case 'deleteContentForward':
        return collapsed ? deleteForward(start) : replace(start, end, '')
      default:
        if (type.startsWith('delete')) return collapsed ? null : replace(start, end, '')
        return null       // formatting and other inputs: not edited yet
    }
  })
}

// An IME composes in the DOM; the finished text is sent as one edit over the range it started on.
let compositionStart: [Place, Place] | null = null
function onCompositionStart() { compositionStart = selectionPlaces() }
function onCompositionEnd(event: CompositionEvent) {
  const places = compositionStart
  compositionStart = null
  if (!places) return
  run(async () => {
    try { return await replace(places[0], places[1], event.data) }
    finally { await notebook.reloadAll() }      // the DOM the IME changed is drawn from the file again
  })
}

function onKeyDown(event: KeyboardEvent) {
  const key = event.key.toLowerCase()
  const control = event.ctrlKey || event.metaKey
  if (control && (key === 'z' || key === 'y')) {
    event.preventDefault()
    const redo = key === 'y' || event.shiftKey
    run(async () => {
      const result = await notebook.edit({ action: redo ? 'redo' : 'undo' })
      return result.caretBlock >= 0 ? { block: result.caretBlock, offset: 0 } : null
    })
  } else if (control && key === 's') {
    event.preventDefault()
    void notebook.save().catch(reportSaveFailed)
  } else if (key === 'tab' && !control && !event.altKey) {
    event.preventDefault()
    run(async () => {
      const places = selectionPlaces()
      return places ? replace(places[0], places[1], '\t') : null
    })
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
</script>

<template>
  <div
    ref="root"
    class="notebook-editor word-document"
    :class="{ 'is-empty': isEmpty }"
    :data-notebook-root="rootId"
    :data-placeholder="$t('notebooks.editorPlaceholder')"
    contenteditable="true"
    spellcheck="false"
    dir="rtl"
    @beforeinput="onBeforeInput"
    @compositionstart="onCompositionStart"
    @compositionend="onCompositionEnd"
    @keydown="onKeyDown"
  >
    <div v-for="(block, index) in notebook.blocks.value" :key="index" class="notebook-block" :class="`kind-${block.kind}`" :data-block="index" v-html="block.html" />
  </div>
</template>

<style scoped>
.notebook-editor {
  position: relative;
  max-width: 760px;
  min-height: 100%;
  margin-inline: auto;
  padding: 24px 32px;
  color: var(--text-primary);
  background: var(--bg-primary, transparent);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  outline: none;
  white-space: pre-wrap;
}
/* an empty paragraph keeps a line to put the caret on; body-level markup (the final section break) takes none */
.notebook-block.kind-paragraph {
  min-height: 1.5em;
}
.notebook-editor.is-empty::before {
  content: attr(data-placeholder);
  position: absolute;
  color: var(--text-secondary);
  pointer-events: none;
}
</style>
