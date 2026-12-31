/**
 * Typing in a note where it is drawn: the note's own paragraphs in one contenteditable, edited as the body is
 * (useFastDocViewEditor). Typing and deleting inside one paragraph is drawn by the browser and sent as one edit when typing
 * pauses; everything else (Enter, a delete over paragraphs, a paste, a format, undo) is an edit the service makes, the note
 * drawn from the file after it - keys typed meanwhile wait their turn. A place is a paragraph of the note and an offset in
 * the text the service counts (notebookDomText); the note's own number has no length and is never typed into or before. A field
 * is one character of it, deleted whole.
 */
import { onScopeDispose, ref, type Ref } from 'vue'
import { useEventListener } from '@vueuse/core'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { domOffset, domText, FIELD_CHARACTER, meetsLinkEdge, placeCaret, placeOverThing, placeOverUndrawn, deletedBeside, placesAt, placesBefore, heldForWord, textWithThings, thingsInText, moveToLineEnd, paragraphWithLocked, THING } from '@/features/notebooks/notebookDomText'
import type { FastDocViewNoteEdit, FastDocViewParagraphFormat, FastDocViewPastedParagraph, FastDocViewRunFormat, FastDocViewSelectionCopy } from '@/webview-host/notebooksApi'
import { TextWithThings } from './fastDocViewTextWithThings'
import { inCopyEvent, plainLettersHtml, startClipboardWriting } from './fastDocViewClipboardWriting'
import type { FastDocViewPasteBuilt } from './fastDocViewEditing'
import { failureText, isRefusal } from './fastDocViewRefusals'
import { selectedText } from './fastDocViewSelectedDrawing'
import { FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR, FAST_DOC_VIEW_FIELD_CLASS, selectClickedField, isEnterAlone, pressedInputType } from './fastDocViewEditableParts'
import { ALL_PLACES, changeCaret, notePasteEdits, noteTextChange, placeAfterChange, samePlace, sidesOfRange, withoutThings, type NotePlace } from './fastDocViewNoteText'
import { PLACE_SELECTOR } from './fastDocViewPlaceMarks'
import { drawnLooksOf, firstTextInSelectionOf, looksWith } from './fastDocViewSelectionLooks'
import { createSentFormats, withPending } from './sentFormats'
import { PARAGRAPH_SELECTOR } from '@fast-doc-view-paged'
import { layoutTabs } from './fastDocViewTabs'
import { deleteWordLeftFrom, deleteWordRightTo } from './fastDocViewWordOperations'

/** The note as the service has it; a paragraph null: it is not typed into (a tracked change, an end of a field over paragraphs). */
export interface NoteContent { html: string; paragraphs: (string | null)[] }
/** The paragraphs' texts; one not typed into has none. */
const textsIn = (content: NoteContent) => content.paragraphs.map((text) => text ?? '')
/** The drawing without its text: the same after typing inside a run. */
const withoutText = (html: string) => html.replace(/>[^<]+</g, '><')
export type NoteRange = readonly [NotePlace, NotePlace]
interface CaretFormat { at: NotePlace; format: FastDocViewRunFormat; clear: boolean }

const SEND_PAUSE_MS = 400
/** A line break of the note's own; any other <br> is the filler the browser puts in an emptied paragraph. */
const OWN_BREAK = 'data-note-break'
/** A child of the note that is none of its paragraphs (a table): shown, not typed in. */
const OTHER = 'data-note-other'

