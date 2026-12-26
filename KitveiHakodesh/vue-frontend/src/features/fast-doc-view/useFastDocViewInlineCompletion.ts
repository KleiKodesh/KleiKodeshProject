/**
 * Library quotes as ghost text in a notebook, in the text and in a note typed where it stands (VS Code's inline
 * completions; the logic in inlineQuoteCompletion.ts). Triggers as InlineCompletionsController: typing, a paste,
 * Backspace / Delete (onDidType, onDidPaste, DeleteLeft / DeleteRight). Hides on an explicit caret move (a click, a
 * navigation key), on blur and on Esc. Tab accepts all, Ctrl+Right the next word (doc.inlineSuggest.* in
 * shortcutRegistry.ts); an accept is one edit, its own undo step (VS Code's pushUndoStop around the edit), and asks again
 * at once (inlineSuggestCommit's noDelay trigger).
 *
 * Laid out INSIDE the line, as VS Code's ghostTextView.ts does it: each ghost part is a decoration's `after` injected text
 * (InjectedTextOptions, cursorStops Left) at its column - the view model then lays the line with the injected text in it
 * (modelLineProjection / lineBreaks: the text after it pushed along and wrapped again, the line taller if it wraps). Here
 * the line is the drawn paragraph and its layout the browser's: a part is an inline span in the paragraph's drawing at its
 * place, locked and drawn-only (FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, so notebookDomText never counts it: not in the text, never
 * sent, saved or undone), aria-hidden, not selectable and not hit-testable (VS Code's injected text is not model text and
 * its cursor never stops inside). Only that paragraph is laid out again. The spans are out of the drawing whenever a key or
 * an input is handled (the editor's own reads and copies of the drawing never meet them) and put back before the frame paints.
 * VS Code's additional lines (a view zone) have no counterpart: a quote is one line of words, it wraps inside the paragraph.
 */
