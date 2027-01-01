/** Typing the browser draws itself, within one paragraph: kept as the paragraph's text with every key applied, and sent as one edit when it pauses or before any other input. */
import { FastDocViewTypingInFlight, drawnTextMatch } from './fastDocViewTypingInFlight'
import { type FastDocViewTextChange, textChangeBetween, textChangeBack } from './fastDocViewTextChange'
import type { EditTurn, WaitingRange, TakeBack } from './fastDocViewEditorParts'
import { editTrail } from './editTrail'
import { domText, afterEmptyDrawnPart, drawnCharacterBeside, FIELD_CHARACTER, meetsLinkEdge, isOnMarksLine, placesAt, crossesCellParagraph, lineAround, moveIntoBreaksRun } from '@/features/notebooks/notebookDomText'
import type { FastDocViewEditResult, FastDocViewEditAction, FastDocViewEditPlaces } from '@/webview-host/notebooksApi'
import type { Place, TypingKind } from './fastDocViewCaretState'
import { samePlace, sidesOfRange, isTextKind } from './fastDocViewPlaces'
import { RefusedAsChanged, FastDocViewEditSkipped, FastDocViewDrawnEditTakenBack } from './fastDocViewEditing'
import { isRefusal, failureText } from './fastDocViewRefusals'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { useDebounceFn } from '@vueuse/core'
import { rootTypedInto } from './fastDocViewTypedRoots'
import { BLOCK_ROW, rowBlock, isOverRows, FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE, MARK_LINE_CLASS } from './fastDocViewEditableParts'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewTypingFunctions {
  textKnownHere: (block: number) => string | undefined
  sendTyping: (redraw?: boolean, turn?: EditTurn) => void
  takeBackTyping: (was: string) => TakeBack
  takeBackDelete: (from: string, to: string) => TakeBack
  drawnTextKnown: (block: number) => string | null
  isSelectionOverRows: () => boolean
  typeInPage: (type: string, text: string, start: Place | null, end: Place | null) => boolean
  takeBackSplit: TakeBack
  takeBackJoin: ({ offset, places }: Place, next: string, between: number) => TakeBack
  drawnEditFailed: (error: unknown, count?: number) => void
  drawnParagraphText: (block: number) => string | null
  lostTypingCaret: () => Place | null
  browserTypesIn: (root: Element | null) => void
  sentHolds: Set<{ block: number; }>
  holdSent: (block: number, by: number) => void
  releaseSent: (held: { block: number; }) => void
  typedChange: ({ sentText, text, caret, over, sides }: NonNullable<{ block: number; sentText: string; text: string; kind: TypingKind; continuesUndoStep: boolean; opens: number; checkDrawn?: boolean; caret?: number; over?: { offset: number; length: number; pointIsStart?: true; }; sides?: FastDocViewEditPlaces; } | null>) => FastDocViewTextChange & { ofSelection?: true; pointIsStart?: true; }
  sentInFlight: FastDocViewTypingInFlight
  sentTyping: Map<number, number>
  handOverTyping: () => { waited: WaitingRange; action: FastDocViewEditAction; }
  typedRootDirty: () => void
}

