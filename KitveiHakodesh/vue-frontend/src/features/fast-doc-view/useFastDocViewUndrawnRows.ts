/** Rows that still show their paragraph as it was before an edit: which they are, till they are drawn from the file, so that a click in one is read in the text it shows. */
import type { Place } from './fastDocViewCaretState'
import { domText, alignDrawing, sameCellParagraph } from '@/features/notebooks/notebookDomText'
import type { UndrawnRow } from './fastDocViewEditorParts'
import { type FastDocViewSplice, movedBlock, type FastDocViewTextChange, joinedTextChange, textChangeAt, spliceAfter } from './fastDocViewTextChange'
import { BLOCK_ROW, rowBlock, rowTextRoot } from './fastDocViewEditableParts'
import { placeMarksIn, placeMarksDrawn } from './fastDocViewPlaceMarks'
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { nextTick } from 'vue'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewUndrawnRowsFunctions {
  undrawnIn: (node: Node) => UndrawnRow | undefined
  typedInRow: (block: number, shown: string, change: FastDocViewTextChange) => void
  rowOf: (node: Node) => HTMLElement | null
  blockShownIn: (row: HTMLElement) => number
  notRenumbered: () => FastDocViewSplice[]
  inRows: (told: FastDocViewSplice, full: FastDocViewSplice) => (row: Element | null) => FastDocViewSplice
  rowsNotDrawnYet: (splice: FastDocViewSplice, comes: (row: Element | null) => FastDocViewSplice | null, isDrawn: boolean) => void
  drawnOffset: (place: Place, element: HTMLElement, text: string | undefined, tries: number) => number | null
}

