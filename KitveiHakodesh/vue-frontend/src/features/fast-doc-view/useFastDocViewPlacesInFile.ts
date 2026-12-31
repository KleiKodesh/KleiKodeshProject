/**
 * Where a place read from the drawing is in the file's text, and the paragraphs around it: the drawing may be behind the file or before it, and a field or a link reads otherwise in it. Read
 * from the service one paragraph at a time, never the document.
 */
import type { Place, Edge } from './fastDocViewCaretState'
import { ALL_PLACES, EMPTY_PARAGRAPH_PARTS, type WaitingRange } from './fastDocViewEditorParts'
import { domText, placesAt, readsAs, drawnTextBeside, placeInOther, sameCellParagraph, alignDrawn, alignDrawing, readDrawing, cellParagraphIn, lineAround } from '@/features/notebooks/notebookDomText'
import { FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR } from './fastDocViewEditableParts'
import { samePlace, isTextKind, isDrawnNow, sidesOfRange, shownBetween, whereItIs } from './fastDocViewPlaces'
import { textChangesBetween, caretAfterTextChanges } from './fastDocViewTextChange'
import { RefusedEdit, RefusedAsChanged, RefusedAsNotDrawn } from './fastDocViewEditing'
import { type FastDocViewSelectionSides, isEditRefused } from '@/webview-host/notebooksApi'
import { editRefusalReason, documentRefusal } from './fastDocViewRefusals'
import { t } from '@/i18n'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewPlacesInFileFunctions {
  isNothing: (start: Place, end: Place) => boolean
  ofSelected: (start: Place, end: Place) => {}
  nextParagraph: (block: number) => number
  previousParagraph: (block: number) => number
  checkEditable: (place: Place, isRangeEnd?: boolean) => Promise<number>
  checkRange: (start: Place, end: Place, waited?: WaitingRange) => Promise<[Place, Place]>
  textAt: (place: Place, keepsCodes?: boolean) => Promise<string>
  formatRefusal: (error: unknown, message?: "refused" | "refusedTable" | "refusedInsertTable") => string | null
  placeInFile: (place: Place, takesLook?: boolean) => Promise<Place>
  isDrawnAsFetched: (block: number, drawn: string) => boolean
  isEmptyRange: (start: Place, end: Place) => boolean
  copyEnds: (start: Place, end: Place) => Promise<{ start: Place; end: Place; sides: FastDocViewSelectionSides; }>
  documentEnd: () => Promise<Place>
  placeOfEdge: (edge: Edge) => Promise<Place>
  elementOfHtml: (html: string) => Element
  textOfCaretBlock: (block: number) => Promise<string | undefined>
  placeToFormat: (place: Place) => Promise<Place>
  htmlText: (html: string) => string
}