export function useFastDocViewNoteField(options: {
  field: Ref<HTMLElement | null>
  content: NoteContent
  /** The note's HTML with its pictures' sources. */
  prepareHtml: (html: string) => string
  /** One undo step in the note; false: not made (the reason is shown). */
  send: (edits: FastDocViewNoteEdit[]) => Promise<boolean>
  /** `range` for the clipboard, after the edits sent before; `shownFields`: what the fields of each of its paragraphs show. */
  copy: (range: NoteRange, shownFields: string[][]) => Promise<FastDocViewSelectionCopy>
  /** Resolves with what the step selects in this text, null when it does not say: the end of what changed. */
  undo: (redo: boolean, steps: number) => Promise<NoteRange | null>
  /** Selected when it opens; none: its end. */
  selected?: NoteRange | null
  /** The note read again; null: it is gone. */
  read: () => Promise<NoteContent | null>
  gone: () => void
  /** Typed into or drawn again. */
  changed: () => void
}) {
  const { field } = options
  const hostWindow = useHostWindow()

  /** The paragraphs' texts as the service will have them once what was sent is made. */
  let texts = textsIn(options.content)
  /** The same as drawn when last sent or read, with what has a place and no letter among the letters (THING). */
  let textsWithThings = texts
  /** The note's HTML as last read; typing of its own sent since: its text is another by now. */
  let knownHtml = options.content.html
  let isTypedSince = false
  /** Paragraphs not typed into: null in the service's texts, or their drawing is not their text. */
  const lockedText = new Map<Element, string>()
  let selection: NoteRange = options.selected ?? endOfNote()
  /** The selection was made by a triple click, not changed by a key since. */
  let isParagraphClicked = false
  let isPlainEnter = false
  let hasUnsent = false
  let sendTimer = 0
  /** An edit the service makes is under way: keys and commands wait. */
  let isBusy = false
  const waiting: (() => void)[] = []
  const idleListeners: (() => void)[] = []
  let isComposing = false
  /** What the composition stands in place of. */
  let composedOver: NoteRange | null = null
  /** It began beside a field or at a link's edge. */
  let isComposedAtEdge = false
  /** The composition began while an edit was under way: its text is typed anew once the note is drawn from the file. */
  let isComposedOverEdit = false
  let compositionDone: () => void = () => {}
  /** Takes away the place the word was given beside what has no letter (heldForWord). */
  let letWordGo: (() => void) | null = null
  let composed: Promise<void> = Promise.resolve()
  let isClosed = false
  let caretFormat: CaretFormat | null = null
  const caretFormatVersion = ref(0)
  const sentFormats = createSentFormats(() => drawnParagraphs().map((one) => textOf(one)).join('\n'), () => { caretFormatVersion.value++ })
  /** For those the whole note is one text, its paragraphs its lines. */
  const inWholeNote = ({ paragraph, offset }: NotePlace) => ({ block: 0, offset: drawnParagraphs().slice(0, paragraph).reduce((sum, one) => sum + textOf(one).length + 1, offset) })
  const sentAt = ([start, end]: NoteRange) => sentFormats.at(inWholeNote(start), inWholeNote(end))
  const formatSent = ([start, end]: NoteRange, format: FastDocViewRunFormat, clear = false) => sentFormats.add(inWholeNote(start), inWholeNote(end), format, clear).done

  function endOfNote(): NoteRange {
    const last = Math.max(0, texts.length - 1)
    const end = endOf(last)
    return [end, end]
  }

  /** The end of paragraph `index`, behind all that stands there. */
  function endOf(index: number): NotePlace { return { paragraph: index, offset: texts[index]?.length ?? 0, places: ALL_PLACES } }
  /** How many things without a letter stand at an offset of paragraph `index`. */
  function thingsIn(index: number, offset: number): number {
    const root = rootOf(index)
    return root ? placesAt(root, offset) : 0
  }
  /** Paragraph `index` as it is drawn, where its things count. */
  function rootOf(index: number): Element | null {
    const paragraph = drawnParagraphs()[index]
    return paragraph?.nodeType === Node.ELEMENT_NODE && !lockedText.has(paragraph as Element) ? paragraph as Element : null
  }

  // ---- The drawn note and its text ----

  /** The note's paragraphs as drawn; text an IME left outside one counts as its own. */
  function drawnParagraphs(): (HTMLElement | Text)[] {
    return [...field.value?.childNodes ?? []].filter((node): node is HTMLElement | Text =>
      node.nodeType === Node.TEXT_NODE ? (node as Text).data !== '' : node.nodeType === Node.ELEMENT_NODE && !(node as Element).hasAttribute(OTHER))
  }
  function textOf(paragraph: HTMLElement | Text, withThings = false): string {
    if (paragraph.nodeType === Node.TEXT_NODE) return (paragraph as Text).data
    const element = paragraph as HTMLElement
    const locked = lockedText.get(element)
    if (locked !== undefined) return locked
    const read = (root: Element) => withThings ? textWithThings(root, THING) : domText(root)
    if (!element.querySelector(`br:not([${OWN_BREAK}])`)) return read(element)
    const copy = element.cloneNode(true) as HTMLElement
    for (const filler of copy.querySelectorAll(`br:not([${OWN_BREAK}])`)) filler.remove()
    return read(copy)
  }
  const drawnWithThings = () => drawnParagraphs().map((paragraph) => textOf(paragraph, true))

  function draw(content: NoteContent): void {
    const root = field.value
    if (!root) return
    lockedText.clear()
    knownHtml = content.html
    isTypedSince = false
    root.innerHTML = options.prepareHtml(content.html)
    for (const node of [...root.childNodes]) if (node.nodeType !== Node.ELEMENT_NODE) node.remove()
    layoutTabs(root)
    for (const element of root.querySelectorAll(`${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}, .tab-space, .tab-bar, .tab-break`)) element.setAttribute('contenteditable', 'false')
    for (const lineBreak of root.querySelectorAll('br')) lineBreak.setAttribute(OWN_BREAK, '')
    const paragraphs: HTMLElement[] = []
    for (const child of [...root.children] as HTMLElement[]) {
      if (child.matches(PARAGRAPH_SELECTOR)) paragraphs.push(child)
      else { child.setAttribute(OTHER, ''); child.setAttribute('contenteditable', 'false') }
    }
    const isKnownShape = paragraphs.length === content.paragraphs.length
    if (!isKnownShape) console.warn('[FastDocView] the note is not drawn as its paragraphs: it is not typed in', { drawn: paragraphs.length, paragraphs: content.paragraphs.length })
    paragraphs.forEach((paragraph, index) => {
      const text = content.paragraphs[index] ?? ''
      const isOpen = isKnownShape && content.paragraphs[index] !== null
      // a <br> the drawing adds to give an empty last line its height is not the text's
      if (isOpen && domText(paragraph) !== text) [...paragraph.querySelectorAll('br')].at(-1)?.removeAttribute(OWN_BREAK)
      if (isOpen && textOf(paragraph) === text) return
      paragraph.setAttribute('contenteditable', 'false')
      lockedText.set(paragraph, text)
    })
    textsWithThings = drawnWithThings()
    options.changed()
  }

  function isLocked(index: number): boolean {
    const paragraph = drawnParagraphs()[index]
    return !!paragraph && lockedText.has(paragraph as Element)
  }

  function placeOf(node: Node, offset: number): NotePlace | null {
    const root = field.value
    if (!root?.contains(node)) return null
    const paragraphs = drawnParagraphs()
    if (paragraphs.length === 0) return null
    if (node === root) {
      const next = [...root.childNodes].slice(offset).find((child) => paragraphs.includes(child as HTMLElement)) as HTMLElement | undefined
      if (next) return { paragraph: paragraphs.indexOf(next), offset: 0, ...(thingsIn(paragraphs.indexOf(next), 0) && { places: 0 }) }
      const last = paragraphs.length - 1, length = textOf(paragraphs[last]!).length, places = thingsIn(last, length)
      return { paragraph: last, offset: length, ...(places && { places }) }
    }
    const index = paragraphs.findIndex((paragraph) => paragraph.contains(node))
    if (index < 0) return null
    const paragraph = paragraphs[index]!
    if (paragraph.nodeType === Node.TEXT_NODE) return { paragraph: index, offset: Math.min(offset, textOf(paragraph).length) }
    return { paragraph: index, offset: Math.min(domOffset(paragraph, node, offset), textOf(paragraph).length), ...(!lockedText.has(paragraph as Element) && placesBefore(paragraph as Element, node, offset)) }
  }

  /** Left / Right over a picture or the like beside the caret (the body's drawnCharacterStepHere). False: the browser's move. */
  function stepOverThing(isRight: boolean, extend: boolean): boolean {
    const now = hostWindow.getSelection(), node = now?.focusNode
    const paragraph = node && drawnParagraphs().find((one) => one.contains(node))
    if (paragraph?.nodeType !== Node.ELEMENT_NODE || lockedText.has(paragraph as Element) || (!extend && !now!.isCollapsed)) return false
    const root = paragraph as HTMLElement, forward = isRight !== (hostWindow.getComputedStyle(root).direction === 'rtl')
    const { anchorNode, anchorOffset } = now!
    // the browser stops on both sides of the note's number, which is not of the text: from the text's start the step is ours too
    const overLetter = () => forward && root.querySelector('.note-mark') && domOffset(root, node!, now!.focusOffset) === 0
      ? deletedFrom({ paragraph: drawnParagraphs().indexOf(root), offset: 0 }, 'deleteContentForward')?.[1] : null
    const over = placeOverThing(root, node!, now!.focusOffset, forward) ?? overLetter()
    if (!over || ('paragraph' in over && over.paragraph !== drawnParagraphs().indexOf(root))) {
      const beyond = placeOverUndrawn(root, node!, now!.focusOffset, forward)
      if (beyond) now!.setBaseAndExtent(extend ? anchorNode! : beyond.node, extend ? anchorOffset : beyond.offset, beyond.node, beyond.offset)
      return false
    }
    placeCaret(root, over.offset, over.places)
    if (extend) now!.setBaseAndExtent(anchorNode!, anchorOffset, now!.focusNode!, now!.focusOffset)
    return true
  }

  function readSelection(): NoteRange | null {
    const now = hostWindow.getSelection()
    if (!now?.rangeCount) return null
    const range = now.getRangeAt(0)
    const start = placeOf(range.startContainer, range.startOffset), end = placeOf(range.endContainer, range.endOffset)
    return start && end ? [start, end] : null
  }

  /** Puts the selection in the drawn note (this takes the focus). */
  function select([start, end]: NoteRange): void {
    selection = [start, end]
    const paragraphs = drawnParagraphs()
    const startAt = paragraphs[start.paragraph], endAt = paragraphs[end.paragraph]
    const now = hostWindow.getSelection()
    if (!now || startAt?.nodeType !== Node.ELEMENT_NODE || endAt?.nodeType !== Node.ELEMENT_NODE) return
    placeCaret(endAt as HTMLElement, end.offset, end.places)
    if (samePlace(start, end) || now.rangeCount === 0) return
    const { startContainer, startOffset } = now.getRangeAt(0)
    placeCaret(startAt as HTMLElement, start.offset, start.places)
    now.extend(startContainer, startOffset)
  }

  const inNote = (place: NotePlace): NotePlace => {
    const paragraph = Math.min(place.paragraph, Math.max(0, texts.length - 1))
    const offset = Math.min(place.offset, texts[paragraph]?.length ?? 0)
    return paragraph === place.paragraph && offset === place.offset ? place : { paragraph, offset }
  }

  // ---- Edits ----

  /** The focus may come back to the note: it has it, nothing has, or the ribbon does (the body's own rule). */
  function mayTakeFocus(): boolean {
    const active = hostWindow.document.activeElement
    return !active || active === field.value || active === hostWindow.document.body || !!active.closest('.fast-doc-view-format-bar, .fdv-ribbon')
  }
  function focus(range: NoteRange = selection): void {
    field.value?.focus({ preventScroll: true })
    select(range)
  }

  /** The browser drew what the service did not take: the note as the file has it. */
  const drawFromFile = () => whenIdle(() => void drawAgain(async () => selection))
  /** Typing sent and not made yet: what the service says meanwhile is of before it. */
  let sentNow = 0
  function sendChange(change: FastDocViewNoteEdit): void {
    sentNow++
    isTypedSince = true
    void options.send([change]).then((isMade) => { if (!isMade) drawFromFile() }).finally(() => { sentNow-- })
  }

  let followTimer = 0
  /** The document's notes changed: when another window changed this one, it is drawn again from the file. */
  function followOutside(): void {
    hostWindow.clearTimeout(followTimer)
    followTimer = hostWindow.setTimeout(() => void readOutside(), 200)
  }
  async function readOutside(): Promise<void> {
    const isSettled = () => !isBusy && !isComposing && !hasUnsent && sentNow === 0
    if (isClosed) return
    if (!isSettled()) { followOutside(); return }
    const known = texts
    const content = await options.read()
    if (isClosed || !content) return
    if (!isSettled() || texts !== known) { followOutside(); return }
    const now = textsIn(content)
    const isSameText = now.length === known.length && now.every((text, index) => text === known[index])
    // another window may have changed its formatting alone
    const isSameLook = isTypedSince ? withoutText(content.html) === withoutText(knownHtml) : content.html === knownHtml
    if (isSameText && isSameLook) {
      knownHtml = content.html
      isTypedSince = false
      return
    }
    void drawAgain(async () => selection)
  }

  /** What the browser drew since the last edit, sent as one edit of the smallest range. */
  function sendTyping(atClose = false): void {
    hostWindow.clearTimeout(sendTimer)
    if (!hasUnsent || isBusy || (isComposing && !atClose)) return
    hasUnsent = false
    const now = drawnWithThings()
    const change = noteTextChange(textsWithThings, now)
    if (!change) return
    textsWithThings = now
    texts = now.map(withoutThings)
    sendChange(change)
  }

  function whenIdle(work: () => void): void {
    if (isBusy || isComposing) waiting.push(work)
    else work()
  }
  function goOn(): void {
    while (waiting.length > 0 && !isBusy && !isComposing) waiting.shift()!()
    if (!isBusy && waiting.length === 0) for (const listener of idleListeners.splice(0)) listener()
  }

  /** `work` makes its edit, then the note is drawn from the file with the selection `work` gives (of the two texts, a letter for each thing). */
  async function drawAgain(work: () => Promise<NoteRange | ((before: string[], after: string[]) => NoteRange)>): Promise<void> {
    isBusy = true
    try {
      const next = await work()
      const content = await options.read()
      if (!content) { if (!isClosed) options.gone(); return }
      await composed      // an IME's text is never drawn over
      const before = textsWithThings
      texts = textsIn(content)
      const settle = (range: NoteRange) => { selection = [inNote(range[0]), inNote(range[1])] }
      if (typeof next !== 'function') settle(next)
      if (isClosed) return
      const takesFocus = mayTakeFocus()
      draw(content)
      if (typeof next === 'function') settle(next(before, textsWithThings))
      if (takesFocus) focus()
    } catch (error) {
      console.error('[FastDocView] editing a note failed', error)
      if (!isClosed) showToast(error instanceof Error ? error.message : String(error), { variant: 'error', duration: 6000 })
    } finally {
      isBusy = false
      goOn()
    }
  }

  /**
   * Edits made by the service, the selection then `after`. False: not made, a paragraph it touches is not typed into.
   * `drawn`: told once the note shows it, or it was not made. `decide`: awaited in the edits' turn, gives them as they are sent; null: they are not made.
   */
  function edit(edits: FastDocViewNoteEdit[], after: NoteRange, drawn: () => void = () => {}, decide?: () => Promise<{ edits: FastDocViewNoteEdit[]; after?: NoteRange } | null>): boolean {
    sendTyping()
    for (const change of edits.slice(0, 1))
      for (let index = change.block; index <= ('endBlock' in change ? change.endBlock : change.block) && index < texts.length; index++)
        if (isLocked(index)) { showToast(t('notebooks.cannotEditHere')); drawn(); return false }
    const before = selection
    void drawAgain(async () => {
      const made = decide ? await decide() : { edits }
      return made && await options.send(made.edits) ? made.after ?? after : before
    }).then(drawn)
    return true
  }

  /** An end between the letters of a content control or the like: nothing is typed there, and the user is told. */
  function isInThing(range: NoteRange): boolean {
    const isInside = range.some(({ within }) => within !== undefined)
    if (isInside) showToast(t('notebooks.cannotEditHere'))
    return isInside
  }

  /** [start, end) becomes `lines`, in the caret's pending format. `first`: done in the edit's turn before it, false: then it is not made. */
  function replace([start, end]: NoteRange, lines: string[], first?: () => Promise<boolean>): void {
    if (isInThing([start, end])) return
    const pending = caretFormatAt(start)
    const change = { action: 'replace', block: start.paragraph, offset: start.offset, endBlock: end.paragraph, endOffset: end.offset, ...sidesOfRange(start, end), lines } as const
    const caret = changeCaret(change)
    const edits: FastDocViewNoteEdit[] = [change]
    if (pending && lines.length === 1 && lines[0]) edits.push(formatEdit([start, caret], pending.format, pending.clear))
    edit(edits, [caret, caret], undefined, first && (async () => await first() ? { edits } : null))
  }

  const formatEdit = ([start, end]: NoteRange, format: FastDocViewRunFormat, clear = false, resetParagraphs = false): FastDocViewNoteEdit => ({
    action: 'format', block: start.paragraph, offset: start.offset, endBlock: end.paragraph, endOffset: end.offset, ...format,
    ...(clear ? { clearFormat: true } : {}), ...(resetParagraphs ? { resetParagraphs: true } : {}),
  })

  /** What Backspace / Delete takes at a caret, null at the note's edge. */
  function deletedFrom(caret: NotePlace, type: string): NoteRange | null {
    const isBackward = type.endsWith('Backward')
    /** `offset` as the range's other end: what stands there is behind it going back, and not in it either way. */
    const upTo = (offset: number): NotePlace => {
      const places = thingsIn(caret.paragraph, offset)
      return { paragraph: caret.paragraph, offset, ...(places && { places: isBackward ? places : 0 }) }
    }
    const text = texts[caret.paragraph] ?? ''
    if (isBackward && caret.offset === 0)
      return caret.paragraph === 0 ? null : [endOf(caret.paragraph - 1), caret]
    if (!isBackward && caret.offset >= text.length)
      return caret.paragraph >= texts.length - 1 ? null : [caret, { paragraph: caret.paragraph + 1, offset: 0 }]
    const isPair = (at: number) => /^[\uD800-\uDBFF][\uDC00-\uDFFF]/.test(text.slice(Math.max(0, at), at + 2))
    let offset: number
    if (/Line/.test(type)) return isBackward ? [{ paragraph: caret.paragraph, offset: 0, ...(thingsIn(caret.paragraph, 0) && { places: 0 }) }, caret] : [caret, endOf(caret.paragraph)]
    else if (type.startsWith('deleteWord')) return wordDeletedFrom(caret, text, isBackward)
    else offset = isBackward ? caret.offset - (caret.offset > 1 && isPair(caret.offset - 2) ? 2 : 1) : caret.offset + (isPair(caret.offset) ? 2 : 1)
    return isBackward ? [upTo(offset), caret] : [caret, upTo(offset)]
  }
  /** A word's delete, a picture or the like a word of its own (as the body's: useFastDocViewEditor.ts deleteWordFrom). */
  function wordDeletedFrom(caret: NotePlace, text: string, isBackward: boolean): NoteRange {
    const root = rootOf(caret.paragraph), whole = new TextWithThings(text, root ? thingsInText(root) : []), from = whole.indexOf(caret)
    let edge = isBackward ? deleteWordLeftFrom(whole.text, from) : deleteWordRightTo(whole.text, from)
    if (whole.thingAt(isBackward ? edge : edge - 1)?.isKept) edge += isBackward ? 1 : -1
    const to = { paragraph: caret.paragraph, ...whole.placeAt(edge) }
    return isBackward ? [to, caret] : [caret, to]
  }
  /** What a delete key at a caret finds: whether it is a picture or the like, which it takes alone, and the side of what draws nothing there it acts from. */
  const besideOf = ({ paragraph, offset, places = 0 }: NotePlace, type: string) => {
    const root = rootOf(paragraph)
    return root ? deletedBeside(root, offset, places, type.endsWith('Forward'), texts[paragraph]) : { places: 0, isThing: false }
  }

  /** An input the browser does not draw. `range`: what it acts on (null: the selection, read when its turn comes). */
  function typeInFile(type: string, data: string, range: NoteRange | null): void {
    sendTyping()
    const at = range ?? selection
    if (type.startsWith('delete') && !/Line/.test(type) && samePlace(at[0], at[1]) && besideOf(at[0], type).isThing) {
      if (isInThing(at)) return
      const [{ paragraph, offset }] = at, { places } = besideOf(at[0], type), backward = type.endsWith('Backward')
      const caret = { paragraph, offset, places: places - (backward ? 1 : 0) }
      edit([{ action: 'deleteBeside', block: paragraph, offset, placesBefore: places, backward }], [caret, caret])
    } else if (type.startsWith('delete')) {
      // (from behind what draws nothing between the caret and the letter: that stays)
      const from = besideOf(at[0], type).places, deleted = samePlace(at[0], at[1]) ? deletedFrom({ ...at[0], ...(at[0].places !== undefined && !/Line|Word/.test(type) && { places: from }) }, type) : at
      if (deleted) replace(deleted, [''])
    } else if (type === 'insertParagraph') replace(at, ['', ''])
    else if (type === 'insertLineBreak') replace(at, ['\n'])
    else if (data) replace(at, [data])
  }

  // ---- The field's events ----

  function onBeforeInput(event: InputEvent): void {
    const type = pressedInputType(event.inputType, isPlainEnter)
    if (event.isComposing || type === 'insertCompositionText') return      // the IME's own drawing, taken when it ends
    if (type.startsWith('format') || type === 'insertFromPaste' || type === 'insertFromDrop' || type === 'deleteByDrag') { event.preventDefault(); return }
    if (type.startsWith('history')) { event.preventDefault(); undo(type === 'historyRedo'); return }
    const data = event.data ?? event.dataTransfer?.getData('text/plain') ?? ''
    if (isBusy) {
      event.preventDefault()
      waiting.push(() => typeInFile(type, data, null))
      return
    }
    const now = readSelection() ?? selection
    selection = now
    const target = event.getTargetRanges()[0]
    const start = target && placeOf(target.startContainer, target.startOffset), end = target && placeOf(target.endContainer, target.endOffset)
    // (a delete key beside a picture or the like: that alone, whatever the browser would take with it)
    const isOfThing = type.startsWith('delete') && samePlace(now[0], now[1]) && !/Line/.test(type) && besideOf(now[0], type).isThing
    // (beside a box the browser has no place of its own: useFastDocViewEditor.ts onBeforeInput)
    const isOwn = type !== 'insertReplacementText' && (samePlace(now[0], now[1]) ? !!target?.collapsed && !type.startsWith('delete') : !type.startsWith('delete') || type.startsWith('deleteContent'))
    const isTakenElsewhere = isOwn && !!start && !!end && !(samePlace(start, now[0]) && samePlace(end, now[1]))
    const range: NoteRange = start && end && !isOfThing && !isTakenElsewhere ? [start, end] : now
    if (!isOfThing && !isTakenElsewhere && isDrawnByBrowser(type, range, target)) return
    event.preventDefault()
    typeInFile(type, data, range)
  }

  /**
   * Text typed over [start, end) from the drawn place (node, offset) stands beside a field, a picture or the like, or meets a link's edge: which of the two
   * looks it takes, and that it is outside the link, the service decides.
   */
  function isAtEdge([start, end]: NoteRange, node: Node, offset: number): boolean {
    const paragraph = drawnParagraphs()[start.paragraph]
    if (paragraph?.nodeType !== Node.ELEMENT_NODE) return false
    if (start.places !== undefined || end.places !== undefined) return true
    const text = textOf(paragraph)
    return text[start.offset - 1] === FIELD_CHARACTER || text[end.offset] === FIELD_CHARACTER
      || meetsLinkEdge(paragraph as Element, node, offset, start.offset, end.offset)
  }

  /** Typing inside one paragraph's text, away from the note's number and from drawn parts, the paragraph not left empty. */
  function isDrawnByBrowser(type: string, [start, end]: NoteRange, target: StaticRange | undefined): boolean {
    const isInsert = type === 'insertText'
    if (!target || (!isInsert && !type.startsWith('delete')) || start.paragraph !== end.paragraph || isLocked(start.paragraph)) return false
    const paragraph = drawnParagraphs()[start.paragraph]
    if (paragraph?.nodeType !== Node.ELEMENT_NODE) return false
    const length = textOf(paragraph).length
    if (length === 0 || start.within !== undefined || end.within !== undefined || (start.offset === 0 && (paragraph as Element).querySelector('.note-mark'))) return false
    if (isInsert && (caretFormatAt(start) || isAtEdge([start, end], target.startContainer, target.startOffset))) return false
    if (!isInsert && (start.offset === end.offset || end.offset - start.offset >= length)) return false
    if (start.offset === end.offset) return true
    const range = hostWindow.document.createRange()
    range.setStart(target.startContainer, target.startOffset)
    range.setEnd(target.endContainer, target.endOffset)
    return !range.cloneContents().querySelector(`[contenteditable="false"]:not(.tab-space), ${PLACE_SELECTOR}`)
  }

  function onInput(): void {
    hasUnsent = true
    options.changed()
    if (isComposing) return
    selection = readSelection() ?? selection
    hostWindow.clearTimeout(sendTimer)
    sendTimer = hostWindow.setTimeout(sendTyping, SEND_PAUSE_MS)
  }

  function onCompositionStart(): void {
    sendTyping()
    isComposing = true
    isComposedOverEdit = isBusy
    composedOver = readSelection()
    const at = hostWindow.getSelection()?.rangeCount ? hostWindow.getSelection()!.getRangeAt(0) : null
    isComposedAtEdge = !!at && !!composedOver && composedOver[0].paragraph === composedOver[1].paragraph && isAtEdge(composedOver, at.startContainer, at.startOffset)
    const paragraph = composedOver && rootOf(composedOver[0].paragraph)
    letWordGo = at && paragraph?.contains(at.startContainer) ? heldForWord(paragraph, at) : null
    composed = new Promise((resolve) => { compositionDone = resolve })
  }
  /** The IME's text where it was begun (the texts alone do not tell which of two equal letters is new); null: the drawing is not that. */
  function composedChange(data: string, now: string[]): Extract<FastDocViewNoteEdit, { action: 'replace' }> | null {
    if (!data || !composedOver) return null
    const [start, end] = composedOver
    const text = texts[start.paragraph]
    if (text === undefined || start.paragraph !== end.paragraph || now.length !== texts.length) return null
    const made = text.slice(0, start.offset) + data + text.slice(end.offset)
    if (made === text || !now.every((line, index) => line === (index === start.paragraph ? made : texts[index]))) return null
    return { action: 'replace', block: start.paragraph, offset: start.offset, endBlock: end.paragraph, endOffset: end.offset, ...sidesOfRange(start, end), lines: [data] }
  }
  function onCompositionEnd(event: CompositionEvent): void {
    isComposing = false
    letWordGo?.()
    letWordGo = null
    hasUnsent = false
    const data = event.data
    if (isComposedOverEdit) {
      if (data) waiting.unshift(() => typeInFile('insertText', data, null))
      compositionDone()
      goOn()
      return
    }
    compositionDone()
    // its selectionchange comes later than a key pressed right after it
    selection = readSelection() ?? selection
    const drawnNow = drawnWithThings(), now = drawnNow.map(withoutThings)
    const change = composedChange(event.data, now) ?? noteTextChange(textsWithThings, drawnNow)
    if (change) {
      const start = { paragraph: change.block, offset: change.offset, places: change.placesBefore }, caret = changeCaret(change)
      const pending = caretFormatAt(start)
      const wasEmpty = !texts[change.block]
      texts = now
      textsWithThings = drawnNow
      // typed where the browser may have put it beside the note's number or a field, in a link, over paragraphs, or in a pending format: drawn from the file
      if (pending || isComposedAtEdge || change.offset === 0 || wasEmpty || change.lines.length > 1 || change.endBlock !== change.block)
        void drawAgain(async () => {
          await options.send([change, ...(pending && change.lines.length === 1 ? [formatEdit([start, caret], pending.format, pending.clear)] : [])])
          return [caret, caret]
        })
      else sendChange(change)
    }
    goOn()
  }

  useEventListener(field, 'beforeinput', onBeforeInput as (event: Event) => void)
  useEventListener(field, 'input', onInput)
  useEventListener(field, 'compositionstart', onCompositionStart)
  useEventListener(field, 'compositionend', onCompositionEnd as (event: Event) => void)
  useEventListener(field, 'drop', (event: Event) => event.preventDefault())
  useEventListener(field, 'dragstart', (event: Event) => event.preventDefault())
  useEventListener(() => hostWindow.document, 'selectionchange', () => {
    if (isBusy || isComposing) return
    const now = readSelection()
    if (!now) return
    selection = now
    if (caretFormat && (!samePlace(now[0], caretFormat.at) || !samePlace(now[1], caretFormat.at))) caretFormat = null
  })
  useEventListener(field, 'mousedown', (event: MouseEvent) => { if (event.button === 0) isParagraphClicked = event.detail >= 3 })
  useEventListener(field, 'dblclick', (event: MouseEvent) => { selectClickedField(event, hostWindow.getSelection()) })
  useEventListener(field, 'keydown', (event: KeyboardEvent) => {
    isParagraphClicked = false
    isPlainEnter = isEnterAlone(event)
    if (event.isComposing || event.altKey) return
    const isControl = event.ctrlKey || event.metaKey
    // by the key's place: a Hebrew layout types other letters on these keys
    if (isControl && (event.code === 'KeyZ' || event.code === 'KeyY')) undo(event.code === 'KeyY' || event.shiftKey)
    else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !isControl) { if (!stepOverThing(event.key === 'ArrowRight', event.shiftKey)) return }
    else if ((event.key === 'Home' || event.key === 'End') && !isControl) {
      const caret = hostWindow.getSelection(), locked = caret?.focusNode && field.value?.contains(caret.focusNode) ? paragraphWithLocked(field.value, caret.focusNode) : null
      if (!locked) return
      moveToLineEnd(caret!, locked, event.key === 'End', event.shiftKey)
    } else if (event.key === 'Tab' && !isControl) { if (!event.shiftKey) whenIdle(() => typeInFile('insertText', '\t', readSelection())) }
    else return
    event.preventDefault()
    event.stopPropagation()
  })

  // ---- Commands (the ribbon, the clipboard, the menu) ----

  /** A command on `range`: as it was taken, or where the edits before it leave the selection. */
  function inTurn(range: NoteRange, work: (range: NoteRange) => void): void {
    const isSelection = samePlace(range[0], selection[0]) && samePlace(range[1], selection[1])
    whenIdle(() => work(isSelection ? selection : [inNote(range[0]), inNote(range[1])]))
  }

  function undo(redo: boolean, steps = 1): void {
    sentFormats.forget()
    whenIdle(() => {
      sendTyping()
      caretFormat = null
      const kept = selection
      void drawAgain(async () => {
        const told = await options.undo(redo, steps)
        if (told) return told
        return (before, after) => {
          const caret = placeAfterChange(before, after)
          return caret ? [caret, caret] : kept
        }
      })
    })
  }

  /** The selection now: read from the drawing (selectionchange comes later than the key), or where the running edit leaves it. */
  function selectionNow(): NoteRange {
    if (!isBusy && !isComposing) selection = readSelection() ?? selection
    return selection
  }

  const caretFormatHere = () => { const [start, end] = selectionNow(); return samePlace(start, end) ? caretFormatAt(start) : null }
  /** Of the text's editor (useFastDocViewEditor): what the drawing does not show at the selection yet. */
  const pendingFormat = () => withPending(sentAt(selectionNow()), caretFormatHere())
  /** What a command acts on: a triple click's paragraph to its own end, where the browser ends at the next one's start (the body's commandRange). */
  function commandSelection(): NoteRange {
    const [start, end] = selectionNow()
    if (!isParagraphClicked || end.offset > 0 || end.paragraph <= start.paragraph) return selection
    return [start, endOf(end.paragraph - 1)]
  }

  const caretFormatAt = (at: NotePlace) => caretFormat && samePlace(caretFormat.at, at) ? caretFormat : null
  function setCaretFormat(at: NotePlace, format: FastDocViewRunFormat, clear: boolean): void {
    const before = clear ? null : caretFormatAt(at)
    caretFormat = { at, format: { ...before?.format, ...format }, clear: before?.clear ?? clear }
    caretFormatVersion.value++
    if (hostWindow.document.activeElement !== field.value && mayTakeFocus()) focus([at, at])
  }
  /** All of the note is selected (Ctrl+A): its last paragraph's mark too, an empty paragraph with it. */
  const toNoteEnd = ([start, end]: NoteRange) => start.paragraph === 0 && start.offset === 0 && samePlace(end, endOfNote()[1]) ? { toDocumentEnd: true } : {}
  function applyRunFormat(range: NoteRange, format: FastDocViewRunFormat): void {
    const drawn = formatSent(range, format)
    inTurn(range, (at) => {
      if (samePlace(at[0], at[1])) { setCaretFormat(at[0], format, false); drawn() }
      else edit([{ ...formatEdit(at, format), ...toNoteEnd(at) }], at, drawn)
    })
  }
  function clearFormatting(range: NoteRange, resetParagraphs: boolean): void {
    const drawn = formatSent(range, {}, true)
    inTurn(range, (at) => {
      const isCaret = samePlace(at[0], at[1])
      if (isCaret) setCaretFormat(at[0], {}, true)
      if (!isCaret || resetParagraphs) edit([{ ...formatEdit(at, {}, true, resetParagraphs), ...(isCaret ? {} : toNoteEnd(at)) }], at, drawn)
      else drawn()
    })
  }
  function applyParagraphFormat(range: NoteRange, format: FastDocViewParagraphFormat): void {
    inTurn(range, (at) => {
      edit([{ action: 'paragraph', block: at[0].paragraph, offset: at[0].offset, endBlock: at[1].paragraph, endOffset: at[1].offset, ...toNoteEnd(at), ...format }], at)
    })
  }
  /** Resolves with where the pasted text starts and ends, null when it was refused. `read`: as useFastDocViewEditor.ts pasteContent's. */
  function paste(range: NoteRange, read: string[] | (() => Promise<FastDocViewPasteBuilt | null>), paragraphs?: FastDocViewPastedParagraph[]): Promise<NoteRange | null> {
    return new Promise((resolve) => inTurn(range, (at) => {
      if (isInThing(at)) { resolve(null); return }
      let caret: NotePlace | null = null
      const editsOf = (built: FastDocViewPasteBuilt) => {
        const made = notePasteEdits(at[0], at[1], built.lines, built.paragraphs)
        caret = made.caret
        return { edits: [...made.edits], after: [made.caret, made.caret] as NoteRange }
      }
      sendTyping()
      let isAsked: boolean
      if (typeof read === 'function') isAsked = edit([...notePasteEdits(at[0], at[1], ['']).edits], at, undefined, async () => { const built = await read(); return built && editsOf(built) })
      else { const { edits, after } = editsOf({ lines: read, paragraphs }); isAsked = edit(edits, after) }
      if (!isAsked) { resolve(null); return }
      idleListeners.push(() => resolve(caret && samePlace(selection[1], caret) ? [at[0], caret] : null))
    }))
  }
  /** A field in place of `range`, the caret after it (one character of the text). */
  function insertField(range: NoteRange, fieldCode: string, fieldResult: string): void {
    inTurn(range, ([start, end]) => {
      if (isInThing([start, end])) return
      const after = { paragraph: start.paragraph, offset: start.offset + 1 }
      edit([{ action: 'insertField', block: start.paragraph, offset: start.offset, endBlock: end.paragraph, endOffset: end.offset, ...sidesOfRange(start, end), fieldCode, fieldResult }], [after, after])
    })
  }
  /** What the fields that are one character show in each paragraph of `range`. */
  const shownFieldsIn = ([start, end]: NoteRange) => drawnParagraphs().slice(start.paragraph, end.paragraph + 1).map((paragraph) =>
    paragraph.nodeType === Node.ELEMENT_NODE ? [...(paragraph as Element).querySelectorAll(`.${FAST_DOC_VIEW_FIELD_CLASS}`)].map((one) => one.textContent ?? '') : [])
  /**
   * The selection to the clipboard from the service, as the text's own (useFastDocViewEditor.ts onCopyOrCut): the drawing knows one of a run's two sets of letters. `isCut`: and then out of the note.
   * Resolves once it is there: true, else false; null: nothing is selected. `data`: the event's, which has the drawn letters until the service has answered.
   */
  function toClipboard(isCut: boolean, data: DataTransfer | null = null): Promise<boolean | null> {
    const isDrawnNow = !isBusy && !isComposing
    const range = selectionNow(), drawnSelection = hostWindow.getSelection()
    if (samePlace(...range)) return Promise.resolve(null)
    const drawn = isDrawnNow && range[0].paragraph === range[1].paragraph && drawnSelection?.rangeCount ? selectedText(drawnSelection.getRangeAt(0)) : undefined
    const writing = startClipboardWriting(hostWindow, data, drawn ?? drawnSelection?.toString())
    return new Promise((resolve) => inTurn(range, (at) => {
      sendTyping()
      const copied = (async () => options.copy(at, shownFieldsIn(at)))().catch((error: unknown) => {
        if (isCut || drawn === undefined || !isRefusal(error)) throw error
        return { text: drawn, html: plainLettersHtml(drawn) }      // (a paragraph the editor does not model)
      })
      const written = copied.then(({ text, html }) => writing.give(text, html)).then(() => true, (error: unknown) => {
        console.error('[FastDocView] copying in a note failed', error)
        showToast(isRefusal(error) ? failureText(error, t) : t('fastDocView.copyFailed'), { variant: 'error', duration: 6000 })
        writing.drop()
        return false
      })
      copying = written
      void written.then(resolve)
      if (isCut) replace(at, [''], () => written)
    }))
  }
  const copy = () => inCopyEvent(hostWindow, (data) => toClipboard(false, data))
  const cut = () => { selectionNow(); focus(); return inCopyEvent(hostWindow, (data) => toClipboard(true, data)) }
  /** The copy or cut asked for last, over when the clipboard has it or it failed: a close waits for it. */
  let copying: Promise<unknown> = Promise.resolve()
  for (const type of ['copy', 'cut'] as const) useEventListener(field, type, (event: ClipboardEvent) => {
    if (samePlace(...selectionNow())) return
    event.preventDefault()
    event.stopPropagation()
    void toClipboard(type === 'cut', event.clipboardData)
  })
  function selectAll(): void {
    whenIdle(() => { sendTyping(); focus([{ paragraph: 0, offset: 0 }, endOfNote()[1]]) })
  }

  /** Everything typed so far is sent; resolves once the edits waiting their turn are too. */
  function sendNow(): Promise<void> {
    sendTyping(true)
    const idle = isBusy || waiting.length > 0 ? new Promise<void>((resolve) => idleListeners.push(resolve)) : Promise.resolve()
    return idle.then(() => copying).then(() => undefined)
  }

  onScopeDispose(() => {
    isClosed = true
    isComposing = false
    compositionDone()
    hostWindow.clearTimeout(sendTimer)
    hostWindow.clearTimeout(followTimer)
    goOn()
  })

  return {
    draw: () => draw(options.content),
    /** All that was typed is in the document, and no edit runs or waits (the live test's settle flag). */
    isSettled: () => !isBusy && !isComposing && !hasUnsent && sentNow === 0 && waiting.length === 0,
    focus, sendNow, followOutside, undo, cut, copy, selectAll, paste, insertField, applyRunFormat, clearFormatting, applyParagraphFormat, placeOf,
    /** The caret's paragraph text before and after it; null for a selection, an IME or an edit under way (an inline suggestion's read). */
    caretText: (): { before: string; after: string } | null => {
      if (isBusy || isComposing) return null
      const [start, end] = selectionNow()
      const paragraph = drawnParagraphs()[start.paragraph]
      if (!samePlace(start, end) || !paragraph) return null
      const text = textOf(paragraph)
      return { before: text.slice(0, start.offset), after: text.slice(start.offset) }
    },
    /** `replaced` characters after the caret become `text`: one edit, the caret after it (an inline suggestion accepted). */
    replaceAtCaret: (skip: number, replaced: number, text: string) => whenIdle(() => {
      const [caret] = selectionNow()
      const start = skip ? { paragraph: caret.paragraph, offset: caret.offset + skip } : caret
      replace([start, replaced ? { paragraph: start.paragraph, offset: start.offset + replaced } : start], [text])
    }),
    selection: commandSelection,
    caretFormatVersion,
    caretFormat: caretFormatHere,
    pendingFormat,
    firstText: () => firstTextInSelectionOf(hostWindow, field.value),
    looks: () => looksWith(drawnLooksOf(hostWindow, field.value), pendingFormat()),
  }
}

export type FastDocViewNoteField = ReturnType<typeof useFastDocViewNoteField>
