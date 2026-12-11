<script setup lang="ts">
/**
 * The notebook editor: the notebook's paragraphs as FastDocView draws them, in one contenteditable.
 *
 * Typing inside one paragraph (characters, Backspace / Delete that leave text, an IME) is drawn by the browser at once,
 * like VS Code's editor: no round trip per key. The paragraph's new text goes to the service as one edit when typing
 * pauses (100 ms, at most every 500 ms) or before any other input; one undo step covers a run of typing, broken where
 * VS Code breaks it (another kind of edit, the caret moved, a word typed after a space).
 * Everything else (Enter, a join, paste, a selection over paragraphs, Tab, undo / redo) is an edit made by the
 * service and drawn again from the file. Offsets are a paragraph's text offsets (notebookDomText); a paragraph whose
 * drawing shows other text than its runs (a list label, a field) is not edited here.
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'
import { useDebounceFn, useEventListener, useStyleTag } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { withoutEmbeddedFonts } from '@/features/fast-doc-view/useFastDocViewEmbeddedFonts'
import { t } from '@/i18n'
import { domOffset, domText, joinDrawnParagraphs, placeCaret, splitDrawnParagraph } from './notebookDomText'
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { NotebookTypingSkipped, useNotebookDocument, type NotebookLocation } from './useNotebookDocument'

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
notebook.onBeforeRedraw(() => sendTyping(true))
notebook.onChangedOutside(
  () => hostWindow.confirm(t('notebooks.changedOutsideKeepMine')),
  async () => {
    const text = notebook.blocks.value.map((_, index) => { const element = blockElement(index); return element ? domText(element) : '' }).join('\n')
    await hostWindow.navigator.clipboard.writeText(text)
      .catch((error) => console.error('[notebooks] copying the notebook text to the clipboard failed', error))
  },
)
notebook.onNotice((notice) => {
  if (notice === 'droppedEdits') showToast(t('notebooks.droppedEdits'), { variant: 'error', duration: 8000 })
  else if (notice === 'cannotOverwrite') hostWindow.alert(t('notebooks.cannotOverwrite'))
  else showToast(t('notebooks.fileBusy'), { duration: 6000 })
})

// Leaving the notebook / the app closing: saved now (the journal keeps the edits when this cannot finish).
const reportSaveFailed = (error: unknown) => {
  console.error('[notebooks] save failed', error)
  showToast(t('notebooks.saveFailed', { message: messageOf(error) }), { variant: 'error', duration: 6000 })
}
onBeforeUnmount(() => {
  composing = false     // an IME still open: what it drew is sent
  sendTyping()
  void notebook.close().catch(reportSaveFailed)
})
useEventListener(hostWindow, 'pagehide', () => {
  composing = false
  sendTyping()
  void notebook.save().catch(reportSaveFailed)
})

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
function replace(start: Place, end: Place, text: string): Promise<Place> {
  return replaceLines(start, end, [text])
}

/**
 * Replaces [start, end) with `lines`, one paragraph per line: within one paragraph one "text" edit, else one "replace"
 * edit (a paste, a selection over paragraphs) - one change of the file, one undo step. Returns where the caret goes.
 */
async function replaceLines(start: Place, end: Place, lines: string[]): Promise<Place> {
  if (start.block === end.block && lines.length === 1) {
    await checkEditable(start.block)
    if (end.offset > start.offset || lines[0]!.length > 0)
      await notebook.edit({ action: 'text', block: start.block, offset: start.offset, length: end.offset - start.offset, text: lines[0]! })
    return { block: start.block, offset: start.offset + lines[0]!.length }
  }
  // Every block in the range must be a paragraph shown as its text (or markup the service passes over).
  let lastParagraph = start.block
  for (let block = start.block; block <= end.block; block++) {
    const kind = notebook.blocks.value[block]?.kind
    if (kind === 'other') continue
    if (kind !== 'paragraph') throw new RefusedEdit()
    await checkEditable(block)
    lastParagraph = block
  }
  // A selection ending in body-level markup (the final section break) ends at the last paragraph's end.
  if (notebook.blocks.value[end.block]?.kind === 'other') end = { block: lastParagraph, offset: await checkEditable(lastParagraph) }
  await notebook.edit({ action: 'replace', block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, lines })
  return lines.length === 1
    ? { block: start.block, offset: start.offset + lines[0]!.length }
    : { block: start.block + lines.length - 1, offset: lines.at(-1)!.length }
}