export function useFastDocViewTyping({
  session, fastDocument, host, hostWindow, caretState, kindAt, blockElement, selectionPlaces, opensOf, noteRefused, noteKeyLost, redrawnRoots, pendingInputs, readsToAsk,
  canUndo, canRedo, undoUnknown, editHere, waiting, selectionMade, typedInRow, viaModel, caretMoves, run, compositionDropped, isBlockHeld,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'host' | 'hostWindow' | 'caretState' | 'kindAt' | 'blockElement' | 'selectionPlaces' | 'opensOf' | 'noteRefused' | 'noteKeyLost' |
  'redrawnRoots' | 'pendingInputs' | 'readsToAsk' | 'canUndo' | 'canRedo' | 'undoUnknown' | 'editHere' | 'waiting' | 'selectionMade' | 'typedInRow' | 'viaModel' |
  'caretMoves' | 'run' | 'compositionDropped' | 'isBlockHeld'>) {
  /** Blocks with typing sent and not applied in the file yet (by block, how many): their drawing is ahead of the file. */
  const sentTyping = new Map<number, number>()
  /** The holds of typing sent: moved with the blocks when an edit renumbers them. */
  const sentHolds = new Set<{ block: number }>()

  function holdSent(block: number, by: number) {
    const left = (sentTyping.get(block) ?? 0) + by
    if (left > 0) sentTyping.set(block, left)
    else sentTyping.delete(block)
  }

  /** The file holds a block's typing: once nothing holds it, it is fetched from the file (the drawing the file makes). */
  function releaseSent(held: { block: number }) {
    if (!sentHolds.delete(held)) return
    holdSent(held.block, -1)
    if (!isBlockHeld(held.block)) fastDocument.refetchBlocks([held.block])
  }

  /** Typing sent and not in the service yet (FastDocViewTypingInFlight): the paragraph texts it left. */
  const sentInFlight = new FastDocViewTypingInFlight()

  /** What the typing not sent changed. Over a selection: all of it, though a letter typed is the same as one it took out (its undo selects it). */
  function typedChange({ sentText, text, caret, over, sides }: NonNullable<typeof caretState.typing>): FastDocViewTextChange & { ofSelection?: true; pointIsStart?: true } {
    if (over) return { ...over, text: text.slice(over.offset, text.length - (sentText.length - over.offset - over.length)), ofSelection: true, ...sides }
    return { ...textChangeBetween(sentText, text, caret), ...sides }
  }

  /** Sends the typed paragraph's text as one edit (the part that changed). `redraw`: the owner draws the blocks from the file next. */
  function sendTyping(redraw = false, turn?: EditTurn): void {
    if (!caretState.typing) return
    const { block, sentText, text, continuesUndoStep, opens } = caretState.typing
    const change = typedChange(caretState.typing)
    caretState.typing = null
    // no net change (a character typed over itself): let go as releaseSent lets go - a redraw skipped while it was held comes now
    if (text === sentText) { undoUnknown(); if (!isBlockHeld(block)) fastDocument.refetchBlocks([block]); return }
    if (redraw) caretState.lastTyping = null
    // held from now until the file holds it: a fetch meanwhile would draw the text without it
    const held = { block }
    const flight = sentInFlight.send(block, text, sentText)
    const landed = () => sentInFlight.landed(flight)
    holdSent(block, 1)
    sentHolds.add(held)
    if (!redraw) typedInRow(block, sentText, change)
    editTrail('typing sent', () => ({ block, ...change, sentLength: sentText.length, newLength: text.length, redraw, shown: blockElement(block) ? domText(blockElement(block)!) : null }))
    let sent: Promise<FastDocViewEditResult>
    try {
      sent = editHere({ action: 'text', block, ...change, continuesUndoStep: continuesUndoStep && !redraw },
        redraw ? undefined : { text, origin: fastDocument.origin, takeBack: takeBackTyping(sentText.slice(change.offset, change.offset + change.length)) }, { ownTyping: true, isInRow: redraw, opens, beforeEdit: turn?.beforeEdit })
    } catch (error) {
      sent = Promise.reject(error)
    }
    if (turn) void sent.catch(() => {}).then(turn.over)
    sent.then(() => { landed(); releaseSent(held) }, (error) => {
      landed()
      releaseSent(held)
      drawnEditFailed(error, lettersOf(change))
    }).catch((error) => console.error('[FastDocView] after a typed edit was saved, releasing its row failed', { block, error }))
  }

  /**
   * Another view changed the paragraph typed in, and the typing is not sent: it becomes an edit that waits its turn like any other, its
   * place moved with that change. Told only that the paragraph changed: it goes in when the paragraph's text is still what was typed on,
   * else it is refused and told. The row keeps its drawing till then, and the keys typed meanwhile go after it. The edit and the places that
   * wait are returned.
   */
  function handOverTyping(): { waited: WaitingRange; action: FastDocViewEditAction } {
    const { block, sentText, text, opens } = caretState.typing!
    const change = typedChange(caretState.typing!)
    const at: [Place, Place] = [{ block, offset: change.offset, places: change.placesBefore }, { block, offset: change.offset + change.length, places: change.endPlacesBefore }]
    // (a click since the last key put the caret elsewhere)
    const drawnCaret = selectionPlaces()?.[1], isCaretHere = caretState.typedCaret?.block === block && (!drawnCaret || samePlace(drawnCaret, caretState.typedCaret))
    const typedAt = isCaretHere ? caretMoves() : caretMoves() - 1
    const waited: WaitingRange = { places: at, composed: change.text, typedAt }, held = { block }
    caretState.typing = null
    caretState.typedCaret = null
    const flight = sentInFlight.send(block, text, sentText)
    flight.unknown = true
    holdSent(block, 1)
    sentHolds.add(held)
    waiting.add(waited)
    run(async () => {
      try {
        if (at[0].isLost && await session.paragraphText(at[0].block) !== sentText) throw new RefusedAsChanged()
        const [start, end] = at, { block, offset } = start
        waited.composed = undefined
        if (change.length || change.text) await editHere({ action: 'text', block, offset, length: end.offset - offset, text: change.text, ...sidesOfRange(start, end), ...(change.ofSelection && { ofSelection: true, ...(change.pointIsStart && { pointIsStart: true }) }) }, undefined, { isInRow: true, moves: typedAt })
        return isCaretHere ? { block: at[0].block, offset: at[0].offset + change.text.length } : null
      } finally {
        waiting.delete(waited)
        sentInFlight.landed(flight)
        releaseSent(held)
      }
    }, false, undefined, opens)
    return { waited, action: { action: 'text', block, ...change } }
  }

  /** The drawing from the file that a failed edit asked for, while it runs. */
  let drawingAgain: Promise<void> | null = null
  function drawAgain(): void {
    drawingAgain ??= session.reloadAll().catch((caught) => {
      console.error('[FastDocView] drawing the document again failed', caught)
      fastDocument.drawingAgainFailed(caught, drawAgain)
    }).finally(() => { drawingAgain = null })
  }

  /** What a change of text not made is counted as when the user is told: its letters, a deletion as one. */
  const lettersOf = ({ text }: FastDocViewTextChange) => text.length || 1
  /** Typing over `was`. */
  const takeBackTyping = (was: string): TakeBack => (action) => {
    if (action.action !== 'text') return false
    fastDocument.takeBackDrawn(action.block, action.block, action.block, { textChanges: [textChangeBack(action, was)] })
    return true
  }
  /** Typing whose place in its paragraph is not known any more: what was typed there after it is refused as well, and told; that in other paragraphs is made. */
  const takeBackLost: TakeBack = (action) => {
    if (action.action !== 'text') return false
    fastDocument.takeBackDrawn(action.block, action.block, action.block, {})
    return true
  }
  /** A delete over paragraphs, or a letter typed over them: `from` and `to` what it took of the first and the last. */
  const takeBackDelete = (from: string, to: string): TakeBack => (action) => {
    if (action.action !== 'replace') return false
    const { block, offset, endBlock, lines, placesBefore, endPlacesBefore } = action
    fastDocument.takeBackDrawn(block, endBlock, block, { replaced: { offset, endBlock: block, endOffset: offset + lines[0]!.length, lines: [from, ...Array<string>(endBlock - block - 1).fill(''), to],
      placesBefore, endPlacesBefore: lines[0] ? undefined : placesBefore, things: endPlacesBefore } })
    return true
  }
  const takeBackSplit: TakeBack = (action) => {
    if (action.action !== 'split') return false
    const { block, offset, placesBefore } = action
    fastDocument.takeBackDrawn(block, block, block + 1, { replaced: { offset, endBlock: block + 1, endOffset: 0, lines: [''], placesBefore } })
    return true
  }
  /** A join there: what was typed there since goes where the caret was, the second paragraph's start, or before a Delete (`next`: that paragraph's first letter) the first one's end. */
  const takeBackJoin = ({ offset, places }: Place, next: string, between: number): TakeBack => ({ action, block }: FastDocViewEditAction & { block?: number }) => {
    if (action !== 'join' || block === undefined) return false
    // (with markup between the two, where the second one's text went is not told by one change: what was typed there is refused and told, the rest is made)
    fastDocument.takeBackDrawn(block, block + 1 + between, block + between, between > 0 ? {} : { replaced: { offset, endBlock: block, endOffset: offset + next.length, lines: ['', next], placesBefore: places, endPlacesBefore: next ? undefined : places } })
    return true
  }

  /** A drawn edit failed: the page shows what the file does not hold; drawn from the file again. `count`: what it is counted as, when it was not made because of one before it. */
  function drawnEditFailed(error: unknown, count = 1): void {
    // after a failed one the owner skips the rest until the page is drawn from the file: that runs, or it failed and is tried again
    if (error instanceof FastDocViewEditSkipped) {
      noteKeyLost(false, count)
      return drawAgain()
    }
    if (error instanceof FastDocViewDrawnEditTakenBack) {
      caretState.isHeldOff = true
      console[isRefusal(error.cause) ? 'warn' : 'error']('[FastDocView] an edit could not be saved', error.cause)
      showToast(failureText(error.cause, t), { variant: 'error', duration: 6000 })
      return
    }
    noteRefused()      // the keys that wait behind it were typed in what it drew
    console[isRefusal(error) ? 'warn' : 'error']('[FastDocView] an edit could not be saved', error)
    if (caretState.typing && caretState.typing.text !== caretState.typing.sentText) noteKeyLost(false, lettersOf(typedChange(caretState.typing)))
    caretState.typing = null
    typedRootDirty()
    sentInFlight.allUnknown()        // drawn from the file again: the flights still out land later (and go then)
    caretState.lastTyping = null
    showToast(failureText(error, t), { variant: 'error', duration: 6000 })
    drawAgain()
  }
  const sendTypingSoon = useDebounceFn(() => sendTyping(), 100, { maxWait: 500 })

  /** A paragraph's text as this page knows it: the typing in flight for it, else the session's (a flight unknown: not known). */
  function textKnownHere(block: number): string | undefined {
    const flight = sentInFlight.stateOf(block)
    return flight === 'unknown' ? undefined : flight ?? session.knownText(block)
  }

  function drawnTextKnown(block: number): string | null {
    if (caretState.typing?.block === block) return caretState.typing.sentText
    if (!isTextKind(kindAt(block))) return null
    const element = blockElement(block)
    return drawnTextMatch(sentInFlight.stateOf(block), session.knownText(block), element ? domText(element) : null)
  }

  /** The same for a paragraph alone: what the page splits, joins or cuts in its own drawing (never a table). */
  const drawnParagraphText = (block: number) => kindAt(block) === 'paragraph' ? drawnTextKnown(block) : null

  /**
   * The caret the page's own typing left, when that paragraph's drawing no longer shows the typing (buffered, or sent and
   * not in the service yet): a relayout drew it from the copy meanwhile. Null when the drawing shows it (or none is out).
   */
  function lostTypingCaret(): Place | null {
    // an IME composing: its text is in the drawing only
    if (!caretState.typedCaret || caretState.compositionStart) return null
    const block = caretState.typedCaret.block
    const truth = caretState.typing?.block === block ? caretState.typing.text : sentInFlight.stateOf(block)
    if (truth === undefined || truth === 'unknown') return null
    const element = blockElement(block)
    if (!element) return null
    // O(1) per key: the drawing is read (O(paragraph)) only when the row is not the one typed into, or nodes in it were
    // replaced since (a redraw, a relayout - never the browser's own typing into a text node)
    if (element === typedRoot && truth === typedTruth && !redrawnRoots.has(element)) return null
    if (domText(element) === truth) {
      typedRoot = element
      typedTruth = truth
      redrawnRoots.delete(element)
      return null
    }
    return { block, offset: Math.min(caretState.typedCaret.offset, truth.length) }
  }
  /**
   * The text root the page's typing went into last and the typed text it was known to show (`typedTruth`), and the roots
   * whose nodes were replaced since (a redraw). The fast path holds only while all three agree: the truth changing other
   * than by the page's own typing (an undo, a model edit, another view: `typedRootDirty`) or the row's nodes replaced
   * makes the next check read the drawing again.
   */
  let typedRoot: Element | null = null
  let typedTruth: string | null = null
  const typedRootDirty = () => { typedRoot = null; typedTruth = null }

  /** The browser draws typing in `root`: FastDocViewBlock draws it again from its HTML only once nothing of the typing is held here. */
  function browserTypesIn(root: Element | null): void {
    if (root) rootTypedInto(root, () => {
      const row = root.closest<HTMLElement>(BLOCK_ROW)      // its number now: blocks put in above move it
      return !!row && isBlockHeld(rowBlock(row))
    }, () => { if (root === caretState.composedRoot) compositionDropped() })
  }

  /** The selection's ends stand in two rows (isOverRows): the browser's own edit of it would take the page's parts between them. */
  function isSelectionOverRows(): boolean {
    const selection = hostWindow.getSelection()
    return !!selection && !selection.isCollapsed && isOverRows(selection.getRangeAt(0))
  }

  function typeInPage(type: string, text: string, start: Place | null, end: Place | null): boolean {
    viaModel.refusedBecause = 'other'
    const refuse = (why: string) => { viaModel.refusedBecause = why; return false }
    if (pendingInputs() > 0 || readsToAsk() > 0) return refuse('pending')
    if (caretState.virtual || !start || !end) return refuse('no place')
    if (start.within !== undefined || end.within !== undefined) return refuse('inside a drawn part')
    if (start.block !== end.block) return refuse('several blocks')
    if (isSelectionOverRows()) return refuse('over a page edge')
    // the drawing lost typing still buffered or in flight (a relayout drew the copy): never typed on - the model path
    // sends the typing first and types this key at the typing's caret
    if (lostTypingCaret()) {
      editTrail('lost typing', () => {
        const block = caretState.typedCaret?.block
        const page = caretState.lastTypedInto?.closest<HTMLElement>('.paged-page')
        return { block, typedInto: caretState.lastTypedInto && domText(caretState.lastTypedInto), connected: caretState.lastTypedInto?.isConnected ?? null, retiring: page?.dataset.retiring ?? null,
          copies: [...host.value?.querySelectorAll<HTMLElement>(`.paged-block[data-block="${block}"]`) ?? []].map((copy) => domText(copy)) }
      })
      return refuse('lost typing')
    }
    const kind: TypingKind | null =
      type === 'insertText' ? 'insert'
        : type === 'deleteContentBackward' || type === 'deleteContentForward' || type === 'deleteWordBackward' || type === 'deleteWordForward' || type === 'deleteByCut' ? 'delete'
          : null
    if (!kind || /[\r\n]/.test(text)) return refuse('not typing')
    // a caret right after a note's reference mark: the model types before the mark, the browser would type after it -
    // the model's edit (drawn from the file after it), so the page never shows the text on the other side
    const selection = hostWindow.getSelection()
    const anchor = selection?.anchorNode
    const anchorRoot = anchor && (anchor.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor.parentElement)?.closest(`[${FAST_DOC_VIEW_TEXT_ROOT_ATTRIBUTE}]`)
    // (an empty paragraph has no text on either side of a drawn part - a new paragraph's placeholder: typed in the page)
    if (kind === 'insert' && anchor && anchorRoot && afterEmptyDrawnPart(anchorRoot, anchor, selection!.anchorOffset)
        && domText(anchorRoot) !== '') return refuse('after a mark')
    // right after a field the text takes the field's look, as any character's before the caret (LibreOffice ndtxt.cxx SwTextNode::Update: an attribute ending there grows over the text); the browser's is that of the text after it
    if (kind === 'insert' && anchor && anchorRoot && drawnCharacterBeside(anchorRoot, anchor, selection!.anchorOffset, false)
        && domText(anchorRoot)[start.offset - 1] === FIELD_CHARACTER) return refuse('after a field')
    // at a link's edge the model types beside the link, the browser into it
    if (kind === 'insert' && anchor && anchorRoot && meetsLinkEdge(anchorRoot, anchor, selection!.anchorOffset, start.offset, end.offset)) return refuse('at a link')
    // after the break that ends the paragraph the text takes that break's run, where the line has another height too (the line goes there below)
    const isOnMarks = kind === 'insert' && !!anchorRoot && isOnMarksLine(anchorRoot, end.offset)
    if (isOnMarks && start.offset !== end.offset) return refuse('a selection to the last line')
    // behind a picture or the like, or over one, the model makes it
    const isBehindThings = kind === 'insert' && start.offset === end.offset ? !!start.places : !!start.places && !(anchorRoot && start.places === placesAt(anchorRoot, start.offset, textKnownHere(start.block) ?? domText(anchorRoot)))
    if (isBehindThings || (start.offset !== end.offset && (end.places || (start.places === 0)))) return refuse('beside a drawn part')
    // a delete with a thing at either end: the file says what goes and what stays, one that draws nothing too
    if (kind === 'delete' && (start.places !== undefined || end.places !== undefined)) return refuse('beside a drawn part')
    const block = start.block
    const sentText = drawnTextKnown(block)
    if (sentText === null) return refuse(caretState.typing?.block === block ? 'typing' : !isTextKind(kindAt(block)) ? `not a paragraph (${kindAt(block) ?? 'unknown'})`
      : sentInFlight.stateOf(block) === 'unknown' ? 'flight unknown' : !blockElement(block) ? 'not drawn' : 'drawing differs')
    const shown = caretState.typing?.block === block ? caretState.typing.text : sentText
    // a cell's paragraph is its own line: nothing typed over its edge, nor emptied, by the browser
    if (crossesCellParagraph(shown.slice(start.offset, end.offset))) return refuse('over cells')
    const line = lineAround(shown, start.offset)
    if (kind === 'delete' && (end.offset === start.offset || line.end - line.start - (end.offset - start.offset) <= 0)) return false
    // the break that ends the paragraph, its line drawn apart: that line would go on making the one before as high as itself
    if (kind === 'delete' && end.offset === shown.length && shown[end.offset - 1] === '\n' && anchorRoot?.getElementsByClassName(MARK_LINE_CLASS).length) return refuse('the last break')
    // the last letter of the line after the paragraph's last break: the empty line left there is the file's to draw (WordLastLineHtml), as an emptied paragraph's is
    if (kind === 'delete' && end.offset === line.end && shown[start.offset - 1] === '\n') return refuse('empties the last line')
    if (isOnMarks && !moveIntoBreaksRun(anchorRoot!)) return refuse('after a link that ends with a break')
    const backward = type === 'deleteContentBackward' || type === 'deleteWordBackward'
    const from = backward ? end.offset : start.offset
    // over a selection: a step of its own (coreCommands.ts BaseMoveToCommand.runCoreEditorCommand: making one pushes a stack element)
    const isOver = start.offset !== end.offset && !hostWindow.getSelection()?.isCollapsed
    const continues = !isOver && !!caretState.lastTyping && caretState.lastTyping.block === block && caretState.lastTyping.kind === kind && caretState.lastTyping.caret === from
      && (kind === 'delete' || start.offset === end.offset) && !(kind === 'insert' && caretState.lastTyping.endsWithSpace && !/^\s/.test(text))
    if (caretState.typing && (caretState.typing.block !== block || !continues || (caretState.typing.over && kind === 'delete'))) sendTyping()      // (a Backspace on takes letters before `over`)
    if (!caretState.typing) {
      const known = drawnTextKnown(block) ?? sentText
      caretState.typing = { block, sentText: known, text: known, kind, continuesUndoStep: continues, opens: opensOf(null), ...(kind === 'insert' && { sides: sidesOfRange(start, end) }), ...(isOver && { over: { offset: start.offset, length: end.offset - start.offset, ...(start.isPoint && { pointIsStart: true as const }) } }) }
      canUndo.value = true
      canRedo.value = false
    }
    // the key applied to the typed text now (the browser draws it; the text sent is this one)
    const typed = caretState.typing
    typed.text = typed.text.slice(0, start.offset) + (kind === 'insert' ? text : '') + typed.text.slice(end.offset)
    // (a cut is a step closed on both sides: cursorDeleteOperations.ts DeleteOperations.cut)
    caretState.lastTyping = type === 'deleteByCut' ? null : { block, kind, caret: start.offset, endsWithSpace: kind === 'insert' && /\s$/.test(text) }
    // where this key leaves the caret in the typed text (the model's caret while the typing is the paragraph's truth)
    caretState.typedCaret = kind === 'insert' ? { block, offset: start.offset + text.length } : { block, offset: Math.min(start.offset, end.offset), places: start.places }
    caretState.typing.caret = caretState.typedCaret.offset
    // the drawing shows this typing once the browser draws the key: the fast path's truth moves with it
    const typedInto = blockElement(block)
    caretState.lastTypedInto = typedInto
    caretState.lastTypedBlock = block
    browserTypesIn(typedInto)
    if (typedInto === typedRoot && typedTruth !== null) typedTruth = typed.text
    else { typedRoot = typedInto; typedTruth = null }
    caretState.modelCaret = null      // typed where the page's caret is: that is the caret now
    selectionMade.value = null
    editTrail('key in page', () => ({ type, text, block, from: start.offset, to: end.offset, sent: typed.sentText, typed: typed.text }))
    return true
  }

  return { sentTyping, sentHolds, holdSent, releaseSent, sentInFlight, typedChange, sendTyping, handOverTyping, takeBackTyping, takeBackLost, takeBackDelete, takeBackSplit,
    takeBackJoin, drawnEditFailed, sendTypingSoon, textKnownHere, drawnTextKnown, drawnParagraphText, lostTypingCaret, typedRootDirty, browserTypesIn, isSelectionOverRows,
    typeInPage }
}
