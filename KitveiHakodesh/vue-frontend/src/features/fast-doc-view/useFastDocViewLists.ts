/** Lists while typing: the keys of a list item (Enter, Tab, Backspace at its start), and a marker typed as text that begins a list. */
import type { Place, CaretFormat } from './fastDocViewCaretState'
import type { CapturedSelection, WaitingRange } from './fastDocViewEditorParts'
import { RefusedAsChanged, RefusedEdit } from './fastDocViewEditing'
import { showToast } from '@/composables/useToast'
import { FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR } from './fastDocViewEditableParts'
import { whereItIs, samePlace } from './fastDocViewPlaces'
import { LONGEST_TYPED_LIST_MARKER, typedListMarker } from './fastDocViewTypedLists'
import { UNLABELLED_ITEM_ATTRIBUTE, domText } from '@/features/notebooks/notebookDomText'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewListsFunctions {
  isListItem: (block: number) => Promise<boolean>
  leaveList: (block: number) => Promise<Place>
  isEmptySectionEnd: (root: Element) => boolean
  isEmptyListItem: (block: number) => Promise<boolean>
  listFromMarker: (at: Place) => Promise<Place>
  enterAt: (at: Place, look?: CaretFormat | null) => Promise<Place>
  isListItemKey: (type: string, at: Place) => boolean
}