/**
 * Pasted text: its lines become paragraphs. A vertical tab or a form feed (Word's line / page break in copied text)
 * breaks a line too; other control characters but the tab are dropped (a .docx cannot hold them in text).
 */
function insertLines(start: Place, end: Place, text: string): Promise<Place> {
  const clean = text.replace(/\r\n?|[\v\f\u2028\u2029]/g, '\n').replace(/[\u0000-\u0008\u000E-\u001F\u007F]/g, '')
  return replaceLines(start, end, clean.split('\n'))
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

// ---- Typing drawn by the browser (VS Code's model: the page first, the service after) ----

type TypingKind = 'insert' | 'delete'

/** The typing not sent yet: one paragraph, its text as the service has it, and whether it joins the last undo step. */
let typing: { block: number; sentText: string; kind: TypingKind; continuesUndoStep: boolean } | null = null
/** The last typing (sent or not): where its caret ended, to tell whether the next keys continue it. */
let lastTyping: { block: number; kind: TypingKind; caret: number; endsWithSpace: boolean } | null = null
let composing = false

/**
 * Sends the paragraph's text as one edit: the part that changed (common start and end kept). `redraw`: the blocks are
 * about to be drawn from the file (a save that changed the count, a reopen), so the edit draws its paragraph again too.
 */
function sendTyping(redraw = false): void {
  if (!typing || (composing && !redraw)) return
  const { block, sentText, continuesUndoStep } = typing
  typing = null
  const element = blockElement(block)
  if (!element) return
  const text = domText(element)
  if (text === sentText) return
  let start = 0
  while (start < text.length && start < sentText.length && text[start] === sentText[start]) start++
  let end = 0
  while (end < text.length - start && end < sentText.length - start && text[text.length - 1 - end] === sentText[sentText.length - 1 - end]) end++
  // never split a surrogate pair
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? sentText[start] ?? '')) start--
  if (end > 0 && /[\uDC00-\uDFFF]/.test(text[text.length - end] ?? '')) end--
  if (redraw) lastTyping = null
  notebook.edit({
    action: 'text', block, offset: start, length: sentText.length - start - end,
    text: text.slice(start, text.length - end), continuesUndoStep: continuesUndoStep && !redraw,
  }, redraw ? undefined : { text }).catch(drawnEditFailed)
}

/** An edit the page drew failed: the page shows what the file does not hold, so typing not sent is dropped and every block drawn from the file again. */
function drawnEditFailed(error: unknown): void {
  if (error instanceof NotebookTypingSkipped) return     // the failed edit before it already redraws
  console.error('[notebooks] an edit could not be saved', error)
  typing = null
  lastTyping = null
  showToast(error instanceof RefusedEdit ? t('notebooks.cannotEditHere') : messageOf(error), { variant: 'error', duration: 6000 })
  void notebook.reloadAll()
}
const sendTypingSoon = useDebounceFn(sendTyping, 100, { maxWait: 500 })

/** The paragraph's text is known and shown as is (or the page is already ahead of it with typing not sent). */
function drawnTextKnown(block: number): string | null {
  if (typing?.block === block) return typing.sentText
  if (notebook.blocks.value[block]?.kind !== 'paragraph' || !notebook.summary.value) return null
  const known = notebook.knownText(block)
  const element = blockElement(block)
  return known !== undefined && element && domText(element) === known ? known : null
}

/**
 * Lets the browser draw this input when it stays inside one known paragraph and leaves text in it (an emptied
 * paragraph is drawn by the service: the browser would put a line break in it). Returns false for the service path.
 */
