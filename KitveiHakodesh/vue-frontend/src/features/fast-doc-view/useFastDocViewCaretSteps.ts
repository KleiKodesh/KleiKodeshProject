/** The caret moved by a character or a word where the browser would go wrong: over a page's edge, into a table and out of it, over what is drawn only. By the rows as they are drawn. */
import { PARAGRAPH_SELECTOR } from '@fast-doc-view-paged'
import { isHiddenParagraph } from './fastDocViewHiddenParagraphs'
import type { Place } from './fastDocViewCaretState'
import { rowBlock, BLOCK_ROW, rowTextRoot } from './fastDocViewEditableParts'
import { domPositionBeside, paragraphWithLocked, drawnCharacterBeside, domOffset, domText, placeOverThing, crossesCellParagraph, placeOverUndrawn, stepOverBreak } from '@/features/notebooks/notebookDomText'
import { ALL_PLACES, elementOfNode } from './fastDocViewEditorParts'
import { stepOverTableEdge } from './fastDocViewNestedTableEdge'
import { editTrail } from './editTrail'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewCaretStepsFunctions {
  kindDrawn: (block: number) => string | undefined
  shownRoot: ({ block, offset, places }: Place, from?: HTMLElement | null) => HTMLElement | null
  isRtlAt: (root: Element, node: Node) => boolean
  caretRoot: () => HTMLElement | null
  placeCaretFrom: (root: HTMLElement, { offset, places }: Place, extend: boolean) => void
  stepTo: (place: () => Place | null, extend: boolean) => true
  lockedAtCaret: () => Element | null
  caretStepHere: (direction: "left" | "right", extend: boolean) => boolean
  wordMoveHere: (direction: "left" | "right", extend: boolean) => boolean
}