export function useFastDocViewPlacesInFile({
  session, fastDocument, hostWindow, nextFrame, kindAt, count, blockElement, othersEdits, isBlockHeld,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'hostWindow' | 'nextFrame' | 'kindAt' | 'count' | 'blockElement' | 'othersEdits' | 'isBlockHeld'>) {
  /** The document's last paragraph and its end (the blocks there read when not cached: a couple of blocks, never the document). */
  async function documentEnd(): Promise<Place> {
    // counted before the wait too: the page may let its blocks go meanwhile (unmounted, another notebook)
    const countedBefore = count()
    await session.settled()
    let last = Math.max(0, (count() || countedBefore) - 1)
    while (last > 0) {
      const kind = kindAt(last) ?? (await fastDocument.readBlocks(last, 1))[0]?.kind
      if (kind !== 'other') break
      last--
    }
    return { block: last, offset: (await session.paragraphText(last, true)).length, places: ALL_PLACES, inModel: true }
  }

  async function placeOfEdge(edge: Edge): Promise<Place> {
    if (edge === 'documentStart') return { block: 0, offset: 0, inModel: true, isDocumentEdge: true }
    return edge === 'documentEnd' ? { ...await documentEnd(), isDocumentEdge: true } : edge
  }

  /** Whether nothing is between two places. From one edge of the document to the other only an empty paragraph is: a contents link alone has no length in the file's text. */
  function isNothing(start: Place, end: Place): boolean {
    if (start.block !== end.block || start.offset !== end.offset) return false
    if (!start.isDocumentEdge || !end.isDocumentEdge) return (start.places ?? 0) === (end.places ?? 0) && start.within === end.within
    const element = blockElement(start.block)
    return !!element && domText(element) === '' && !placesAt(element, 0) && ![...element.querySelectorAll(`a[href], ${FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR}`)].some((one) => !one.closest(EMPTY_PARAGRAPH_PARTS))
  }

  /** What an edit is told of a selection it takes out or formats: that it was one, and which way round (DocxParagraphEdit.OfSelection, PointIsStart). */
  const ofSelected = (start: Place, end: Place) => isNothing(start, end) ? {} : { ofSelection: true, ...(start.isPoint && { pointIsStart: true }) }
  /** isNothing, a field between the two (no text drawn) told too. */
  const isEmptyRange = (start: Place, end: Place) => samePlace(start, end) && isNothing(start, end)

  function nextParagraph(block: number): number {
    let next = block + 1
    while (next < count() && kindAt(next) === 'other') next++
    return Math.min(next, count() - 1)
  }

  function previousParagraph(block: number): number {
    let previous = block - 1
    while (previous >= 0 && kindAt(previous) === 'other') previous--
    return previous
  }
  /**
   * Waits (a few frames) until the drawing of `place`'s paragraph tells what `read` looks for, given the file's text (`text`, read again
   * only when another view made an edit meanwhile); null: it does not.
   */
  async function whenDrawn<T>(place: Place, text: string, read: (element: HTMLElement, text: string) => T | null, keepsCodes = false): Promise<T | null> {
    let seen = othersEdits()
    for (let frame = 0; frame < 60; frame++) {
      if (seen !== othersEdits()) {
        seen = othersEdits()
        text = await textAt(place, keepsCodes)
      }
      const element = blockElement(place.block), found = element && read(element, text)
      if (found !== null) return found
      await nextFrame()
    }
    return null
  }
  /**
   * `place`'s offset in the file's `text`; null: not known. Its paragraph shows that text, or did when the place was read; or it is the
   * model's caret and the row is held (a word composed, typing): it shows more than the file and is not drawn again before this edit. Read
   * from a row not drawn again yet: moved by what the text was changed by since. Asked again at each look: a word may begin while a row is
   * waited for. `isRangeEnd`: the end of text to be replaced, which text put in right there is no part of (followedRange's rule).
   */
  function offsetInText(place: Place, element: HTMLElement, text: string, isRangeEnd = false): number | null {
    if ((place.inModel && isBlockHeld(place.block)) || (!place.inModel && place.shown === text)) return place.offset
    if (domText(element) !== text) return null
    if (place.inModel || place.shown === undefined) return place.offset
    const changes = textChangesBetween(place.shown, text)
    return caretAfterTextChanges(place.offset, isRangeEnd ? changes.filter((change) => change.offset < place.offset) : changes)
  }

  /**
   * The length of `place`'s paragraph, when its drawing shows its text as the file holds it (as it was when
   * the place was read, `shown`: an IME may compose there since). A row not mounted (a selection's far end): by the drawing its place was
   * read from (`drawn`). A drawing found to differ is
   * fetched from the file again first (a stale drawing never makes a paragraph uneditable); still differing (a list
   * number, a field), the edit is refused.
   */
  async function checkEditable(place: Place, isRangeEnd = false): Promise<number> {
    if (place.within !== undefined) throw new RefusedEdit()
    const length = await editableLength(place, isRangeEnd)
    if (place.isLost) throw new RefusedAsChanged()
    return length
  }
  async function editableLength(place: Place, isRangeEnd: boolean): Promise<number> {
    const kind = kindAt(place.block)
    if (kind !== undefined && !isTextKind(kind)) throw new RefusedEdit()
    // no place in the paragraph's drawing: it may show what it likes
    if (place.isDocumentEdge) return place.offset
    const text = await textAt(place)
    const element = blockElement(place.block)
    const isIn = (element: HTMLElement, text: string) => {
      const offset = offsetInText(place, element, text, isRangeEnd)
      if (offset === null) return null
      place.offset = offset
      if (!place.inModel && place.shown !== undefined) place.shown = text
      return text
    }
    if (!element) {
      if (place.drawn && place.shown !== text && !(isDrawnNow(place) && readsAs(place.drawn, text))) throw new RefusedEdit()
      return text.length
    }
    if (isIn(element, text) !== null) return text.length
    // read from the drawing, and never drawn from the file before this edit
    if (place.shown !== undefined && !place.inModel && isBlockHeld(place.block)) throw new RefusedAsNotDrawn()
    fastDocument.refetchBlocks([place.block])
    // the edit's offsets come from the drawing: never send them against different text (refused, even while hidden)
    const drawn = await whenDrawn(place, text, isIn)
    if (drawn === null) throw new RefusedEdit()
    return drawn.length
  }

  /**
   * A place read from the drawing as the file's text counts it, for what is done to whole paragraphs (a table command, a paragraph's format or
   * style): text the file does not count (a tracked insertion, a content control) does not stop these, and a place after it is not moved by it.
   * In a plain paragraph the service takes the block alone for these (DocxParagraphSetStyle, DocxParagraphSetFormat), so nothing is asked;
   * only a new style (`takesLook`) has the look of the text at the place (DocxStyleFromText.Definition).
   */
  async function placeInFile(place: Place, takesLook = false): Promise<Place> {
    const kind = kindAt(place.block)
    if (kind !== 'table' && (!takesLook || place.inModel || kind !== undefined && !isTextKind(kind))) return place
    const text = await textAt(place, true)
    const element = blockElement(place.block)
    if (kind !== 'table') {
      const drawn = place.shown ?? (element ? domText(element) : place.drawn ? drawnTextBeside(place.drawn, text) : null)
      return drawn === null || drawn === text ? place : { block: place.block, offset: placeInOther(drawn, text, place.offset) }
    }
    if (!element) {
      if (!place.drawn || place.shown === text) return place
      const drawn = isDrawnNow(place) ? drawnTextBeside(place.drawn, text) : null
      const offset = drawn === null ? null : sameCellParagraph(drawn, text, place.offset)
      if (offset === null) throw new RefusedEdit()
      return { block: place.block, offset, places: place.places }
    }
    const inFile = (element: HTMLElement, text: string) => offsetInText(place, element, text) ?? sameCellParagraph(domText(element), text, place.offset)
    const offset = inFile(element, text) ?? await whenDrawn(place, text, inFile, true)
    if (offset === null) throw new RefusedEdit()
    return { block: place.block, offset, places: place.places }
  }

  /**
   * A place read from the drawing as the file's text counts it, for a run format: a field or a link drawn in the paragraph
   * does not stop the text around it (placeInText). A drawing that tells no place is fetched again first, then refused.
   */
  async function placeToFormat(place: Place): Promise<Place> {
    const element = blockElement(place.block)
    if (!element) {
      // scrolled away: by the drawing the place was read from
      if (place.drawn) {
        const text = await textAt(place, true)
        const isSame = place.shown === text || (isDrawnNow(place) && readsAs(place.drawn, text))
        const offset = isSame ? place.offset : isDrawnNow(place) ? alignDrawn(place.drawn, text).placeAt(place.offset, place.fields) : null
        if (offset === null) throw new RefusedEdit()
        return { block: place.block, offset, places: place.places }
      }
      // not read from a drawing: a paragraph holding a field is refused, but for its start
      if (place.offset > 0 || place.fields) await session.paragraphText(place.block)
      return place
    }
    const text = await textAt(place, true)
    const inFile = (element: HTMLElement, text: string) => offsetInText(place, element, text) ?? alignDrawing(element, text).placeAt(place.offset, place.fields)
    const now = blockElement(place.block)
    let offset = now && inFile(now, text)
    if (offset === null) {
      fastDocument.refetchBlocks([place.block])
      offset = await whenDrawn(place, text, inFile, true)
      if (offset === null) throw new RefusedEdit()
    }
    return { block: place.block, offset, places: place.places }
  }

  /** placeInFile for a look only read (the ribbon): at once, the place as it is when the file's text is not known or differs. */
  async function placeToLookAt(place: Place): Promise<Place> {
    const element = kindAt(place.block) === 'table' ? blockElement(place.block) : null
    if (!element) return place
    try {
      return { block: place.block, offset: sameCellParagraph(domText(element), await session.paragraphText(place.block), place.offset) ?? place.offset }
    } catch { return place }      // a table the service does not edit has no look either (looksOf says so)
  }

  /**
   * The ends of a copy as the file counts them, and the side of a link whose text it does not count (one holding a field's
   * code) they are on; an end inside such a link takes it whole. In a cell drawn with more text otherwise (a tracked insertion)
   * the place is not known: the whole cell paragraph is copied. A block the service does not edit is copied whole by it.
   */
  async function copyEnds(start: Place, end: Place): Promise<{ start: Place; end: Place; sides: FastDocViewSelectionSides }> {
    const inFile = async (place: Place, isEnd: boolean): Promise<Place> => {
      if (place.inModel) return place
      const element = blockElement(place.block)
      const read = element ? readDrawing(element) : isDrawnNow(place) ? place.drawn : undefined
      if (!read) return place
      let text: string
      try { text = await session.paragraphText(place.block) } catch (error) {
        if (formatRefusal(error)) return place
        throw error
      }
      // a drawing that reads as the file's text may still hold a field, or a link that is one alone (a page number), beside the end
      const reads = readsAs(read, text)
      if (!reads && place.shown === text) return place      // (moved with another view's edit, not drawn here yet)
      if (reads && (place.places !== undefined || !read.some((pieces) => pieces.some((piece) => piece.part === 'field')))) return place
      const found = alignDrawn(read, text).copyEnd(place.offset, place.fields, isEnd)
      if (found) return { block: place.block, offset: found.offset, places: found.isPastNested === undefined ? undefined : found.isPastNested ? ALL_PLACES : 0 }
      if (reads) return place
      const drawn = kindAt(place.block) === 'table' ? element ? domText(element) : drawnTextBeside(read, text) : null
      const at = drawn === null ? null : cellParagraphIn(drawn, text, place.offset)
      if (drawn === null || !at) return place
      const within = place.offset - lineAround(drawn, place.offset).start
      const offset = at.isSame ? at.offset : isEnd ? (within === 0 ? at.start : at.end) : (within === at.length ? at.end : at.start)
      return { block: place.block, offset }
    }
    const [from, to] = [await inFile(start, false), await inFile(end, true)]
    // everything, in a document whose one paragraph is a link the file does not count: no length, but not nothing
    if (start.isDocumentEdge && end.isDocumentEdge && start.block === end.block && start.offset === end.offset) return { start, end, sides: { endPlacesBefore: ALL_PLACES } }
    // (one an end stands in the middle of is taken whole)
    return { start: from, end: to, sides: sidesOfRange(from.within === undefined ? from : { ...from, places: from.places! - 1 }, to) }
  }

  /** Block `block`'s drawing `drawn` is the file's as it was last fetched (text in it that the file's does not count: a link holding a field's code, a tracked insertion): waiting for another is in vain. */
  function isDrawnAsFetched(block: number, drawn: string): boolean {
    const html = fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.html : undefined
    if (html === undefined) return false
    return htmlText(html) === drawn
  }
  function elementOfHtml(html: string): Element {
    const fetched = hostWindow.document.createElement('template')      // inert: no picture in it loads
    fetched.innerHTML = `<div>${html}</div>`
    return fetched.content.firstElementChild!
  }
  /** What a drawing of `html` shows. */
  const htmlText = (html: string): string => domText(elementOfHtml(html))

  /** Both ends of a range to delete or replace, checked against the file (no edit is made); refused as the edit would be. `waited`: the range as it waits, told of an end that is another. */
  async function checkRange(start: Place, end: Place, waited?: WaitingRange): Promise<[Place, Place]> {
    // a selection ending in body-level markup (the final section break) ends at the paragraph before's end
    if (kindAt(end.block) === 'other') {
      const previous = previousParagraph(end.block)
      if (previous < start.block) throw new RefusedEdit()
      end = { block: previous, offset: (await session.paragraphText(previous)).length, places: ALL_PLACES, inModel: true, ...(end.isDocumentEdge ? { isDocumentEdge: true } : {}) }
      if (waited) waited.places = [start, end]
    }
    const selected = shownBetween(start, end)
    if (end !== start) await checkEditable(end, !samePlace(start, end))
    await checkEditable(start)
    if (shownBetween(start, end) !== selected) throw new RefusedAsNotDrawn()      // what was selected is another text in the file
    if (end.isLost) throw new RefusedAsChanged()
    return [start, end]
  }

  const textAt = (place: Place, keepsCodes = false) => whereItIs(place, (block) => session.paragraphText(block, keepsCodes))

  /** The text block `block` is to show for a caret placed in it; undefined: not a text block (a table the service does not edit too). */
  async function textOfCaretBlock(block: number): Promise<string | undefined> {
    const kind = kindAt(block)
    if (kind !== undefined && !isTextKind(kind)) return undefined
    const isTable = kind !== 'paragraph'
    try {
      // (the text a key typed next needs, so that it is known then)
      try { return await session.paragraphText(block) } catch (error) {
        if (!formatRefusal(error)) throw error
        return await session.paragraphText(block, true)      // a field in it: no key is typed there, a caret stands there
      }
    } catch (error) {
      if (!isTable) throw error
      console.warn('[FastDocView] a table\'s text is not read: the caret goes to its start', { block, error })
      return undefined
    }
  }

  /** The service refused a format / style / table edit: its reason shown; other errors go on to the usual message. */
  function formatRefusal(error: unknown, message: 'refused' | 'refusedTable' | 'refusedInsertTable' = 'refused'): string | null {
    if (!isEditRefused(error)) return null
    const reason = editRefusalReason(error)
    return documentRefusal(error, t) ?? t(`fastDocView.formatBar.${message}`, { reason: t(`fastDocView.formatBar.refusedReason.${reason}`) })
  }

  return { documentEnd, placeOfEdge, isNothing, ofSelected, isEmptyRange, nextParagraph, previousParagraph, checkEditable, placeInFile, placeToFormat, placeToLookAt, copyEnds,
    isDrawnAsFetched, elementOfHtml, htmlText, checkRange, textAt, textOfCaretBlock, formatRefusal }
}