export function useFastDocViewUndrawnRows({
  fastDocument, host, caretState, kindAt, blockElement, isDrawnAsFetched, htmlText, sentEdits, typedChange, textKnownHere, composedEdits,
}: Pick<EditorFunctions,
  'fastDocument' | 'host' | 'caretState' | 'kindAt' | 'blockElement' | 'isDrawnAsFetched' | 'htmlText' | 'sentEdits' | 'typedChange' | 'textKnownHere' | 'composedEdits'>) {
  /**
   * Where `place`, counted in the file's `text`, is in the drawing `element`; null: that is not the file's drawing yet. With text the
   * file's does not count, or the other way (a link, a field), the two never read the same: they are lined up once it is.
   */
  function drawnOffset(place: Place, element: HTMLElement, text: string | undefined, tries: number): number | null {
    const drawn = domText(element)
    if (text === undefined || drawn === text) {
      const undrawn = undrawnIn(element)
      return undrawn && lacksMarks(undrawn) ? null : place.offset
    }
    const isTable = kindAt(place.block) === 'table'
    if (!(isTable && tries === 59) && !(tries % 5 === 4 && isDrawnAsFetched(place.block, drawn))) return null
    const aligned = alignDrawing(element, text)
    return aligned.drawnAt(place.offset) ?? (isTable ? sameCellParagraph(text, drawn, place.offset) : null) ?? aligned.nearestBefore(place.offset)
  }

  let undrawnRows: UndrawnRow[] = []
  /** The edit being told: the rows and what waits have the numbers from before it, what is known of the blocks the new ones. */
  let splicing: FastDocViewSplice | null = null
  /** The splices whose numbers the rows do not have yet (Vue draws them in the next tick). */
  let notRenumbered: FastDocViewSplice[] = []
  /** (told by its namespace: the rows of a window of their own are of another HTMLElement) */
  const isHtmlElement = (element: Element): element is HTMLElement => element.namespaceURI === 'http://www.w3.org/1999/xhtml'
  function rowOf(node: Node): HTMLElement | null {
    const row = (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)?.closest(BLOCK_ROW)
    return row && isHtmlElement(row) ? row : null
  }
  /** One object for a reading of `block` from the file, whatever number it has since (its notes' list); a new one when it is read again. */
  const readingOf = (block: number) => fastDocument.blockAt(splicing ? movedBlock(splicing, block) : block)?.notes
  /** Not let go (it is read anew when it is shown again), and not read again since, or read and its row not drawn from that yet (the Pages view draws later). */
  function undrawnNow({ block, reading, root, shown, marks }: UndrawnRow): boolean {
    const now = fastDocument.blockAt(splicing ? movedBlock(splicing, block) : block)
    if (!now || now.notes === reading) return !!now
    if (htmlText(now.html) === shown && placeMarksIn(now.html) === marks) return false
    // (the rows have their old numbers till the next tick; another row may be the one that shows it, `was` drawn again under its new number)
    const row = root.isConnected ? root : notRenumbered.length === 0 ? blockElement(block) : null
    return row ? domText(row) === shown && placeMarksDrawn(row) === marks : notRenumbered.length > 0
  }
  /** The browser typed in a row: drawn again with what was read before (another number: an Enter above), it is without that till it is read again. */
  function typedInRow(block: number, shown: string, change: FastDocViewTextChange): void {
    undrawnRows = undrawnRows.filter(undrawnNow)
    const root = blockElement(block)
    if (root && !undrawnRows.some((one) => one.block === block)) undrawnRows.push({ root, shown, marks: placeMarksDrawn(root), was: block, block, splices: [], reading: readingOf(block) })
    for (const one of undrawnRows) {
      if (one.block !== block) continue
      // typed on where it was typed: one change (`shown`: the text between the two)
      const typed = one.typed && joinedTextChange(one.typed, change, shown)
      if (typed) one.splices.pop()
      const told = one.typed = typed ?? change
      one.splices.push({ first: block, oldLast: block, newLast: block, textIn: () => [told] })
    }
  }
  const blockShownIn = (row: HTMLElement) => notRenumbered.reduce((at, before) => movedBlock(before, at), rowBlock(row))
  /** A picture or a note's mark was put in or taken out, or may have been, which a row that shows the paragraph's letters may not show yet. */
  function lacksMarks({ was, splices }: UndrawnRow): boolean {
    let block = was
    return splices.some((splice) => {
      const change = textChangeAt(splice, block)
      block = movedBlock(splice, block)
      if (change === null) return !!splice.isTextUnknown
      return change !== 'none' && change.some(({ things, text, length, placesBefore, endPlacesBefore }) => !!things || (!text && !length && endPlacesBefore !== undefined && (placesBefore ?? 0) !== endPlacesBefore))
    })
  }
  /** What the row `node` is in does not show yet; undefined: it shows its paragraph. */
  function undrawnIn(node: Node): UndrawnRow | undefined {
    const row = rowOf(node), root = row && rowTextRoot(row)
    if (!root || undrawnRows.length === 0) return undefined
    const block = blockShownIn(row), ofBlock = undrawnRows.filter((one) => one.block === block)
    if (ofBlock.length === 0) return undefined      // (before its text is read: a table's is long)
    const text = domText(root), marks = placeMarksDrawn(root)
    const known = ofBlock.filter((one) => one.shown === text && one.marks === marks && undrawnNow(one))
    // (read again, and this row drawn from that: over. Not asked once more by each question of the same key, which reads a table's HTML each time)
    if (!splicing && notRenumbered.length === 0) {
      const isReadAgain = ({ reading }: UndrawnRow) => { const now = readingOf(block); return now !== undefined && now !== reading }
      const over = new Set(ofBlock.filter((one) => isReadAgain(one) && (one.shown === text && one.marks === marks ? !known.includes(one) : one.root === root)))
      if (over.size > 0) undrawnRows = undrawnRows.filter((one) => !over.has(one))
    }
    const undrawn = known.find((one) => one.root === root) ?? known[0]
    // (the paragraph says that again: a letter typed and taken out, or typed after it was)
    if (!undrawn || (!lacksMarks(undrawn) && (caretState.typing?.block === block ? caretState.typing.text : textKnownHere(block)) === text)) return undefined
    undrawn.root = root
    return undrawn
  }
  /** Another view's edit as it comes to each row: they show edits of this view that the file does not have yet, a word the row it was composed in. */
  function inRows(told: FastDocViewSplice, full: FastDocViewSplice): (row: Element | null) => FastDocViewSplice {
    const shown = [...sentEdits].flatMap(({ action, isShown, isInRow, joinedAt, word }): { action: FastDocViewEditAction; joinedAt?: Place; row?: Element }[] => isShown || isInRow ? [{ action, joinedAt, row: word?.row }] : [])
    if (caretState.typing) shown.push({ action: { action: 'text', block: caretState.typing.block, ...typedChange(caretState.typing) } })
    shown.push(...composedEdits())
    const rows = new Set(shown.map(({ row }) => row)), known = new Map<Element | null, FastDocViewSplice>()
    return (row) => {
      const key = row && rows.has(row) ? row : null, before = known.get(key)
      if (before) return before
      const splice = shown.reduce((splice, one) => one.row && one.row !== key ? splice : spliceAfter(splice, one.action, one.joinedAt), told)
      const comes = splice.first === full.first && splice.oldLast === full.oldLast && splice.newLast === full.newLast ? splice : full
      known.set(key, comes)
      return comes
    }
  }
  /** `comes`: the edit as it comes to a row; null: that shows it already. `isDrawn`: the page drew the edit itself (drawLocally), its rows alone go by their new numbers. */
  function rowsNotDrawnYet(splice: FastDocViewSplice, comes: (row: Element | null) => FastDocViewSplice | null, isDrawn: boolean): void {
    splicing = splice
    noteUndrawnRows(splice, comes, isDrawn)
    splicing = null
  }
  function noteUndrawnRows(splice: FastDocViewSplice, comes: (row: Element | null) => FastDocViewSplice | null, isDrawn: boolean): void {
    undrawnRows = undrawnRows.filter((one) => undrawnNow(one) && !(isDrawn && one.block >= splice.first && one.block <= splice.oldLast))
    const changed = (block: number) => block >= splice.first && block <= splice.oldLast && textChangeAt(splice, block) !== 'none'
    if (!isDrawn) for (const row of host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []) {
      const block = blockShownIn(row), root = rowTextRoot(row)
      if (root && changed(block) && comes(row) && !undrawnIn(root)) undrawnRows.push({ root, shown: domText(root), marks: placeMarksDrawn(root), was: block, block, splices: [], reading: readingOf(block) })
    }
    for (const row of undrawnRows) {
      const come = comes(rowOf(row.root))
      if (!come) continue
      row.splices.push(come)
      row.typed = undefined
      row.block = movedBlock(splice, row.block)
    }
    if (splice.newLast === splice.oldLast) return
    notRenumbered.push(splice)
    void nextTick(() => { notRenumbered = [] })
  }

  return { undrawnRows: () => undrawnRows, notRenumbered: () => notRenumbered, rowOf, typedInRow, blockShownIn, undrawnIn, inRows, rowsNotDrawnYet, drawnOffset }
}
