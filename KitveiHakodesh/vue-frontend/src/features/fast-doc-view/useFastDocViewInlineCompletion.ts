/**
 * Library quotes as ghost text in a notebook (VS Code's inline completions; the logic in inlineQuoteCompletion.ts).
 * Triggers as InlineCompletionsController: typing, a paste, Backspace / Delete (onDidType, onDidPaste, DeleteLeft /
 * DeleteRight). Hides on an explicit caret move (a click, a navigation key), on blur and on Esc. Tab accepts all,
 * Ctrl+Right the next word (doc.inlineSuggest.* in shortcutRegistry.ts); an accept is one edit, its own undo step
 * (VS Code's pushUndoStop around the edit), and asks again at once (inlineSuggestCommit's noDelay trigger).
 *
 * The ghost is drawn over the page after the caret (not in the document: no undo entry, never saved), in the text's
 * font and direction, cut at the text's edge. Unlike VS Code's injected text it does not push the text after the caret,
 * so it shows only when the caret is at the paragraph's end (the quote continues what was typed there).
 */
import { onScopeDispose, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { useShortcutsStore } from '@/shortcuts/shortcutsStore'
import { ftsComplete, ftsCompleteClose } from '@/webview-host/seforimApi'
import { InlineQuoteCompletion, type InlineCompletionShown } from './inlineQuoteCompletion'
import type { useFastDocViewEditor } from './useFastDocViewEditor'
import type { FastDocViewEditingSession } from './fastDocViewEditing'

const KEYS = ['doc.inlineSuggest.accept', 'doc.inlineSuggest.acceptWord', 'doc.inlineSuggest.hide'] as const
const TRIGGERING_INPUTS = new Set(['insertText', 'insertFromPaste', 'insertFromDrop', 'deleteContentBackward', 'deleteContentForward', 'insertReplacementText'])
const MOVING_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Enter'])
let nextEditorNumber = 0

export function useFastDocViewInlineCompletion(options: {
  editor: ReturnType<typeof useFastDocViewEditor>
  session: FastDocViewEditingSession
  /** The editing host (the continuous view's scroller or the Pages view's). */
  host: Ref<HTMLElement | null>
  /** The notebook's book (its tab's bookId), ranked first; undefined: a .docx opened for editing. */
  notebookBookId?: number
}) {
  const { editor, session, host } = options
  const hostWindow = useHostWindow()
  const shortcuts = useShortcutsStore()
  const editorId = `notebook-${Date.now().toString(36)}-${nextEditorNumber++}`
  let ghostElement: HTMLElement | null = null
  let positionFrame = 0

  /** The caret, when the selection is one collapsed caret in the host. */
  function caretRange(): Range | null {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || !selection.isCollapsed) return null
    const range = selection.getRangeAt(0)
    return host.value?.contains(range.startContainer) ? range : null
  }

  async function readText(): Promise<string | null> {
    // keys or an edit still running (an accept): read once they are done
    for (let tries = 0; !editor.inputIdle() && tries < 40; tries++) await new Promise((resolve) => hostWindow.setTimeout(resolve, 25))
    const caret = editor.caretOrLast()
    if (!caret || !caretRange()) return null
    const typed = editor.typedText()
    const paragraph = typed?.block === caret.block ? typed.text : await session.paragraphText(caret.block)
    if (paragraph.slice(caret.offset).trim()) return null       // text after the caret: the ghost would cover it
    return paragraph.slice(0, caret.offset)
  }

  function ghost(): HTMLElement {
    if (ghostElement?.ownerDocument === hostWindow.document && ghostElement.isConnected) return ghostElement
    const element = hostWindow.document.createElement('div')
    element.className = 'fast-doc-view-ghost-text'
    element.setAttribute('aria-hidden', 'true')
    Object.assign(element.style, {
      position: 'fixed', pointerEvents: 'none', whiteSpace: 'pre', overflow: 'hidden', zIndex: '5',
      color: 'var(--text-secondary, GrayText)', opacity: '0.7',
    })
    hostWindow.document.body.appendChild(element)
    ghostElement = element
    return element
  }

  function place(): void {
    positionFrame = 0
    const shown = completion.current
    const range = caretRange()
    const scroller = host.value
    if (!shown || !range || !scroller) { ghostElement?.style.setProperty('display', 'none'); return }
    const rect = [...range.getClientRects()].pop() ?? range.getBoundingClientRect()
    const anchor = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement
    if (!anchor || (rect.height === 0 && rect.width === 0 && rect.top === 0)) { ghostElement?.style.setProperty('display', 'none'); return }
    const style = hostWindow.getComputedStyle(anchor)
    const box = scroller.getBoundingClientRect()
    const isRtl = style.direction === 'rtl'
    const element = ghost()
    element.textContent = shown.ghost
    Object.assign(element.style, {
      display: 'block', direction: style.direction, font: style.font, letterSpacing: style.letterSpacing,
      top: `${rect.top}px`, height: `${rect.height}px`, lineHeight: `${rect.height}px`,
      left: isRtl ? '' : `${rect.left}px`, right: isRtl ? `${hostWindow.innerWidth - rect.left}px` : '',
      maxWidth: `${Math.max(0, isRtl ? rect.left - box.left : box.right - rect.left)}px`,
      visibility: rect.top < box.top || rect.bottom > box.bottom ? 'hidden' : 'visible',
    })
  }
  function placeSoon(): void {
    if (!positionFrame) positionFrame = hostWindow.requestAnimationFrame(place)
  }

  const completion = new InlineQuoteCompletion({
    readText,
    setTimer: (run, ms) => hostWindow.setTimeout(run, ms),
    clearTimer: (handle) => hostWindow.clearTimeout(handle as number),
    fetch: (text, signal) => ftsComplete({ editorId, text, notebookBookId: options.notebookBookId }, signal),
    show: (shown: InlineCompletionShown | null) => {
      if (shown) host.value?.setAttribute('data-inline-suggest-shown', '')
      else host.value?.removeAttribute('data-inline-suggest-shown')
      if (shown) placeSoon()
      else ghostElement?.style.setProperty('display', 'none')
    },
  })

  /** `text` typed at the caret as one edit, its own undo step (the editor's edit path, after the keys before it). */
  function insert(text: string): void {
    const caret = editor.caretOrLast()
    if (caret) editor.replaceText(caret.block, caret.offset, 0, text)
  }

  useEventListener(host, 'beforeinput', (event: InputEvent) => {
    if (event.isComposing) return
    if (!TRIGGERING_INPUTS.has(event.inputType)) { completion.hide(); return }
    completion.changed(event.inputType === 'insertText' ? event.data : null)
  })
  useEventListener(host, 'compositionstart', () => completion.hide())
  useEventListener(host, 'compositionend', () => completion.changed(null))
  useEventListener(host, 'mousedown', () => completion.hide())
  useEventListener(host, 'focusout', () => completion.hide())
  useEventListener(host, 'scroll', placeSoon, { passive: true })
  useEventListener(hostWindow, 'resize', placeSoon)
  useEventListener(hostWindow.document, 'selectionchange', () => {
    if (!completion.current) return
    if (!caretRange()) completion.hide()          // a selection (Ctrl+A, Shift+Arrow): no ghost to accept
    else placeSoon()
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
      const text = id === 'doc.inlineSuggest.accept' ? completion.takeAll() : completion.takeNextWord()
      if (!text) return
      insert(text)
      if (!completion.current) completion.trigger(0)
      return
    }
    if (MOVING_KEYS.has(event.key)) completion.hide()
  }, { capture: true })

  onScopeDispose(() => {
    completion.dispose()
    if (positionFrame) hostWindow.cancelAnimationFrame(positionFrame)
    ghostElement?.remove()
    ftsCompleteClose(editorId).catch((error) => console.error('[FastDocView] closing the autocomplete run failed', error))
  })

  return { completion }
}
