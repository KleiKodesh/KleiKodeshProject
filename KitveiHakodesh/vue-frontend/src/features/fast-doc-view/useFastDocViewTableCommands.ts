/** What is done to a table: the next cell (Tab), a table put in, rows and columns added or taken out, cells split and merged. */
import { domPosition, domText, sameCellParagraph, CELL_MARK, domOffset, placesBehindAll } from '@/features/notebooks/notebookDomText'
import type { Place } from './fastDocViewCaretState'
import { RefusedEdit, RefusedAsChanged } from './fastDocViewEditing'
import type { FastDocViewTableCommand } from '@/webview-host/notebooksApi'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { samePlace, sideOf } from './fastDocViewPlaces'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewTableCommandsFunctions {
  stepCell: (given: readonly [Place, Place], back: boolean, fromModel: boolean) => Promise<Place | null>
}

export function useFastDocViewTableCommands({
  options, session, host, hostWindow, caretState, nextFrame, kindAt, blockElement, elementShowing, selectionPlaces, opensNow, checkEditable, placeInFile, isDrawnAsFetched,
  textAt, formatRefusal, rangeOf, pendingInputs, replay, revealCaretLine, bringIn, editHere, follow, caretPlace, selectionMade, commandRange, modelCaretFor, caretMoves,
  run, inTurn, captureFormatTarget, selectPlaces,
}: Pick<EditorFunctions,
  'options' | 'session' | 'host' | 'hostWindow' | 'caretState' | 'nextFrame' | 'kindAt' | 'blockElement' | 'elementShowing' | 'selectionPlaces' | 'opensNow' |
  'checkEditable' | 'placeInFile' | 'isDrawnAsFetched' | 'textAt' | 'formatRefusal' | 'rangeOf' | 'pendingInputs' | 'replay' | 'revealCaretLine' | 'bringIn' | 'editHere' |
  'follow' | 'caretPlace' | 'selectionMade' | 'commandRange' | 'modelCaretFor' | 'caretMoves' | 'run' | 'inTurn' | 'captureFormatTarget' | 'selectPlaces'>) {
  /** The cells of the (innermost) table `offset` of `root` is in, drawn order, and the cell's place among them. */
  function cellsAround(root: HTMLElement, offset: number): { cells: HTMLElement[]; index: number } | null {
    const node = domPosition(root, offset)?.node ?? [...root.querySelectorAll('td, th')].at(-1)
    const element = node && (node.nodeType === Node.ELEMENT_NODE ? node as Element : node.parentElement)
    const cell = element?.closest<HTMLElement>('td, th')
    const table = cell?.closest('table')
    if (!cell || !table) return null
    // the block's own rows (a page's repeated header rows are a table of their own), without the columns a row skips
    const cells = [...table.rows].flatMap((row) => [...row.cells] as HTMLElement[]).filter((one) => !one.classList.contains('grid-gap'))
    return { cells, index: cells.indexOf(cell) }
  }

  /**
   * Tab / Shift+Tab in a table (Word; LibreOffice edtwin.cxx:2798-2806 GoNextCell, trvltbl.cxx:39-113): the next / previous cell's
   * contents selected; Tab in the last cell adds a row like it below, the caret in its first cell. From several cells selected:
   * from their last (Tab) / first (Shift+Tab) one, and no row added (trvltbl.cxx GoNextCell: not with a selection).
   */
  async function stepCell([start, end]: readonly [Place, Place], back: boolean, fromModel: boolean): Promise<Place | null> {
    // (`at`: where the table is, whatever another view adds above it meanwhile)
    const [at] = follow({ block: start.block, offset: 0 })
    const text = await textAt(at)
    // the drawing first shows the file's text - or is the file's, with text more that the file's does not count (a link holding a field's code)
    let root = blockElement(at.block)
    for (let frame = 0; frame < 60 && !(root && domText(root) === text); frame++) {
      if (root && frame % 5 === 4 && isDrawnAsFetched(at.block, domText(root))) break
      await nextFrame()
      root = blockElement(at.block)
    }
    if (!root) return null
    const { block } = at
    const drawn = domText(root)
    const inDrawing = (place: Place): Place | null => {
      const offset = fromModel ? sameCellParagraph(text, drawn, place.offset) : place.offset
      return offset === null ? null : { block, offset }
    }
    const [from0, to0] = [inDrawing(start), inDrawing(end)]
    if (!from0 || !to0 || sameCellParagraph(drawn, text, to0.offset) === null) throw new RefusedEdit()
    start = from0
    end = to0
    const from = cellsAround(root, back ? start.offset : end.offset)
    if (!from || from.index < 0) return null
    const to = from.cells[from.index + (back ? -1 : 1)]
    if (!to) {
      if (back || drawn.slice(start.offset, end.offset).includes(CELL_MARK)) return null
      return editTable(start, end, 'insertRowBelow')
    }
    const starts = domOffset(root, to, 0), ends = domOffset(root, to, to.childNodes.length)
    const [first, last] = follow({ block, offset: starts }, { block, offset: ends, places: placesBehindAll(to, ends - starts) })      // (a picture last in the cell too)
    // Pages: the cell is on a page not drawn now (the table goes on there): brought in, by where the pages start
    for (let frame = 0; frame < 40 && options.copyShowing?.(last.block, last.offset) === null && host.value; frame++) {
      if (frame === 0) bringIn(first.block, first.offset)
      await nextFrame()
    }
    if (first.isLost || last.isLost || !selectPlaces(first, last)) return null
    caretState.lastCaret = last
    // the caret is here now, not where the typing left it: a page drawn again meanwhile gives this selection back
    caretState.typedCaret = null
    caretPlace.value = null
    selectionMade.value = [first, last]
    revealCaretLine()
    return null
  }

  async function editTable(start: Place, end: Place, command: FastDocViewTableCommand | { rows: number; columns: number }, fromModel = false): Promise<Place | null> {
    const [from] = follow(fromModel ? start : await placeInFile(start)), [to] = follow(fromModel ? end : await placeInFile(end))
    if (from.isLost || to.isLost) throw new RefusedAsChanged()
    const range = { block: from.block, offset: from.offset, endOffset: to.offset }
    const result = await editHere(typeof command === 'string' ? { action: 'table', ...range, command } : { action: 'splitCell', ...range, ...command })
    return result.caretBlock < 0 ? null : { block: result.caretBlock, offset: result.caretOffset ?? 0 }
  }

  /** `edit` at the selection as it is now, in its turn after the keys typed before it; refusals told as a format's. */
  function runTableEdit(edit: (start: Place, end: Place, fromModel: boolean) => Promise<Place | null>, refusedKey: 'refusedTable' | 'refusedInsertTable' = 'refusedTable'): void {
    const target = captureFormatTarget()
    if (!target) { showToast(t('fastDocView.formatBar.noSelection')); return }
    const moves = caretMoves(), acts = caretState.selectionActs
    const isBehind = !target.selected && (pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending)
    // (captureFormatTarget took the model's caret, an offset in the file's text, when it knew one)
    const capturedModel = isBehind && modelCaretFor(moves) !== null && samePlace(target.places![0], target.places![1])
    const captured = target.places && commandRange(target.places)
    inTurn(() => run(async () => {
      try {
        let places = captured ?? await rangeOf(target.selected)
        if (!places) return null
        let fromModel = capturedModel
        // keys were queued before the command: the caret or selection is what they left, not what was drawn at the click
        // (a selection or click made since is for what comes after the command)
        if (isBehind) {
          const isUntouched = caretState.selectionActs === acts
          const typedTo = modelCaretFor(moves) ?? (isUntouched ? modelCaretFor(caretMoves()) : null)
          const drawn = typedTo && kindAt(typedTo.block) === 'table' ? blockElement(typedTo.block) : null
          // a table drawn with text the file's does not count (a link): no key is typed there, the drawing's caret is the caret
          const isLonger = !!typedTo && !!drawn && domText(drawn) !== await session.paragraphText(typedTo.block) && isDrawnAsFetched(typedTo.block, domText(drawn))
          const shown = isUntouched ? selectionPlaces() : null
          if (typedTo && !isLonger) { places = [typedTo, typedTo]; fromModel = true }
          else if (shown) { places = commandRange(shown); fromModel = false }
        }
        follow(places[0])
        follow(places[1])
        return await edit(places[0], places[1], fromModel)
      } catch (error) {
        const refusal = formatRefusal(error, refusedKey)
        if (!refusal) throw error
        showToast(refusal, { variant: 'error', duration: 6000 })
        return null
      }
    }, false, { places: captured, selected: target.selected, isLoose: isBehind }, target.opens ?? opensNow()), false, undefined, { places: captured, selected: target.selected, isLoose: isBehind })
    host.value?.focus({ preventScroll: true })
  }

  /** Insert > Table: `rows` x `columns` empty cells at the caret (a selection's end, which stays), the caret in the first. */
  function insertTable(rows: number, columns: number): void {
    runTableEdit(async (_start, at) => {
      await checkEditable(at)
      const result = await editHere({ action: 'insertTable', block: at.block, offset: at.offset, ...sideOf(at), rows, columns })
      return result.caretBlock < 0 ? null : { block: result.caretBlock, offset: result.caretOffset ?? 0 }
    }, 'refusedInsertTable')
  }

  /** Word's Insert Left / Right: the side as seen - a right-to-left table's columns run from the right. */
  function insertColumnAt(side: 'left' | 'right'): void {
    const anchor = hostWindow.getSelection()?.anchorNode ?? null
    const table = (anchor?.nodeType === Node.ELEMENT_NODE ? anchor as Element : anchor?.parentElement)?.closest('table')
      ?? (caretState.lastCaret && cellsAround(elementShowing(caretState.lastCaret) ?? hostWindow.document.body, caretState.lastCaret.offset)?.cells[0]?.closest('table'))
    const isRightToLeft = !!table && hostWindow.getComputedStyle(table).direction === 'rtl'
    applyTableCommand((side === 'left') === isRightToLeft ? 'insertColumnsAfter' : 'insertColumnsBefore')
  }

  /** Split Cells: the caret's cell into rows x columns. */
  const splitCell = (rows: number, columns: number) => applyTableCommand({ rows, columns })

  /** A command on the table the selection is in (not in one: nothing). */
  function applyTableCommand(command: FastDocViewTableCommand | { rows: number; columns: number }): void {
    runTableEdit(async (start, end, fromModel) => start.block === end.block && kindAt(start.block) === 'table' ? editTable(start, end, command, fromModel) : null)
  }

  return { stepCell, insertTable, insertColumnAt, splitCell, applyTableCommand }
}