export function useFastDocViewLists({
  session, fastDocument, hostWindow, caretState, nextFrame, kindAt, blockElement, opensNow, opensOf, previousParagraph, formatRefusal, rangeOf, textKnownHere,
  viewSent, bringIn, editHere, waiting, replace, replaceLines, follow, commandRangeOf, modelRangeFor, caretMoves, leftPlaces, run, stepCell, captureSelection, inTurn,
  drawingsOf, restoreSelection, formatPlaces, caretFormatAt, caretFormatFields,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'hostWindow' | 'caretState' | 'nextFrame' | 'kindAt' | 'blockElement' | 'opensNow' | 'opensOf' | 'previousParagraph' | 'formatRefusal' |
  'rangeOf' | 'textKnownHere' | 'viewSent' | 'bringIn' | 'editHere' | 'waiting' | 'replace' | 'replaceLines' | 'follow' | 'commandRangeOf' | 'modelRangeFor' |
  'caretMoves' | 'leftPlaces' | 'run' | 'stepCell' | 'captureSelection' | 'inTurn' | 'drawingsOf' | 'restoreSelection' | 'formatPlaces' | 'caretFormatAt' |
  'caretFormatFields'>) {
  /** Paragraph `block` is a list item (asked from the service: only on a key that may act on the item). */
  async function isListItem(block: number): Promise<boolean> {
    const kind = kindAt(block)
    if (kind !== undefined && kind !== 'paragraph') return false
    return !!(await session.paragraphLooks?.(block))?.listKind
  }

  /** Paragraph `block` leaves its list (its text stays): one edit, one undo step. */
  async function leaveList(block: number): Promise<Place> {
    const [at] = follow({ block, offset: 0 })
    await editHere({ action: 'paragraph', block, offset: 0, endBlock: block, endOffset: 0, list: 'none' })
    return at
  }

  /**
   * Tabs pressed one after another on one selection: the keys still waiting act on the selection the first one had, not on
   * a drawing being redrawn. `range`: its places; `isOver`: it held no list item, so the first Tab replaced it.
   */
  interface LevelTabs { target: CapturedSelection; range: [Place, Place] | null; isOver: boolean }
  /** The last Tab over a selection (`acts`: userActs at its key), until the selection is back. */
  let levelTabs: { tabs: LevelTabs; acts: number } | null = null
  /**
   * Waits until the drawn rows `blocks` show the labels of the file as it is now (several level changes may be on their
   * way: the first redraw is not the last, and a later one would take the selection with it); a key or a click ends it.
   * `before`: their drawings when the keys were pressed; a label that stays as it was (a plain paragraph, a bullet) tells
   * nothing, so the drawing must change too - up to a second, as it may not (an item at its last level).
   * A row not drawn is brought into view first; a virtual selection (select all) waits for its drawn ends only.
   */
  async function levelsDrawn(target: CapturedSelection, range: [Place, Place], before: (string | null)[], acts: number, sent: number): Promise<void> {
    // (the Pages view's clean text may draw a label without its period)
    const label = (element: Element | null) => (element?.querySelector('.list-marker')?.textContent ?? '').replace(/\./g, '')
    const isDrawn = (block: number) => {
      const element = blockElement(block)
      if (!element) return !!target.selected
      const html = fastDocument.isBlockFresh(block) ? fastDocument.blockAt(block)?.html : undefined
      if (html === undefined) return false
      const held = hostWindow.document.createElement('template')      // inert: no picture in it loads
      held.innerHTML = html
      return label(element) === label(held.content.firstElementChild)
    }
    const waited: WaitingRange = { places: range, isLoose: true }
    waiting.add(waited)
    try {
      for (let tries = 0; tries < 300 && caretState.userActs === acts; tries++) {
        await nextFrame()
        const blocks = range.map(({ block }) => block)
        if (blocks.every(isDrawn) && (tries >= 60 || drawingsOf(blocks).some((html, index) => html !== null && html !== before[index]))) return
        if (tries === 0 && !target.selected && viewSent() === sent && !blockElement(blocks[0]!)) bringIn(blocks[0]!)
      }
    } finally { waiting.delete(waited) }
  }
  /**
   * Tab / Shift+Tab over a selection of several paragraphs, or of one item from its start: every list item in it moves a
   * level, one edit and one undo step, the selection kept; plain paragraphs between stay (LibreOffice docnum.cxx
   * SwDoc::NumUpDown changes the nodes with a list rule alone; what Word does with them: no source found). An item at its
   * first / last level stays there (LibreOffice then changes none). False: no list item in it, nothing was changed.
   */
  async function changeListLevels(target: CapturedSelection, range: [Place, Place], steps: number, acts: number, sent: number): Promise<boolean> {
    const [start, end] = range
    let last = end.block      // a paragraph the selection only comes to as well (docnum.cxx SwDoc::NumUpDown goes to the end's node)
    if (last > start.block && kindAt(last) === 'other') last = Math.max(start.block, previousParagraph(last))
    // a table alone has no item to move (the service refuses it)
    if (last === start.block && (kindAt(last) ?? 'paragraph') !== 'paragraph') return false
    const before = drawingsOf([start.block, end.block])
    // (what an undo and a redo select again: to the end of the last paragraph taken)
    const [first, final] = follow({ ...start }, last === end.block ? { ...end } : { block: last, offset: 0 })
    if (last !== end.block && kindAt(last) !== 'table') final.offset = (await session.paragraphText(last, true)).length
    if (first.isLost || final.isLost) throw new RefusedAsChanged()
    try {
      const result = await editHere({ action: 'paragraph', ...formatPlaces(first, final), indentSteps: steps, listItemsOnly: true })
      if (!result.hasListItem) return false
    } catch (error) {
      const refusal = formatRefusal(error)
      if (!refusal) throw error
      showToast(refusal, { variant: 'error', duration: 6000 })
    }
    void levelsDrawn(target, range, before, acts, sent).then(() => restoreSelection(target, range, null, acts, sent))
      .catch((error) => console.error('[FastDocView] putting the selection back after a list level change failed', { range, error }))
      .finally(() => { if (levelTabs?.acts === acts) levelTabs = null })      // a later Tab keeps it
    return true
  }

  /** The item shows nothing but its label (and the section break it ends): no text, and no part the text does not count (a picture, a note's mark, a field, a link). */
  function showsOnlyItsLabel(root: Element): boolean {
    const copy = root.cloneNode(true) as Element
    for (const label of copy.querySelectorAll('.list-marker, .section-break')) label.remove()
    return !copy.querySelector(FAST_DOC_VIEW_DRAWN_ONLY_SELECTOR) && (copy.textContent ?? '').replace(/[\s\u200b]/g, '') === ''
  }
  /** Paragraph `block` is an empty list item (its drawing from the file read when its text is empty: one block). */
  async function isEmptyListItem(block: number): Promise<boolean> {
    if ((await session.paragraphText(block)) !== '' || !(await isListItem(block))) return false
    let html: string | undefined
    for (let tries = 0; html === undefined && tries < 2; tries++) {
      try {
        html = (await fastDocument.readBlocks(block, 1))[0]?.html
      } catch (error) {
        // the copy changed meanwhile (a save replaced it): once more when that is done; failing again, an ordinary Enter - never a lost key
        if (tries > 0) console.warn('[FastDocView] an empty list item could not be read: Enter makes a paragraph', { block, error })
        else await session.settled()
      }
    }
    if (html === undefined) return false
    const drawn = hostWindow.document.createElement('template')      // inert: no picture in it loads
    drawn.innerHTML = `<div>${html}</div>`
    return showsOnlyItsLabel(drawn.content.firstElementChild!)
  }

  /** Enter at a caret: on an empty list item the list ends there (LibreOffice edtwin.cxx KEY_RETURN -> NumOff), else a new paragraph. */
  async function enterAt(at: Place, look = caretFormatAt(at)): Promise<Place> {
    // a caret format set here (Ctrl+B, then Enter) goes in the same edit: the service puts it on the marks (DocxParagraphEnter)
    if (look) caretState.caretFormat = null
    if (at.offset === 0 && await whereItIs(at, isEmptyListItem)) return leaveList(at.block)
    if (!look) return replaceLines(at, at, ['', ''])
    // the look goes at a place of the text (DocxParagraphEnter): select all of an empty document names its edges, which are no such place
    const place = { ...at }
    delete place.isDocumentEdge
    return replaceLines(place, place, ['', ''], undefined, caretFormatFields(look))
  }

  /**
   * A Space just typed, the caret at `at`: a list marker before it, in a paragraph that is no list item, becomes the list
   * (fastDocViewTypedLists.ts) - an edit of its own, so one undo gives the typed text back. The caret after it.
   */
  async function listFromMarker(at: Place): Promise<Place> {
    if (at.offset > LONGEST_TYPED_LIST_MARKER || !session.paragraphLooks || kindAt(at.block) === 'table') return at      // no lists in cells
    const list = typedListMarker((await session.paragraphText(at.block)).slice(0, at.offset))
    if (!list || await whereItIs(at, isListItem)) return at
    const [start] = follow({ block: at.block, offset: 0 })
    try {
      await editHere({ action: 'paragraph', block: at.block, offset: 0, endBlock: at.block, endOffset: 0, list, deleteTextStart: at.offset })
    } catch (error) {
      if (!formatRefusal(error)) throw error
      console.warn('[FastDocView] a typed list marker stays text: the list was refused', { at, error })
      return at
    }
    caretState.lastTyping = null      // typing after it is a new undo step
    caretState.modelTypedTo = null
    return start
  }

  /** The drawn row is an empty paragraph that ends a section: a list item there shows no label (Word: it gets no number), only the file tells it is one
   * (LibreOffice edtwin.cxx KEY_RETURN too asks the paragraph's rule, GetNumRuleAtCurrCursorPos, not its label). */
  const isEmptySectionEnd = (root: Element) => !!root.querySelector('.section-break') && showsOnlyItsLabel(root)

  /** Nothing of the paragraph is before it, a picture or the like either (LibreOffice crsrsh.cxx SwCursorShell::IsSttOfPara: the content index, where such a thing is a character). */
  const isAtStart = ({ offset, places }: Place) => offset === 0 && !places

  /** The drawn caret is in a list item (or a paragraph that may be one: isEmptySectionEnd) and `type` acts on the item: Backspace at its start, Enter when it is empty. */
  function isListItemKey(type: string, at: Place): boolean {
    if (!isAtStart(at) || (type !== 'insertParagraph' && type !== 'deleteContentBackward' && type !== 'deleteWordBackward')) return false
    const element = blockElement(at.block)
    if (!element || !(element.querySelector(`.list-marker, [${UNLABELLED_ITEM_ATTRIBUTE}]`) || isEmptySectionEnd(element))) return false
    const typed = caretState.typing
    return type !== 'insertParagraph' || ((typed?.block === at.block ? typed.text : textKnownHere(at.block) ?? domText(element)) === '' && showsOnlyItsLabel(element))
  }

  /** Tab / Shift+Tab: the levels of the list items selected, the next cell of a table, else a tab over the selection. */
  function tabKey(back: boolean): void {
    const acts = caretState.userActs, sent = viewSent()      // this key's own counts, also when its turn comes later
    inTurn(() => {
      const left = leftPlaces()
      if (left) { tabAt(left, back); return }
      const again = levelTabs?.acts === acts - 1 ? levelTabs.tabs : null
      const target = again?.target ?? captureSelection()
      const tabs: LevelTabs | null = again ?? (target && { target, range: null, isOver: false })
      levelTabs = tabs && { tabs, acts }
      const queuedMoves = caretMoves()
      run(async () => {
        const selected = tabs && !tabs.isOver ? tabs.target.selected : null
        const model = selected || tabs?.range ? null : modelRangeFor(queuedMoves)
        if (model?.[0].isLost) throw new RefusedAsChanged()
        const places = model ?? tabs?.range ?? (selected ? await rangeOf(selected) : commandRangeOf(await rangeOf(null)))
        if (!places) return null
        const reachesItems = places[0].block !== places[1].block || (isAtStart(places[0]) && places[1].offset > 0 && kindAt(places[0].block) !== 'table')
        if (tabs && !tabs.isOver && reachesItems) {
          tabs.range = [places[0], places[1]]
          if (await changeListLevels(tabs.target, tabs.range, back ? -1 : 1, acts, sent)) return null
        }
        // the selection is replaced (while its items change level a virtual one stays: a key typed meanwhile replaces all of it)
        if (tabs) {
          tabs.isOver = true
          tabs.range = null
          if (levelTabs?.acts === acts) levelTabs = null
        }
        if (selected) {
          if (selected.fate) selected.fate.isReplaced = true
          if (caretState.virtual?.fate === selected.fate) caretState.virtual = null
        }
        if (places[0].block === places[1].block && kindAt(places[0].block) === 'table') return stepCell(places, back, !!model)
        // at a list item's start: the item's level (LibreOffice edtwin.cxx KEY_TAB -> NumDown / NumUp), not a tab
        if (samePlace(places[0], places[1]) && isAtStart(places[0]) && await whereItIs(places[0], isListItem)) {
          await editHere({ action: 'paragraph', block: places[0].block, offset: 0, endBlock: places[0].block, endOffset: 0, indentSteps: back ? -1 : 1 })
          return places[0]
        }
        return replace(places[0], places[1], '\t', { ofSelection: true })
      }, false, { places: tabs?.range ?? tabs?.target.places ?? null, selected: tabs?.target.selected, isLoose: true }, tabs && !tabs.isOver ? tabs.target.opens ?? opensNow() : opensOf(null))
    }, true)
  }
  /** A Tab that waited while the user moved the caret on: made where it was pressed; over paragraphs or in a table (their selection would move the user's caret) refused and told. */
  function tabAt(places: [Place, Place], back: boolean): void {
    run(async () => {
      const [start, end] = places
      if (start.block !== end.block || kindAt(start.block) === 'table') throw new RefusedEdit()
      if (samePlace(start, end) && isAtStart(start) && await whereItIs(start, isListItem)) {
        await editHere({ action: 'paragraph', block: start.block, offset: 0, endBlock: start.block, endOffset: 0, indentSteps: back ? -1 : 1 })
        return start
      }
      return replace(start, end, '\t', { ofSelection: true })
    }, false, { places })
  }

  return { isListItem, leaveList, isEmptyListItem, enterAt, listFromMarker, isEmptySectionEnd, isListItemKey, tabKey }
}