function typeInPage(type: string, text: string, start: Place | null, end: Place | null): boolean {
  if (pendingInputs > 0 || !start || !end || start.block !== end.block) return false
  const kind: TypingKind | null =
    type === 'insertText' || type === 'insertCompositionText' ? 'insert'
      : type === 'deleteContentBackward' || type === 'deleteContentForward' || type === 'deleteWordBackward' || type === 'deleteWordForward' ? 'delete'
        : null
  if (!kind || /[\r\n]/.test(text)) return false
  const block = start.block
  const sentText = drawnTextKnown(block)
  if (sentText === null) return false
  const shown = typing?.block === block ? domText(blockElement(block)!) : sentText
  if (kind === 'delete' && (end.offset === start.offset || shown.length - (end.offset - start.offset) <= 0)) return false
  // One undo step while the same kind of typing goes on where the last stopped (VS Code shouldPushStackElementBetween):
  // a new one for a selection replaced, the caret moved, another kind, or a word started after a space.
  // where this input starts from the caret's view: a backward delete's range ends at the caret
  const backward = type === 'deleteContentBackward' || type === 'deleteWordBackward'
  const from = backward ? end.offset : start.offset
  const continues = !!lastTyping && lastTyping.block === block && lastTyping.kind === kind && lastTyping.caret === from
    && (kind === 'delete' || start.offset === end.offset) && !(kind === 'insert' && lastTyping.endsWithSpace && !/^\s/.test(text))
  if (typing && (typing.block !== block || !continues)) sendTyping()
  if (!typing) typing = { block, sentText: drawnTextKnown(block) ?? sentText, kind, continuesUndoStep: continues }
  lastTyping = { block, kind, caret: start.offset, endsWithSpace: kind === 'insert' && /\s$/.test(text) }
  return true
}

/**
 * Enter, and Backspace / Delete that join two paragraphs, drawn by the page (the paragraphs known and shown as their
 * text): the blocks change at once and the edit follows to the service, which draws nothing again. Returns false for
 * the service path.
 */
function structureInPage(type: string, start: Place | null, end: Place | null): boolean {
  if (pendingInputs > 0 || composing || !start || !end || start.block !== end.block || start.offset !== end.offset) return false
  if (type !== 'insertParagraph' && type !== 'deleteContentBackward' && type !== 'deleteContentForward') return false
  sendTyping()          // typing drawn before goes first: the texts below are then the file's
  let first: number, second: number, offset: number
  if (type === 'insertParagraph') first = second = start.block
  else if (type === 'deleteContentBackward') {
    if (start.offset !== 0) return false
    first = previousParagraph(start.block)
    second = start.block
  } else {
    first = start.block
    second = first + 1
    while (notebook.blocks.value[second]?.kind === 'other') second++
  }
  const firstText = first >= 0 ? drawnTextKnown(first) : null
  const secondText = second < notebook.blocks.value.length ? drawnTextKnown(second) : null
  const firstElement = blockElement(first), secondElement = blockElement(second)
  if (firstText === null || secondText === null || !firstElement || !secondElement) return false
  if (type === 'deleteContentForward' && start.offset !== firstText.length) return false
  lastTyping = null
  let caret: Place
  let action: FastDocViewEditAction
  if (type === 'insertParagraph') {
    offset = start.offset
    const halves = splitDrawnParagraph(firstElement, offset)
    if (!halves) return false
    notebook.drawLocally(first, 1, [{ kind: 'paragraph', html: halves[0] }, { kind: 'paragraph', html: halves[1] }],
                         [[first, firstText.slice(0, offset)], [first + 1, firstText.slice(offset)]])
    action = { action: 'split', block: first, offset }
    caret = { block: first + 1, offset: 0 }
  } else {
    const joined = joinDrawnParagraphs(firstElement, secondElement)
    if (joined === null) return false
    notebook.drawLocally(second, 1, [], [])          // the markup between stays, after the joined paragraph
    notebook.drawLocally(first, 1, [{ kind: 'paragraph', html: joined }], [[first, firstText + secondText]])
    action = { action: 'join', block: first }
    caret = { block: first, offset: firstText.length }
  }
  notebook.edit(action, {}).catch(drawnEditFailed)
  void nextTick(() => {
    const element = blockElement(caret.block)
    if (element) placeCaret(element, caret.offset)
  })
  return true
}

/** After the browser drew a typed input: where the caret ended, and the send scheduled. */
function onInput() {
  if (!typing) return
  const places = selectionPlaces()
  if (lastTyping && places && places[0].block === typing.block) lastTyping.caret = places[0].offset
  if (!composing) void sendTypingSoon()
}

// The caret's paragraph text fetched ahead, so the first key typed there is drawn by the page too.
useEventListener(hostWindow.document, 'selectionchange', () => {
  const places = selectionPlaces()
  if (places && places[0].block === places[1].block && notebook.summary.value && notebook.knownText(places[0].block) === undefined
      && notebook.blocks.value[places[0].block]?.kind === 'paragraph')
    void notebook.paragraphText(places[0].block).catch((error) => console.error('[notebooks] reading a paragraph failed', error))
})