export function useFastDocViewCaretSteps({
  options, host, hostWindow, caretState, kindAt, blockElement, placeOf, endOfDrawn, nextParagraph, previousParagraph, textKnownHere, revealCaretLine, bringIn,
  placeCaret, landWhenDrawn, cellMoveHere, wordStep,
}: Pick<EditorFunctions,
  'options' | 'host' | 'hostWindow' | 'caretState' | 'kindAt' | 'blockElement' | 'placeOf' | 'endOfDrawn' | 'nextParagraph' | 'previousParagraph' |
  'textKnownHere' | 'revealCaretLine' | 'bringIn' | 'placeCaret' | 'landWhenDrawn' | 'cellMoveHere' | 'wordStep'>) {
  /**
   * The kind of a block that is drawn, also when its reading is not kept any more. A paragraph hidden whole (text and mark) is drawn without one: 'other', the caret goes over it, as LibreOffice's, which finds no place of it in the
   * frame (redlnitr.cxx CheckParaRedlineMerge, txtfrm.cxx SwTextFrame::IsHiddenNow).
   */
  function kindDrawn(block: number): string | undefined {
    const kind = kindAt(block), drawn = blockElement(block)
    if (isHiddenParagraph(kind, drawn)) return 'other'
    if (kind !== undefined) return kind
    return drawn ? drawn.querySelector('td') ? 'table' : drawn.querySelector(PARAGRAPH_SELECTOR) ? 'paragraph' : 'other' : undefined
  }
  /** The drawing of `place` to put the caret in: the one that shows it (`from`: the copy the caret is in, when it does). */
  function shownRoot({ block, offset, places }: Place, from: HTMLElement | null = null): HTMLElement | null {
    const own = from && rowBlock(from.closest<HTMLElement>(BLOCK_ROW)!) === block ? from : null
    const at = own && domPositionBeside(own, offset, places ?? 0)
    if (at && (options.isShownAt?.(at.node, at.offset) ?? true)) return own
    const copy = options.copyShowing?.(block, offset)
    return copy === undefined ? blockElement(block) : copy
  }

  /** The direction of `node`'s own paragraph (its dir: the text root around it has the section's), as the browser moves the caret in it. */
  function isRtlAt(root: Element, node: Node): boolean {
    const paragraph = elementOfNode(node)?.closest(PARAGRAPH_SELECTOR)
    return hostWindow.getComputedStyle(paragraph && root.contains(paragraph) ? paragraph : root).direction === 'rtl'
  }

  /** The drawn caret's paragraph when a box or the like stands in it, where the browser's Home and End go wrong (moveToLineEnd). */
  function lockedAtCaret(): Element | null {
    const root = caretRoot()
    return root && paragraphWithLocked(root, hostWindow.getSelection()!.focusNode!)
  }
  /** The text root of the block the drawn caret (a selection's moving end) is in. */
  function caretRoot(): HTMLElement | null {
    const node = hostWindow.getSelection()?.focusNode
    const row = node && host.value?.contains(node) ? elementOfNode(node)?.closest<HTMLElement>(BLOCK_ROW) : null
    const root = row && rowTextRoot(row)
    return root?.contains(node!) ? root : null
  }
  /** Whether a page or column break, or a field, is right beside the drawn caret (no walk over the block's text). */
  function isDrawnCharacterAtCaret(forward: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    return !!root && drawnCharacterBeside(root, selection!.focusNode!, selection!.focusOffset, forward)
  }

  /** A character step the browser gets wrong, made as the model's (VS Code cursorMoveOperations.ts). False: the browser's move. */
  const caretStepHere = (direction: 'left' | 'right', extend: boolean) => (extend && (!!cellMoveHere(direction) || stepToTable(direction))) || edgeStepHere(direction, extend) || drawnCharacterStepHere(direction, extend) || (!extend && tableEdgeStepHere(direction))

  /** A step over the edge of a table that stands in a cell: to the text beside it, where the browser stops beside the table first. */
  function tableEdgeStepHere(direction: 'left' | 'right'): boolean {
    const selection = hostWindow.getSelection(), root = caretRoot()
    if (!root || !selection?.focusNode || !selection.isCollapsed) return false
    const forward = (direction === 'right') !== isRtlAt(root, selection.focusNode), to = stepOverTableEdge(root, selection.focusNode, selection.focusOffset, forward)
    if (!to) return false
    if (!to.paragraph) return stepBeside(rowBlock(root.closest<HTMLElement>(BLOCK_ROW)!), forward, false)
    placeCaret(to.paragraph, to.isEnd ? domText(to.paragraph).length : 0, to.isEnd ? ALL_PLACES : 0)
    revealCaretLine()
    return true
  }

  /** A selection from outside a table stepping into it: the browser stops beside the table first, at a place that is none of the text. (Then over it: putBeyondTables.) */
  function stepToTable(direction: 'left' | 'right'): boolean {
    const selection = hostWindow.getSelection(), root = caretRoot()
    if (!root || !selection?.focusNode || root.querySelector('td')) return false
    const forward = (direction === 'right') !== isRtlAt(root, selection.focusNode), block = rowBlock(root.closest<HTMLElement>(BLOCK_ROW)!)
    const beside = forward ? nextParagraph(block) : previousParagraph(block)
    if (beside < 0 || kindDrawn(beside) !== 'table' || domOffset(root, selection.focusNode, selection.focusOffset) !== (forward ? domText(root).length : 0)) return false
    return stepBeside(block, forward, true)
  }

  /** Puts the caret at `offset` of `root`; `extend`: the selection's moving end alone. */
  function placeCaretFrom(root: HTMLElement, { offset, places }: Place, extend: boolean): void {
    const selection = hostWindow.getSelection()!
    const [anchorNode, anchorOffset] = [selection.anchorNode, selection.anchorOffset]
    placeCaret(root, offset, places)
    if (extend && anchorNode?.isConnected) selection.setBaseAndExtent(anchorNode, anchorOffset, selection.focusNode!, selection.focusOffset)
  }

  /** A break alone in its paragraph: the place after it has no line on a page, a step goes over it. */
  const isBreakAlone = (block: Element) => block.classList.contains('paged-break-only')
  /**
   * Left / Right in the Pages view where the text goes on in another block or on another page: a page holds the blocks after
   * its end too, hidden, and the browser's caret goes from the page's first line into those, the end of a later paragraph.
   */
  function edgeStepHere(direction: 'left' | 'right', extend: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    const node = selection?.focusNode
    if (!selection || !node || !root?.matches('.paged-block') || (!extend && !selection.isCollapsed)) return false
    const forward = (direction === 'right') !== isRtlAt(root, node)
    if (node.nodeType === Node.TEXT_NODE && (forward ? selection.focusOffset < (node as Text).data.length : selection.focusOffset > 0)) return false
    const block = rowBlock(root)
    if (kindDrawn(block) === 'other') return false
    const offset = domOffset(root, node, selection.focusOffset), text = domText(root)
    // (over a picture or the like at the paragraph's end or start first)
    if (placeOverThing(root, node, selection.focusOffset, forward)) return false
    if (forward ? offset < text.length && !isBreakAlone(root) : offset > 0) {
      // over a cell's edge to a row another page shows
      const to = { block, offset: offset + (forward ? 1 : -1) }
      if (!crossesCellParagraph(text.charAt(Math.min(offset, to.offset))) || shownRoot(to, root) === root) return false
      return stepTo(() => to, extend)
    }
    return stepBeside(block, forward, extend)
  }
  /** The caret into the text before or after `block`: its end or start. False: there is none. */
  function stepBeside(block: number, forward: boolean, extend: boolean): boolean {
    let beside = forward ? nextParagraph(block) : previousParagraph(block)
    if (beside === block || beside < 0) return false
    return stepTo(() => {
      while (kindDrawn(beside) === 'other') {
        const past = forward ? nextParagraph(beside) : previousParagraph(beside)
        if (past < 0 || past === beside) return null
        beside = past
      }
      const drawn = beside < 0 ? null : blockElement(beside)
      return drawn && (forward || isBreakAlone(drawn) ? { block: beside, offset: 0 } : endOfDrawn(beside, drawn))
    }, extend)
  }
  /** The caret (`extend`: the selection's moving end) to `place`, now or once its line is drawn. */
  function stepTo(place: () => Place | null, extend: boolean): true {
    const from = caretRoot()
    const land = () => {
      const wanted = place()
      // (after a break alone in its paragraph no page has a line)
      const to = wanted && blockElement(wanted.block)?.classList.contains('paged-break-only') ? { block: wanted.block, offset: 0 } : wanted
      const root = to && shownRoot(to, from?.isConnected ? from : null)
      if (!to || !root) return null
      placeCaretFrom(root, to, extend)
      // always: the caret may have been scrolled away since the last key (VS Code reveals after every move: wordOperations.ts
      // MoveWordCommand.runEditorCommand revealPosition, coreCommands.ts CursorMoveImpl revealAllCursors)
      revealCaretLine()
      return to
    }
    landWhenDrawn(land, (frame) => { const to = place(); if (frame === 0 && to) bringIn(to.block, to.offset) }, extend)
    return true
  }

  /**
   * Left / Right over a page or column break, a field, a picture or the like: one character of the text (LibreOffice's CH_TXTATR; VS Code cursorMoveOperations.ts leftPosition /
   * rightPosition), where the browser's caret first stops at a second place with the same offset. False: the browser's move.
   */
  function drawnCharacterStepHere(direction: 'left' | 'right', extend: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    if (!selection?.focusNode || !root || (!extend && !selection.isCollapsed)) return false
    const forward = (direction === 'right') !== isRtlAt(root, selection.focusNode)
    const block = rowBlock(root.closest<HTMLElement>(BLOCK_ROW)!), over = placeOverThing(root, selection.focusNode, selection.focusOffset, forward)
    if (over) return stepTo(() => ({ block, ...over }), extend)
    const beyond = placeOverUndrawn(root, selection.focusNode, selection.focusOffset, forward)
    if (beyond) selection.setBaseAndExtent(extend ? selection.anchorNode! : beyond.node, extend ? selection.anchorOffset : beyond.offset, beyond.node, beyond.offset)
    if (!isDrawnCharacterAtCaret(forward)) return false
    const offset = stepOverBreak(root, domOffset(root, selection.focusNode, selection.focusOffset), forward)
    // (only hidden breaks to the paragraph's edge: on into the text beside)
    if (offset === null) return stepBeside(block, forward, extend) || stepTo(() => forward ? endOfDrawn(block, root) : { block, offset: 0 }, extend)
    return stepTo(() => ({ block, offset }), extend)
  }

  /**
   * A word move now (nothing queued) from the drawn caret or the selection's moving end (VS Code wordOperations.ts
   * MoveWordCommand: from the position, also with something selected; `extend` moves the position alone). Its own word ends on every platform (the browser's Ctrl+Right goes over the space on
   * Windows: Chromium's editing_behavior.h ShouldSkipSpaceWhenMovingRight). False when the browser's move is kept.
   */
  function wordMoveHere(direction: 'left' | 'right', extend: boolean): boolean {
    const selection = hostWindow.getSelection()
    const root = caretRoot()
    const at = root && placeOf(selection!.focusNode!, selection!.focusOffset)
    if (!at) return false
    // the drawn caret's text is the model's here (typing drawn and buffered included)
    // (a paragraph not read yet: as it is drawn)
    const drawnText = (block: number) => { const drawn = kindDrawn(block) === 'paragraph' ? blockElement(block) : null; return drawn ? domText(drawn) : undefined }
    const textOf = (block: number) => caretState.typing?.block === block ? caretState.typing.text : textKnownHere(block) ?? drawnText(block)
    const forward = (direction === 'right') !== isRtlAt(root, selection!.focusNode!)
    if (extend && cellMoveHere(forward ? 'wordRight' : 'wordLeft')) return true
    const from = forward && root.classList.contains('paged-break-only') ? { block: at.block, offset: domText(root).length } : at
    const place = wordStep(from, forward, textOf)
    // the text beside not known here: never the browser's move over a page's edge (edgeStepHere)
    if (!place) return edgeStepHere(direction, extend)
    if (!blockElement(place.block) && !options.copyShowing) return false
    editTrail('word move', () => ({ from, to: place }))
    if (!extend) caretState.isUsersSelection = false      // (put by the text)
    return stepTo(() => place, extend)      // at once (VS Code: setCursorStates, then reveal)
  }

  return { kindDrawn, shownRoot, isRtlAt, lockedAtCaret, caretRoot, isDrawnCharacterAtCaret, caretStepHere, placeCaretFrom, stepTo, wordMoveHere }
}
