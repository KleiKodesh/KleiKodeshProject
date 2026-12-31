/** A paste built from the clipboard (useFastDocViewClipboard.ts) put over what is selected, or at a place, in its turn. */
import type { FastDocViewPasteBuilt, FastDocViewPastedTables, FastDocViewPasteMade } from './fastDocViewEditing'
import type { FastDocViewPastedParagraph, FastDocViewPastedTable, FastDocViewPastedBlock } from '@/webview-host/notebooksApi'
import type { Place } from './fastDocViewCaretState'
import { samePlace, replacedOffset, sidesOfRange, caretOverCells } from './fastDocViewPlaces'
import type { WaitingRange } from './fastDocViewEditorParts'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

export function useFastDocViewPaste({
  caretState, kindAt, opensOfRow, opensOf, refusals, noteKeyLost, ofSelected, checkRange, rangeOf, pendingInputs, movesPressed, editHere, waiting, replaceLines, follow,
  placesNow, modelRangeFor, virtualToTake, leftPlaces, run, editsOver, rangeInTurn, inTurn,
}: Pick<EditorFunctions,
  'caretState' | 'kindAt' | 'opensOfRow' | 'opensOf' | 'refusals' | 'noteKeyLost' | 'ofSelected' | 'checkRange' | 'rangeOf' | 'pendingInputs' | 'movesPressed' | 'editHere' |
  'waiting' | 'replaceLines' | 'follow' | 'placesNow' | 'modelRangeFor' | 'virtualToTake' | 'leftPlaces' | 'run' | 'editsOver' | 'rangeInTurn' | 'inTurn'>) {
  /**
   * A paste the clipboard handler built (useFastDocViewClipboard; VS Code clipboardUtils.ts createClipboardPasteEvent ->
   * setHandled, the editor then makes the edit itself): `lines` over the selection (the virtual one too) or at `at`, one
   * edit / one undo step, in its turn after the keys before it. `paragraphs`: a rich paste's runs and styles; `tables`: the same with
   * the tables in it, which is what is pasted (the lines and paragraphs are for a note), or the cells it begins with, where a table is. `read`: what is pasted, asked for in its turn, for a copy still being made (copyUnderWay). `at`: over these places of the text
   * as the edits asked for before it leave it (another option: the undo). Null when nothing was pasted.
   */
  function pasteContent(read: string[] | (() => Promise<FastDocViewPasteBuilt | null>), pastedParagraphs?: FastDocViewPastedParagraph[], at?: [Place, Place], pastedTables?: FastDocViewPastedTables): Promise<FastDocViewPasteMade | null> {
    caretState.userActs++
    const asked = refusals(), opens = at ? opensOfRow(at[0].block) : opensOf(caretState.virtual)
    // a key before it was refused meanwhile: what was selected is not
    const isLost = () => {
      if (asked === refusals()) return false
      noteKeyLost(false)
      return true
    }
    return new Promise((resolve) => inTurn(() => {
      if (isLost()) { resolve(null); return }
      const queuedMoves = movesPressed()
      const left = at ? null : leftPlaces()
      const selected = at || left ? null : virtualToTake()
      if (!at && !left) caretState.virtual = null
      const places: [Place, Place] | null = at ? null : left ?? (selected ? null : rangeInTurn() ?? placesNow())
      const isBehind = !left && pendingInputs() > 0
      run(async () => {
        if (isLost()) { resolve(null); return null }
        // behind an edit (an undo): where that edit left the caret, not what the drawing had selected at the press
        const model = isBehind && !at && !selected ? modelRangeFor(queuedMoves) : null
        let range: [Place, Place] | null = model ?? (selected ? await rangeOf(selected) : at ? [{ ...at[0] }, { ...at[1] }] : places)
        range ??= modelRangeFor(queuedMoves) ?? (caretState.lastCaret && [caretState.lastCaret, caretState.lastCaret])
        if (!range) {
          console.warn('[FastDocView] a paste was dropped: the caret is not in the text')
          resolve(null)
          return null
        }
        try {
          if (typeof read === 'function') follow(...range)
          const built = typeof read === 'function' ? await read() : { lines: read, paragraphs: pastedParagraphs, tables: pastedTables }
          if (!built) { resolve(null); return samePlace(...range) ? range[1] : { ...range[1], from: range[0] } }      // (nothing was put in: what was selected is)
          const { lines, paragraphs, tables } = built
          const over: [Place, Place] = [{ ...range[0] }, { ...range[1] }]
          editsOver(...range)
          if (tables) {
            const cells = range[0].block === range[1].block && kindAt(range[0].block) === 'table' ? tables.cells : undefined
            const { caret, cellsLeftOut } = await pasteTables(range[0], range[1], cells ? { action: 'pasteTable', table: cells() } : { action: 'pasteBlocks', blocks: tables.blocks() })
            resolve(cells ? { over, isOfCells: true, cellsLeftOut } : { over })
            return caret
          }
          const end = await replaceLines(range[0], range[1], lines, paragraphs, { ofSelection: true, isPasted: true })
          resolve({ over })
          return end
        } catch (error) {
          resolve(null)
          throw error
        }
      }, false, { places, selected, isLoose: isBehind }, selected ? opensOf(selected) : opens)
    }))
  }
  /**
   * Tables pasted over [start, end), or cells in the table it is in (LibreOffice fecopy.cxx SwFEShell::Paste): only the service knows where the caret is then, and of cells which are filled,
   * how many had no place, and what is selected again.
   */
  async function pasteTables(start: Place, end: Place, pasted: { action: 'pasteTable'; table: FastDocViewPastedTable } | { action: 'pasteBlocks'; blocks: FastDocViewPastedBlock[] }): Promise<{ caret: Place | null; cellsLeftOut: number }> {
    const waited: WaitingRange = { places: [start, end] }
    waiting.add(waited)
    try {
      ;[start, end] = await checkRange(start, end, waited)
      const made = await editHere({ ...pasted, block: start.block, offset: replacedOffset(start), endBlock: end.block, endOffset: replacedOffset(end), ...sidesOfRange(start, end), ...ofSelected(start, end) })
      const caret: Place | null = pasted.action === 'pasteTable' ? caretOverCells(made) : made.caretBlock >= 0 ? { block: made.caretBlock, offset: made.caretOffset ?? 0, inModel: true } : null
      const from = caret && made.selectionStartBlock != null ? { from: { block: made.selectionStartBlock, offset: made.selectionStartOffset ?? 0, inModel: true as const } } : {}
      return { caret: caret && { ...caret, ...from }, cellsLeftOut: made.cellsLeftOut ?? 0 }
    } finally {
      waiting.delete(waited)
    }
  }

  return { pasteContent }
}