// Inputs run one at a time: each reads the caret only when its turn comes, after the edits before it are drawn
// (a fast typist's keys would otherwise all read the same, not yet redrawn, place).
let inputs: Promise<void> = Promise.resolve()
let pendingInputs = 0

/** Queues one input's edits; when it runs, they run and the caret goes where they leave it. */
function run(work: () => Promise<Place | null>): void {
  sendTyping()          // typing drawn before goes first
  lastTyping = null     // and an edit of the service ends its undo step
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
  const type = event.inputType
  // Read now (the event's data is gone after it); the place too when nothing is queued (the DOM is current), so a
  // word delete keeps the browser's range; else the place is read from the selection when the input's turn comes.
  const text = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
  const target = pendingInputs === 0 ? event.getTargetRanges()[0] : undefined
  const targetPlaces = target ? [placeOf(target.startContainer, target.startOffset), placeOf(target.endContainer, target.endOffset)] as const : null
  const typedAt = targetPlaces ?? (pendingInputs === 0 ? selectionPlaces() : null)
  if (typeInPage(type, text, typedAt?.[0] ?? null, typedAt?.[1] ?? null)) return      // the browser draws it
  event.preventDefault()
  // the caret, not the target range: a Backspace at a paragraph's start targets the break between two paragraphs
  const caretAt = pendingInputs === 0 ? selectionPlaces() : null
  if (structureInPage(type, caretAt?.[0] ?? null, caretAt?.[1] ?? null)) return       // the page draws it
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
      case 'insertParagraph':
        return replaceLines(start, end, ['', ''])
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

// An IME composes in the DOM. Inside one known paragraph that is typing like any other (sent when it ends); elsewhere
// (a selection over paragraphs, a notebook not made yet) the finished text is one service edit over the range it
// started on, and the DOM the IME changed is drawn from the file again.
let compositionStart: [Place, Place] | null = null
function onCompositionStart() {
  const places = selectionPlaces()
  if (typeInPage('insertCompositionText', '', places?.[0] ?? null, places?.[1] ?? null)) {
    composing = true
    compositionStart = null
  } else compositionStart = places
}
function onCompositionEnd(event: CompositionEvent) {
  if (composing) {
    composing = false
    onInput()
    return
  }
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
    // the texts before, to put the caret where the undo changed the paragraph (after what came back, as VS Code)
    const before = notebook.blocks.value.map((_, index) => { const element = blockElement(index); return element ? domText(element) : '' })
    run(async () => {
      const result = await notebook.edit({ action: redo ? 'redo' : 'undo' })
      if (result.caretBlock < 0) return null
      if (notebook.blocks.value[result.caretBlock]?.kind !== 'paragraph') return { block: result.caretBlock, offset: 0 }
      return { block: result.caretBlock, offset: changeEnd(before[result.caretBlock] ?? '', await notebook.paragraphText(result.caretBlock)) }
    })
  } else if (control && key === 's') {
    event.preventDefault()
    sendTyping()
    void notebook.save().catch(reportSaveFailed)
  } else if (key === 'tab' && !control && !event.altKey) {
    event.preventDefault()
    run(async () => {
      const places = selectionPlaces()
      return places ? replace(places[0], places[1], '\t') : null
    })
  }
}

// Opens the notebook shown (after the typing state above exists: this runs at once).
watch(() => [props.location.folder, props.location.title, props.location.categoryPath.join('\u0001')], () => {
  sendTyping()
  lastTyping = null
  notebook.load(props.location).catch((error) => {
    console.error('[notebooks] open failed', error)
    showToast(t('notebooks.openFailed', { message: messageOf(error) }), { variant: 'error' })
  })
}, { immediate: true })

/** Where `after` stops differing from `before`: the end of the text that changed, in `after`. */
function changeEnd(before: string, after: string): number {
  let prefix = 0
  while (prefix < before.length && prefix < after.length && before[prefix] === after[prefix]) prefix++
  let suffix = 0
  while (suffix < before.length - prefix && suffix < after.length - prefix
         && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix++
  return after.length - suffix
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
    spellcheck="true"
    lang="he"
    dir="rtl"
    @beforeinput="onBeforeInput"
    @compositionstart="onCompositionStart"
    @compositionend="onCompositionEnd"
    @input="onInput"
    @keydown="onKeyDown"
  >
    <div v-for="(block, index) in notebook.blocks.value" :key="block.key" class="notebook-block" :class="`kind-${block.kind}`" :data-block="index" v-html="block.html" />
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
