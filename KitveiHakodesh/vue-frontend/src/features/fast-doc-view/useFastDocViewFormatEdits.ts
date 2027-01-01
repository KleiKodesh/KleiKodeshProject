/** What the ribbon does to what is selected: run formats, paragraph formats and styles, each one edit, drawn at the key where the drawing tells how. */
import type { CapturedSelection, ShownParagraph, DrawnFormat } from './fastDocViewEditorParts'
import type { Place, Edge } from './fastDocViewCaretState'
import { samePlace, isTextKind, placeOnly, sidesOfRange } from './fastDocViewPlaces'
import { firstTextInSelectionOf, looksWith, drawnLooksOf } from './fastDocViewSelectionLooks'
import { type PendingFormat, withPending, createSentFormats, type SentFormat, type SentPlace } from './sentFormats'
import { domText, readDrawing, alignDrawn } from '@/features/notebooks/notebookDomText'
import { type FastDocViewRunFormat, type FastDocViewEditAction, type FastDocViewParagraphStyleId, isEditRefused, type FastDocViewParagraphFormat, type FastDocViewEditPlaces } from '@/webview-host/notebooksApi'
import { BLOCK_ROW, rowBlock } from './fastDocViewEditableParts'
import { RefusedEdit, RefusedAsChanged } from './fastDocViewEditing'
import { isListed, isRightToLeft, drawParagraphFormat } from './fastDocViewParagraphDrawing'
import { isWrittenAlike, type DrawnRunFormat, drawRunFormat } from './fastDocViewFormatDrawing'
import { nextTick } from 'vue'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { editRefusalReason, documentRefusal } from './fastDocViewRefusals'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewFormatEditsFunctions {
  formatPlaces: (start: Place, end: Place) => FastDocViewEditPlaces & { block: number; offset: number; endBlock: number; endOffset: number; ofSelection?: boolean; pointIsStart?: boolean }
  captureFormatTarget: (keepsDrawing?: boolean) => CapturedSelection | null
  sentFormats: { add(start: SentPlace, end: SentPlace, format: FastDocViewRunFormat, clear?: boolean, seen?: number): SentFormat; spliced(first: number, oldLast: number, newLast: number): void; forget(): void; at(start: SentPlace, end: SentPlace): PendingFormat | null; }
  formatsAhead: Set<DrawnFormat>
}