import { isEditRefused } from '@/webview-host/notebooksApi'
import { fastDocViewDisplayHtml } from './fastDocViewDisplayHtml'
import { onScopeDispose, watch, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { ftsComplete, ftsCompleteClose } from '@/webview-host/seforimApi'
import { domOffset, domPosition, lineAround } from '@/features/notebooks/notebookDomText'
import { FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, GHOST_TEXT_CLASS } from './fastDocViewEditableParts'
import { InlineQuoteCompletion, type CaretText, type GhostPart, type InlineCompletionShown } from './inlineQuoteCompletion'
import type { useFastDocViewEditor } from './useFastDocViewEditor'
import type { FastDocViewEditingSession } from './fastDocViewEditing'
import type { FastDocViewNoteField } from './useFastDocViewNoteField'

const KEYS = ['doc.inlineSuggest.accept', 'doc.inlineSuggest.acceptWord', 'doc.inlineSuggest.hide'] as const
const TRIGGERING_INPUTS = new Set(['insertText', 'insertFromPaste', 'insertFromDrop', 'deleteContentBackward', 'deleteContentForward', 'insertReplacementText'])
const MOVING_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter'])
let nextEditorNumber = 0

/** Where the ghost text is typed: the text (the editor) or a note's field. */
export interface InlineCompletionTarget {
  /** The contenteditable the caret is in. */
  host: Ref<HTMLElement | null>
  /** The paragraph's text around the caret once the keys before are handled, or null (no caret, an IME, an edit running). */
  caretText: () => Promise<CaretText | null>
  /** The element a drawn caret's paragraph offsets count from (domOffset / domPosition). */
  rootOf: (node: Node) => HTMLElement | null
  /** `skip` characters after the caret on, `replaced` characters become `text`: one edit, its own undo step, the caret after it. */
  replaceAtCaret: (skip: number, replaced: number, text: string) => void
}

/** The text's target: the editor's block at the caret (a table's: the cell paragraph the caret is in). */
export function editorInlineCompletionTarget(editor: ReturnType<typeof useFastDocViewEditor>, session: FastDocViewEditingSession, host: Ref<HTMLElement | null>): InlineCompletionTarget {
  return {
    host,
    caretText: async () => {
      // keys or an edit still running (an accept): read once they are done
      for (let tries = 0; !editor.inputIdle() && tries < 40; tries++) await new Promise((resolve) => setTimeout(resolve, 25))
      const caret = editor.caretOrLast()
      if (!caret) return null
      const typed = editor.typedText()
      // a paragraph whose text is not edited takes no completion
      const text = typed?.block === caret.block ? typed.text : await session.paragraphText(caret.block).catch((error) => { if (isEditRefused(error)) return null; throw error })
      if (text === null) return null
      const line = lineAround(text, caret.offset)
      // the source of a quote is often named in the paragraph before ("גמ' חולין ... ." then "וברש"י "...")
      const previous = caret.block > 0 ? await session.paragraphText(caret.block - 1).catch(() => '') : ''
      const context = `${previous.slice(-400)} ${text.slice(0, line.start)}`.trim()
      return { before: text.slice(line.start, caret.offset), after: text.slice(caret.offset, line.end), context }
    },
    rootOf: (node) => (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest<HTMLElement>(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`) ?? null,
    replaceAtCaret: (skip, replaced, text) => {
      const caret = editor.caretOrLast()
      if (caret) editor.replaceText(caret.block, caret.offset + skip, replaced, text)
    },
  }
}

/** A note's target: its field's paragraph at the caret. */
export function noteInlineCompletionTarget(note: () => { model: FastDocViewNoteField; element: HTMLElement | null } | null, host: Ref<HTMLElement | null>): InlineCompletionTarget {
  return {
    host,
    caretText: async () => note()?.model.caretText() ?? null,
    rootOf: (node) => {
      const field = host.value
      let at: Node | null = node
      while (at && at.parentNode !== field) at = at.parentNode
      return at?.nodeType === Node.ELEMENT_NODE ? at as HTMLElement : null
    },
    replaceAtCaret: (skip, replaced, text) => note()?.model.replaceAtCaret(skip, replaced, text),
  }
}

/** Ghost parts out of the drawing, a text node split for one joined again (the caret kept where it was). */
export function takeOutGhostParts(spans: readonly HTMLElement[], selection: Selection, splitOff: WeakSet<Text>): void {
  for (const span of spans) {
    const before = span.previousSibling, after = span.nextSibling
    span.remove()
    if (before?.nodeType !== Node.TEXT_NODE || after?.nodeType !== Node.TEXT_NODE || !splitOff.has(after as Text)) continue
    const first = before as Text, second = after as Text
    const caretIn = selection.rangeCount && selection.isCollapsed && selection.anchorNode === second ? selection.anchorOffset : -1
    const length = first.length
    first.appendData(second.data)
    second.remove()
    if (caretIn >= 0) selection.collapse(first, length + caretIn)
  }
}

function ghostSpan(document: Document, text: string): HTMLElement {
  const span = document.createElement('span')
  span.className = GHOST_TEXT_CLASS
  span.setAttribute('contenteditable', 'false')
  span.setAttribute('aria-hidden', 'true')
  // ghostTextView.css .ghost-text-decoration: italic, the ghost foreground (editorGhostText.foreground: the text's color, faint)
  Object.assign(span.style, {
    fontStyle: 'italic', color: 'color-mix(in srgb, currentColor 45%, transparent)', whiteSpace: 'pre-wrap',
    userSelect: 'none', pointerEvents: 'none', textDecoration: 'none',
  })
  span.textContent = text
  return span
}

/** `span` at a drawn place; the caret, when it is that place, stays before it (cursorStops Left). */
function putAt(node: Node, offset: number, span: HTMLElement, selection: Selection | null, splitOff: WeakSet<Text>): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node as Text
    if (offset > 0 && offset < text.length) { splitOff.add(text.splitText(offset)); text.after(span); return }
    if (offset > 0) { text.after(span); selection?.collapse(text, text.length); return }
    text.before(span)
  } else node.insertBefore(span, node.childNodes[offset] ?? null)
  if (selection) selection.collapse(span.parentNode!, [...span.parentNode!.childNodes].indexOf(span))
}

/**
 * The parts laid out in the caret's paragraph (VS Code: the decorations set, the line laid out again): each at the caret
 * plus its offset in the paragraph's text (notebookDomText's offsets, the drawn-only parts not counted). Returns the spans.
 */
export function layOutGhostParts(selection: Selection, caretNode: Node, caretOffset: number, parts: readonly GhostPart[],
                                 rootOf: (node: Node) => HTMLElement | null, splitOff: WeakSet<Text>): HTMLElement[] {
  let node = caretNode, offset = caretOffset
  // the place at a text node's start is the end of the text before it: the part goes after that
  if (node.nodeType === Node.TEXT_NODE && offset === 0 && node.previousSibling?.nodeType === Node.TEXT_NODE) {
    node = node.previousSibling
    offset = (node as Text).length
  }
  const root = rootOf(node)
  if (!root) return []
  const at = domOffset(root, node, offset)
  const spans: HTMLElement[] = []
  // the last first: a place before it is not moved by putting it in
  for (const part of [...parts].reverse()) {
    const place = part.offset === 0 ? { node, offset } : domPosition(root, at + part.offset)
    if (!place) continue
    const span = ghostSpan(root.ownerDocument, part.text)
    putAt(place.node, place.offset, span, part.offset === 0 ? selection : null, splitOff)
    spans.unshift(span)
  }
  return spans
}

export function useFastDocViewInlineCompletion(options: {
  target: InlineCompletionTarget
  /** The notebook's book (its tab's bookId), ranked first; undefined: a .docx opened for editing. */
  notebookBookId?: number
  /** The file's path: with no notebook book, its name or folders' name the book ("22בבא קמא/חבורה 3.docx"). */
  documentPath?: string
}) {
  const { target } = options
  const host = target.host
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()
  const editorId = `notebook-${Date.now().toString(36)}-${nextEditorNumber++}`
  /** The parts in the drawing now, and the text nodes split to make room for them (joined again when they go). */
  let spans: HTMLElement[] = []
  const splitOff = new WeakSet<Text>()
  let layoutFrame = 0
  /** The caret as the last layout left it. */
  let laidAt: { node: Node; offset: number } | null = null

  /** The caret, when the selection is one collapsed caret in the host. */
  function caretRange(): Range | null {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null
    const range = selection.getRangeAt(0)
    return host.value?.contains(range.startContainer) ? range : null
  }

  function layOut(): void {
    layoutFrame = 0
    takeOut()
    const shown = completion.current
    const range = caretRange()
    const selection = hostWindow.getSelection()
    if (!shown || !range || !selection) return
    spans = layOutGhostParts(selection, range.startContainer, range.startOffset, shown.parts, target.rootOf, splitOff)
    const after = caretRange()
    laidAt = after ? { node: after.startContainer, offset: after.startOffset } : null
  }
  function takeOut(): void {
    const selection = hostWindow.getSelection()
    if (spans.length > 0 && selection) takeOutGhostParts(spans, selection, splitOff)
    spans = []
  }
  function layOutSoon(): void {
    if (!layoutFrame) layoutFrame = hostWindow.requestAnimationFrame(layOut)
  }

  const completion = new InlineQuoteCompletion({
    readText: async () => caretRange() ? await target.caretText() : null,
    setTimer: (run, ms) => hostWindow.setTimeout(run, ms),
    clearTimer: (handle) => hostWindow.clearTimeout(handle as number),
    // the words as the notebook draws them (its divine-name filter and clean-text options): inserted that way, the file's
    // text is the drawing's, so the editor places the caret and accepts the next edits
    fetch: async (text, signal, context) => {
      const answer = await ftsComplete({ editorId, text, context, notebookBookId: options.notebookBookId, documentPath: options.documentPath }, signal)
      return { ...answer, words: answer.words.map((word) => fastDocViewDisplayHtml(word)) }
    },
    show: (shown: InlineCompletionShown | null) => {
      if (shown) host.value?.setAttribute('data-inline-suggest-shown', '')
      else host.value?.removeAttribute('data-inline-suggest-shown')
      if (shown) layOutSoon()
      else takeOut()
    },
  })

  // The paragraph drawn again (an edit's redraw, a page laid out again): the parts go with it, laid out anew.
  const redraws = new MutationObserver(() => {
    if (spans.length > 0 && spans.some((span) => !span.isConnected)) { spans = spans.filter((span) => span.isConnected); layOutSoon() }
  })
  watch(host, (element) => {
    redraws.disconnect()
    if (element) redraws.observe(element, { childList: true, subtree: true })
  }, { immediate: true })

  // Before the editor's own handling (capture on the window): its reads and copies of the drawing never see a part.
  useEventListener(hostWindow, 'beforeinput', (event: InputEvent) => {
    if (!host.value?.contains(event.target as Node)) return
    takeOut()
    if (event.isComposing) return
    if (!TRIGGERING_INPUTS.has(event.inputType)) { completion.hide(); return }
    completion.changed(event.inputType === 'insertText' ? event.data : null)
  }, { capture: true })
  useEventListener(host, 'compositionstart', () => completion.hide())
  useEventListener(host, 'compositionend', () => completion.changed(null))
  useEventListener(host, 'mousedown', () => completion.hide())
  useEventListener(host, 'focusout', () => completion.hide())
  useEventListener(hostWindow.document, 'selectionchange', () => {
    if (!completion.current) return
    const range = caretRange()
    if (!range) { completion.hide(); return }      // a selection (Ctrl+A, Shift+Arrow): no ghost to accept
    // the caret put elsewhere by the page (an accepted word's edit landing): the parts follow it
    if (range.startContainer !== laidAt?.node || range.startOffset !== laidAt.offset) layOutSoon()
  })
  // Before the editor's own keys (its Tab, its Ctrl+Arrow word moves) and the app's: only while a ghost shows.
  useEventListener(hostWindow, 'keydown', (event: KeyboardEvent) => {
    if (!completion.current || event.isComposing || !caretRange()) return
    if (!host.value?.contains(hostWindow.document.activeElement)) return
    const id = shortcuts.which(event, KEYS)
    if (id) {
      event.preventDefault()
      event.stopImmediatePropagation()
      if (id === 'doc.inlineSuggest.hide') { completion.hide(); return }
      const take = id === 'doc.inlineSuggest.accept' ? completion.takeAll() : completion.takeNextWord()
      takeOut()
      if (!take) return
      // nothing drawn or asked until the edit lands: laid at the old caret, the parts would split the paragraph's
      // text before the inserted words and put the caret back before them (the editor then refuses the paragraph).
      // Hidden after either accept; the next key asks again (a word accepted does not keep the rest shown, unlike
      // VS Code: the caret has no settled place to lay it at until the edit lands).
      completion.hide()
      target.replaceAtCaret(take.skip, take.replaced, take.text)
      return
    }
    // a caret move, or a key the editor handles itself with no input event (undo / redo, a format, a command): VS Code
    // hides on such a change; the next input asks again
    if (MOVING_KEYS.has(event.key) || event.ctrlKey || event.metaKey || event.altKey) { completion.hide(); return }
    // any other key: the editor handles it on a drawing without the parts; laid out again before the next paint
    takeOut()
    layOutSoon()
  }, { capture: true })

  onScopeDispose(() => {
    completion.dispose()
    redraws.disconnect()
    if (layoutFrame) hostWindow.cancelAnimationFrame(layoutFrame)
    takeOut()
    ftsCompleteClose(editorId).catch((error) => console.error('[FastDocView] closing the autocomplete run failed', error))
  })

  return { completion }
}