export function useFastDocViewFormatEdits({
  session, fastDocument, host, hostWindow, caretState, kindAt, blockElement, opensNow, opensOfPlaces, isWholeDocument, opensOf, isOfThisFile, placeInFile, placeToFormat,
  isDrawnAsFetched, formatRefusal, rangeOf, viewSent, pendingInputs, replay, editHere, follow, commandRange, placesNow, modelRangeFor, caretMoves, leftPlaces, run,
  rangeInTurn, inTurn, isBlockHeld, drawingsOf, untilDrawn, putSelectionBack, keepSelected, focusBackSoon, reselect, caretFormatVersion, setCaretFormat,
  caretFormatHere, movesPressed,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'host' | 'hostWindow' | 'caretState' | 'kindAt' | 'blockElement' | 'opensNow' | 'opensOfPlaces' | 'isWholeDocument' | 'opensOf' |
  'isOfThisFile' | 'placeInFile' | 'placeToFormat' | 'isDrawnAsFetched' | 'formatRefusal' | 'rangeOf' | 'viewSent' | 'pendingInputs' | 'replay' | 'editHere' | 'follow' |
  'commandRange' | 'placesNow' | 'modelRangeFor' | 'caretMoves' | 'leftPlaces' | 'run' | 'rangeInTurn' | 'inTurn' | 'isBlockHeld' | 'drawingsOf' |
  'untilDrawn' | 'putSelectionBack' | 'keepSelected' | 'focusBackSoon' | 'reselect' | 'caretFormatVersion' | 'setCaretFormat' | 'caretFormatHere' | 'movesPressed'>) {
  /** userActs when the key being made was pressed; none when it waited and the user has moved the caret since: what it acts on is not selected again over that (the next letter would take its place). */
  const actsAtKey = () => movesPressed() === caretMoves() ? caretState.userActs : null

  /** What the formatting bar acts on, taken before its control takes the focus: the selection, else the caret. */
  function captureFormatTarget(keepsDrawing = true): CapturedSelection | null {
    const left = leftPlaces()
    if (left) return { selected: null, places: left, opens: opensOfPlaces(left) }      // (a command that waited while the user moved on)
    if (caretState.virtual) return { selected: caretState.virtual, places: null, opens: isWholeDocument(caretState.virtual) ? undefined : opensOf(caretState.virtual) }
    let places = rangeInTurn() ?? placesNow(keepsDrawing) ?? (caretState.lastCaret ? [{ ...caretState.lastCaret }, { ...caretState.lastCaret }] as [Place, Place] : null)
    // a caret while keys still wait in the model (Ctrl+B right after typing): the caret is where they end (the model's
    // caret, VS Code), not where the drawing has it now
    const queuedCaret = pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending ? modelRangeFor(caretMoves()) : null
    if (queuedCaret && places && samePlace(places[0], places[1])) places = queuedCaret
    return places ? { selected: null, places, opens: opensOfPlaces(places) } : null
  }

  /**
   * The element holding the first character inside the selection (document order, whichever way it was made; a run
   * boundary at its start skipped), or the caret's element when it is collapsed.
   */
  function firstTextInSelection(): Element | null {
    return firstTextInSelectionOf(hostWindow, host.value)
  }

  /** How the selection's first character looks now (the bar toggles bold / italic / underline from it). */
  function selectionLooks(): { bold: boolean; italic: boolean; underline: boolean } {
    return looksWith(drawnLooksOf(hostWindow, host.value), pendingFormatHere())
  }
  /** What the drawing does not show at the selection: the formats sent and not drawn yet, a caret format at the caret (the text typed next will look so). */
  function pendingFormatHere(): PendingFormat | null {
    const range = formatRange(captureFormatTarget(false))
    return withPending(range && sentFormats.at(...range), caretFormatHere())
  }
  const sentFormats = createSentFormats((block) => { const element = blockElement(block); return element && domText(element) }, () => { caretFormatVersion.value++ })
  /** A target's two ends, the document's start and end as places before and after all others. */
  function formatRange(target: CapturedSelection | null): [Place, Place] | null {
    if (!target?.selected) return target?.places ?? null
    const placeOf = (edge: Edge): Place => edge === 'documentStart' ? { block: 0, offset: 0 } : edge === 'documentEnd' ? { block: Infinity, offset: 0 } : edge
    return [placeOf(target.selected.start), placeOf(target.selected.end)]
  }
  /** A run format on its way over `target`; null: over nothing. */
  function formatSent(target: CapturedSelection | null, format: FastDocViewRunFormat, clear = false): SentFormat | null {
    const range = formatRange(target)
    if (!range) return null
    const isDrawn = (block: number) => block >= range[0].block && block <= range[1].block && !!blockElement(block)
    // a virtual selection's ends may be off the screen: one of its rows on it
    const seen = isDrawn(range[0].block) ? range[0].block : isDrawn(range[1].block) ? range[1].block
      : [...host.value?.querySelectorAll<HTMLElement>(BLOCK_ROW) ?? []].map(rowBlock).find(isDrawn)
    return sentFormats.add(...range, format, clear, seen)
  }

  /**
   * A format's range as the file counts it. Its ends come from the drawing: a run format's are checked against the file, as a
   * replace's (a block that is no text is the service's to skip); a paragraph format's need only their cell paragraph. An end
   * in a table whose drawing differs (text in a cell that the file does not count: a link holding a field's code) leaves that table out of a range over several blocks. `isPartial`: part
   * of the range is left as it is (such a table, a link whose text the file does not count). `isLastWhole`: the range went on past `end`'s paragraph, which
   * is then taken whole, an empty one too.
   */
  async function formatEnds(start: Place, end: Place, isRunFormat: boolean, isEndInFile: boolean, takesLook: boolean): Promise<{ start: Place; end: Place; isPartial: boolean; isLastWhole?: boolean }> {
    const severalBlocks = start.block !== end.block
    const checked = async (place: Place): Promise<Place | null> => {
      const kind = kindAt(place.block)
      if (!isRunFormat) return follow(await placeInFile(place, takesLook))[0]
      if (kind === undefined || isTextKind(kind)) {
        try { return follow(await placeToFormat(place))[0] } catch (error) {
          if (!(error instanceof RefusedEdit) || kind !== 'table' || !severalBlocks) throw error
          return null
        }
      }
      return place
    }
    // the document's end was asked from the file, not read from the drawing
    const last = isEndInFile ? end : severalBlocks ? await checked(end) : null
    const first = await checked(start)
    // a link none of whose text the file counts (one holding a field's code, as a table of contents' entry): a run format leaves it
    const leavesLink = async (from: number) => {
      const element = isRunFormat && isTextKind(kindAt(end.block)) ? blockElement(end.block) : null
      const drawn = element ? element.querySelector('a') ? readDrawing(element) : undefined : isRunFormat ? end.drawn : undefined
      return !!drawn?.some((pieces) => pieces.some((piece) => piece.part === 'link'))
        && alignDrawn(drawn, await session.paragraphText(end.block, true)).hasLinkIn(from, isEndInFile ? Infinity : end.offset)
    }
    if (!severalBlocks) {
      const to = last ?? (await checked(end))!
      if (isRunFormat && !samePlace(start, end) && to.offset <= first!.offset) throw new RefusedEdit()      // a link alone
      return { start: first!, end: to, isPartial: await leavesLink(start.offset) }
    }
    const [from] = follow(first ?? { block: start.block + 1, offset: 0 })
    let to = last
    if (!to) {
      const before = end.block - 1
      if (before < from.block) throw new RefusedEdit()
      ;[to] = follow({ block: before, offset: 0 })
      if (isTextKind(kindAt(before))) to.offset = (await session.paragraphText(before, true)).length
    }
    if (from.block > to.block) throw new RefusedEdit()
    return { start: from, end: to, isPartial: !first || !last || await leavesLink(0), isLastWhole: !last }
  }

  /**
   * A format over `target`, drawn in the page at the key (`draw`: each paragraph's new HTML, null = not known here): shown in the next frame, as VS Code's (textModel.ts _doApplyEdits changes the model at the key, view.ts
   * _scheduleRender draws it in the next frame); the service's reply comes a frame later at best. All the paragraphs of the range that are shown, or none (null):
   * only with nothing on its way before it, both ends shown, and every paragraph's drawing the file's and known to `draw`.
   */
  function drawFormatHere(target: CapturedSelection | null, draw: (paragraphs: ShownParagraph[]) => string[] | null): DrawnFormat | null {
    const shown = fastDocument.shownRange?.()
    if (!shown || !target?.places || target.selected || caretState.compositionStart || pendingInputs() > 0 || caretState.awaitingCaret > 0 || replay.pending || !isOfThisFile(target)) return null
    const range = commandRange(target.places), [start, end] = range
    if (start.isLost || end.isLost || start.block < shown[0] || end.block >= shown[1]) return null
    const paragraphs: ShownParagraph[] = []
    for (let block = start.block; block <= end.block; block++) {
      const kind = kindAt(block)
      if (kind === 'other') continue      // no text: the service passes over it
      const element = kind === 'paragraph' && !isBlockHeld(block) ? blockElement(block) : null
      const text = element && domText(element), held = fastDocument.blockAt(block)
      if (text === null || !held || !isDrawnAsFetched(block, text)) return null
      paragraphs.push({ block, html: held.html, isListed: isListed(held), from: block === start.block ? start.offset : 0, to: block === end.block ? end.offset : text.length })
    }
    const formatted = draw(paragraphs)
    const drawn = formatted?.map((html, i): [number, string] => [paragraphs[i]!.block, html]).filter(([, html], i) => !isWrittenAlike(html, paragraphs[i]!.html))
    if (!drawn?.length) return null
    fastDocument.drawFormatLocally(drawn)
    // the rows are written in this turn's flush, before the frame: what was selected in them goes with their old nodes
    const acts = actsAtKey()
    void nextTick(() => putSelectionBack(target, range, acts))
    const format: DrawnFormat = { blocks: drawn.map(([block, html]) => ({ block, html })) }
    formatsAhead.add(format)
    return format
  }
  /**
   * The formats drawn here whose edit is not in the file yet, their blocks moved with every edit (onSpliced): what is read of the file meanwhile is older than what is shown, and is not
   * put in its place (isFormatAhead), but for a paragraph another window's edit has changed the text of since: what it shows is no longer the paragraph. VS Code: the model itself has the edit from the key on (textModel.ts _doApplyEdits), nothing older is ever drawn.
   */
  const formatsAhead = new Set<DrawnFormat>()
  function isFormatAhead(index: number): boolean {
    for (const { blocks } of formatsAhead) if (blocks.some(({ block, isOutdated }) => block === index && !isOutdated)) return true
    return false
  }
  /** Its drawing is still what the rows show, or a later format's over it: none is written again. */
  const isFormatStanding = ({ blocks }: DrawnFormat): boolean =>
    blocks.every(({ block, html }) => isFormatAhead(block) || (fastDocument.isBlockFresh(block) && fastDocument.blockAt(block)?.html === html))

  /** A character format in each paragraph of a range; one the range only ends in, with no letter of it, stays. An empty one's mark shows in its height: a size over it is the service's to draw. */
  function drawRunFormats(paragraphs: ShownParagraph[], format: DrawnRunFormat): string[] | null {
    const drawn: string[] = []
    for (const [i, { html, isListed, from, to }] of paragraphs.entries()) {
      const goesOn = i < paragraphs.length - 1
      const isMarkSized = goesOn && from === to && (format.fontSizeHalfPoints !== undefined || format.growSteps !== undefined || format.clearFormat)
      const one = from === to && !(goesOn && isListed) && !isMarkSized ? html : drawRunFormat(html, from, to, format, { comesFrom: i > 0, goesOn })
      if (one === null) return null
      drawn.push(one)
    }
    return drawn
  }

  /** The paragraph `block` as the file draws it, for what stands beside a range; null: no paragraph there, undefined: not known. */
  function paragraphBeside(block: number): string | null | undefined {
    if (block < 0 || block >= fastDocument.blockCount.value) return null
    const kind = kindAt(block)
    if (kind !== undefined && kind !== 'paragraph') return null
    return kind && fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.html : undefined
  }

  /**
   * The model's caret after a format or a style's edit, made or not: what it was asked for (`ends`, where it is now) is selected still, and is what the keys behind it act on
   * (cursor.ts _executeEditOperation -> _interpretCommandResult). The drawing does not say so while its rows are drawn again.
   */
  function standingOf(target: CapturedSelection, ends: readonly [Place, Place] | null): Place | null {
    if (!ends || target.selected || ends.some(({ isLost }) => isLost)) return null
    const [start, end] = ends.map((place) => ({ ...placeOnly(place), inModel: true })) as [Place, Place]
    return samePlace(start, end) ? { ...end, isStanding: true } : ends[0].isPoint ? { ...start, from: end, isStanding: true } : { ...end, from: start, isStanding: true }
  }

  /**
   * One format / style edit over `target`, in its turn after the keys still waiting (as typing); the focus and the
   * selection go back where they were (refused or not). `decide`: awaited in that turn, before the action is made.
   */
  function applyFormatEdit(target: CapturedSelection | null, makeAction: (start: Place, end: Place) => FastDocViewEditAction | null,
                           sent: SentFormat | null = null, drawnHere: DrawnFormat | null = null): void {
    if (!target) {
      showToast(t('fastDocView.formatBar.noSelection'))
      sent?.done()
      return
    }
    focusBackSoon(target)
    const acts = actsAtKey(), viewAtKey = viewSent()
    const places = target.places && commandRange(target.places)
    const opens = target.opens ?? opensNow()
    inTurn(() => {
      // a virtual selection stays one while the edit runs: a key typed meanwhile replaces all of it, not its drawn rows
      run(async () => {
        let range: [Place, Place] | null = places
        let before: (string | null)[] | null = null
        let answered: ((isChanged: boolean) => void) | null = null
        let isChanged = false
        try {
          if (target.selected) range = await rangeOf(target.selected)
          if (!range) return null
          const wanted = makeAction(range[0], range[1])
          if (!wanted) return null
          const [start, end] = range
          follow(start)      // (two carets: a letter another view puts between them is formatted too)
          follow(end)
          const ends = await formatEnds(start, end, wanted.action === 'format', target.selected?.end === 'documentEnd', wanted.action === 'createStyle')
          if (ends.start.isLost || ends.end.isLost) throw new RefusedAsChanged()
          const from = start.isPoint ? { ...ends.start, isPoint: true as const } : ends.start      // (selected backward: its caret stays there)
          const made = makeAction(from, ends.end)
          if (!made) return null
          const action = ends.isLastWhole && 'toDocumentEnd' in made ? { ...made, toDocumentEnd: true } : made
          const drawnBefore = drawingsOf([range[0].block, range[1].block])
          answered = sent && untilDrawn(sent)
          try {
            const result = await editHere(action, undefined, { format: drawnHere ?? undefined })
            before = drawnBefore
            isChanged = result.caretBlock >= 0
            if (result.unformattedRuns > 0 || result.skippedTables > 0 || ends.isPartial)
              showToast(t('fastDocView.formatBar.partlyFormatted'), { duration: 6000 })
          } catch (error) {
            const refusal = formatRefusal(error)
            if (!refusal) throw error
            showToast(refusal, { variant: 'error', duration: 6000 })
          }
          return standingOf(target, [from, ends.end])
        } finally {
          // every exit (refused, failed, nothing to do): the selection goes back. Not awaited: the edit's work ends
          // here (a flush never waits for frames)
          if (drawnHere) formatsAhead.delete(drawnHere)
          if (drawnHere && !isChanged && range) {
            // refused, failed or nothing changed in the file: what was drawn at the key is not so
            before = drawingsOf([range[0].block, range[1].block])
            fastDocument.refetchBlocks(drawnHere.blocks.map(({ block }) => block))
          }
          // the file's drawing is the one that stands: no row is written again, and the selection was put back when it was drawn
          // (kept from here on, not once it is put back: a page drawn again in between has nothing else to select)
          if (range && caretState.userActs === acts) keepSelected(range)
          if (range && !(drawnHere && isFormatStanding(drawnHere))) reselect(target, range, before, acts, viewAtKey)
          if (answered) answered(isChanged)
          else sent?.done()
        }
      }, false, { places, selected: target.selected, isLoose: true }, opens, undefined, undefined, { isStanding: true })
    }, false, sent?.done, { places, selected: target.selected, isLoose: true })
  }

  /** Where a format or a style goes; of a selection, not of a caret's paragraph: an undo and a redo of it select it again (unattr.cxx SwUndoAttr::UndoImpl / RedoImpl). */
  const formatPlaces = (start: Place, end: Place) =>
    ({ block: start.block, offset: start.offset, endBlock: end.block, endOffset: end.offset, ...sidesOfRange(start, end), ...(!samePlace(start, end) && { ofSelection: true, ...(start.isPoint && { pointIsStart: true }) }) })

  /** Run formatting over the selection (a caret alone: nothing to format, told so). */
  function applyRunFormat(target: CapturedSelection | null, format: FastDocViewRunFormat): void {
    const sent = formatSent(target, format)
    // a caret: the text typed next gets it (Word); nothing is edited now
    if (setCaretFormat(target, format, false, sent?.done)) {
      focusBackSoon(target!)
      return
    }
    applyFormatEdit(target, (start, end) => {
      if (samePlace(start, end)) return null
      return { action: 'format', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', ...format }
    }, sent, drawFormatHere(target, (paragraphs) => drawRunFormats(paragraphs, format)))
  }

  /**
   * Word's "Clear character formatting" (Ctrl+Space; `resetParagraphs`: Home > Font "Clear All Formatting", which resets the
   * paragraphs to Normal too). A selection: one "format" edit, one undo step. A caret: the paragraph reset (all) and what
   * is typed next at it comes plain.
   */
  function clearFormatting(target: CapturedSelection | null, resetParagraphs: boolean): void {
    // set now (or in turn after the keys still queued), before the edit: a key typed right after Ctrl+Space comes plain
    const sent = formatSent(target, {}, true)
    setCaretFormat(target, {}, true)
    applyFormatEdit(target, (start, end) => {
      const collapsed = start.block === end.block && start.offset === end.offset
      if (collapsed && !resetParagraphs) return null
      return { action: 'format', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', clearFormat: true, resetParagraphs }
    }, sent, resetParagraphs ? null : drawFormatHere(target, (paragraphs) => drawRunFormats(paragraphs, { clearFormat: true })))
  }

  /** A paragraph style on every paragraph the selection touches (the caret's paragraph alone too). */
  function applyParagraphStyle(target: CapturedSelection | null, styleId: FastDocViewParagraphStyleId | string | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'style', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', styleId }))
  }

  /** Word's Create a Style: a new paragraph style with the look of the selection's first text, on every paragraph it touches. */
  function createParagraphStyle(target: CapturedSelection | null, styleName: string, pending: { format: FastDocViewRunFormat; clear: boolean } | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'createStyle', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', styleName, ...pending?.format, ...(pending?.clear ? { clearFormat: true } : {}) }))
  }

  /** Word's Update to Match Selection: the style gets the look of the selection's first text, and goes on every paragraph it touches. */
  function updateParagraphStyle(target: CapturedSelection | null, styleId: string, pending: { format: FastDocViewRunFormat; clear: boolean } | null): void {
    applyFormatEdit(target, (start, end) => ({ action: 'updateStyle', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', styleId, ...pending?.format, ...(pending?.clear ? { clearFormat: true } : {}) }))
  }

  /**
   * The user's own style renamed, or deleted (no name), in its turn after the keys still waiting. No place in the text is meant; the
   * selection, when there is one, goes back after it (as applyFormatEdit's).
   */
  function changeOwnStyle(target: CapturedSelection | null, styleId: string, styleName: string | null): void {
    if (target) focusBackSoon(target)
    const acts = caretState.userActs, sent = viewSent()
    const opens = target?.opens ?? opensNow()
    inTurn(() => {
      run(async () => {
        let range: [Place, Place] | null = target?.places ?? null
        let before: (string | null)[] | null = null
        try {
          if (target?.selected) range = await rangeOf(target.selected)
          const block = range?.[0].block ?? 0
          const drawnBefore = range ? drawingsOf([range[0].block, range[1].block]) : null
          try {
            await editHere(styleName === null ? { action: 'deleteStyle', block, styleId } : { action: 'renameStyle', block, styleId, styleName })
            if (styleName === null) before = drawnBefore      // a new name draws nothing otherwise
          } catch (error) {
            if (!isEditRefused(error)) throw error
            const isName = editRefusalReason(error) === 'StyleName'
            showToast(documentRefusal(error, t) ?? t(`fastDocView.stylesGroup.${isName ? 'renameRefused' : 'notChanged'}`), { variant: 'error', duration: 6000 })
          }
          return target && standingOf(target, range)
        } finally {
          if (range && caretState.userActs === acts) keepSelected(range)      // (as applyFormatEdit)
          if (target && range) reselect(target, range, before, acts, sent)
        }
      }, false, { places: target?.places ?? null, selected: target?.selected, isLoose: true }, opens, undefined, undefined, { isStanding: true })
    })
  }

  /**
   * Home > Paragraph: paragraph properties on the paragraphs the selection touches (a caret: its paragraph, as Word). `drawnAs`: what a format read in its
   * turn will be, by the direction the first paragraph is drawn in.
   */
  function applyParagraphFormat(target: CapturedSelection | null, format: FastDocViewParagraphFormat,
                                drawnAs?: (isRightToLeft: boolean) => FastDocViewParagraphFormat): void {
    applyFormatEdit(target,
      (start, end) => ({ action: 'paragraph', ...formatPlaces(start, end), toDocumentEnd: target!.selected?.end === 'documentEnd', ...format }), null,
      drawFormatHere(target, (paragraphs) => {
        const first = paragraphs[0]
        const known = !first ? null : drawnAs ? drawnAs(isRightToLeft(first.html)) : format
        return known ? drawParagraphFormat(paragraphs, known, [first!.block - 1, first!.block + 1, paragraphs.at(-1)!.block + 1].map(paragraphBeside)) : null
      }))
  }

  /** More > Sort: the selected paragraphs in order of their text. */
  function sortParagraphs(target: CapturedSelection | null, descending: boolean): void {
    applyFormatEdit(target, (start, end) => {
      // to the paragraph the selection ends in, one it only comes to as well (LibreOffice docsort.cxx SwDoc::SortText)
      return end.block > start.block ? { action: 'sortParagraphs', block: start.block, endBlock: end.block, descending } : null
    })
  }

  return { captureFormatTarget, firstTextInSelection, selectionLooks, pendingFormatHere, sentFormats, formatsAhead, isFormatAhead, formatPlaces, applyRunFormat, clearFormatting,
    applyParagraphStyle, createParagraphStyle, updateParagraphStyle, changeOwnStyle, applyParagraphFormat, sortParagraphs }
}
