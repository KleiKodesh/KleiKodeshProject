/**
 * One change of a paragraph's text (VS Code textModelEvents.ts IModelContentChange: rangeOffset, rangeLength, text), and how what
 * waits here - an action, a range, a caret - moves through one another view made before it.
 */
import { PARAGRAPH_MARK } from '@/features/notebooks/notebookDomText'
import { FAST_DOC_VIEW_DOCUMENT_EDGE, type FastDocViewEditAction, type FastDocViewStepChange } from '@/webview-host/notebooksApi'

/**
 * How many of the things with a place and no text (a picture, a note's mark) standing at an end of a range are before it (notebookDomText.ts placesBefore);
 * not told: none.
 */
export interface FastDocViewPlacesBefore { placesBefore?: number; endPlacesBefore?: number }
export interface FastDocViewTextChange extends FastDocViewPlacesBefore {
  offset: number; length: number; text: string
  /** Such things put in there, at the end of `text` (a note's mark). */
  things?: number
}

/**
 * A change over paragraphs: the text from `offset` of the edit's first block to `endOffset` of `endBlock` became `lines`, one paragraph
 * each (the same IModelContentChange, with line ends in its range or its text).
 */
export interface FastDocViewReplacedRange extends FastDocViewPlacesBefore { offset: number; endBlock: number; endOffset: number; lines: readonly string[] }

/** A replace's two ends in the text: the document's own edges are the start, and past whatever there is, of theirs. */
const replacedEnds = ({ offset, endOffset }: { offset: number; endOffset: number }) => ({ offset: offset === FAST_DOC_VIEW_DOCUMENT_EDGE ? 0 : offset, endOffset: endOffset === FAST_DOC_VIEW_DOCUMENT_EDGE ? Infinity : endOffset })

const placesOf = ({ placesBefore, endPlacesBefore }: FastDocViewPlacesBefore): FastDocViewPlacesBefore =>
  ({ ...(placesBefore !== undefined && { placesBefore }), ...(endPlacesBefore !== undefined && { endPlacesBefore }) })

/** What `action` replaced and by what; `joinedAt`: for a join, the end of its first paragraph and the number of its second one. Undefined: no text at one place, or not known. */
export function replacedBy(action: FastDocViewEditAction, joinedAt?: FastDocViewTextPlace): FastDocViewReplacedRange | undefined {
  switch (action.action) {
    case 'text': return { offset: action.offset, endBlock: action.block, endOffset: action.offset + action.length, lines: [action.text], ...placesOf(action) }
    case 'split': return { offset: action.offset, endBlock: action.block, endOffset: action.offset, lines: ['', ''], ...placesOf({ placesBefore: action.placesBefore, endPlacesBefore: action.placesBefore }) }
    case 'join': return joinedAt && { offset: joinedAt.offset, endBlock: joinedAt.block, endOffset: 0, lines: [''], ...placesOf({ placesBefore: joinedAt.places }) }
    case 'replace': return { ...replacedEnds(action), endBlock: action.endBlock, lines: action.lines, ...placesOf(action) }
    default: return undefined
  }
}

/** `action` as its answer says it was made: what a key with nothing selected took, a letter or a thing without one (neither: a field that is a range of text). */
export const madeAs = (action: FastDocViewEditAction, { deletedLength = 0, caretPlacesBefore, deletedEndPlacesBefore }: { deletedLength?: number; caretPlacesBefore?: number | null; deletedEndPlacesBefore?: number | null }): FastDocViewEditAction =>
  action.action !== 'deleteBeside' ? action
    : { action: 'text', block: action.block, offset: action.backward ? action.offset - deletedLength : action.offset, length: deletedLength, text: '',
      ...placesOf({ placesBefore: caretPlacesBefore ?? undefined, endPlacesBefore: deletedEndPlacesBefore ?? undefined }) }

/** The edits that leave the paragraphs' text as it is (a note's mark is no text of it: where it was put, thingPutBy tells). */
const KEEPS_TEXT = new Set<string>(['format', 'style', 'createStyle', 'updateStyle', 'paragraph', 'note', 'insertNote'])

/** What `action` does to its paragraphs' text: 'none', the one change of its one paragraph; undefined: more, or not told. `isInOneBlock`: its lines are paragraphs of one block (a table's cell). */
export function textChangeOf(action: FastDocViewEditAction, isInOneBlock = false): FastDocViewTextChange | 'none' | undefined {
  if (action.action === 'text') return { offset: action.offset, length: action.length, text: action.text, ...placesOf(action) }
  if (action.action === 'replace' && action.block === action.endBlock && (action.lines.length === 1 || isInOneBlock)) {
    const { offset, endOffset } = replacedEnds(action)
    return { offset, length: endOffset - offset, text: action.lines.join(PARAGRAPH_MARK), ...placesOf(action) }
  }
  // a typed list marker taken out of its paragraph
  if (action.action === 'paragraph' && action.deleteTextStart) return action.block === action.endBlock ? { offset: 0, length: action.deleteTextStart, text: '' } : undefined
  return KEEPS_TEXT.has(action.action) ? 'none' : undefined
}

/** What without a letter `action` put into its paragraph; undefined: nothing. */
export const thingPutBy = (action: FastDocViewEditAction): { block: number; change: FastDocViewTextChange } | undefined =>
  action.action === 'insertNote' ? { block: action.block, change: { offset: action.offset, length: 0, text: '', things: 1, placesBefore: action.placesBefore } } : undefined

/** The one change an undo or a redo tells it made (FastDocViewEditResult.stepText). */
export const stepChangeOf = (told: readonly FastDocViewStepChange[] | null | undefined): { block: number; change: FastDocViewTextChange } | undefined => {
  if (!told?.[0]) return undefined
  const { block, ...change } = told[0]
  return { block, change }
}

export const withTextChange = (text: string, { offset, length, text: inserted }: FastDocViewTextChange) =>
  text.slice(0, offset) + inserted + text.slice(offset + length)

/**
 * Where a caret at `offset` stands after `change` (VS Code: an empty selection's tracked range, oneCursor.ts _setTrackedRange with
 * AlwaysGrowsWhenTypingAtEdges, readSelectionFromMarkers taking its end; the end moved by intervalTree.ts nodeAcceptEdit): after
 * text put in right there, where it was in text replaced letter for letter, else at the end of what replaced the text around it.
 */
export function caretAfterTextChange(offset: number, change: FastDocViewTextChange): number {
  const start = change.offset, end = start + change.length, inserted = change.text.length
  const common = Math.min(change.length, inserted)
  if (offset < start || (change.length > 0 && offset === start)) return offset
  if (common > 0 && (offset < start + common || (offset === start + common && change.length > inserted))) return offset
  return offset < end ? start + inserted : offset + inserted - change.length
}

/** A place in one paragraph's text: at the same offset the one behind more of the things there comes later. */
interface PlaceInText { offset: number; places?: number }
const comesBefore = (a: PlaceInText, b: PlaceInText) => a.offset < b.offset || (a.offset === b.offset && (a.places ?? 0) < (b.places ?? 0))
const startOf = ({ offset, placesBefore }: FastDocViewTextChange): PlaceInText => ({ offset, places: placesBefore })
/** (a change that takes nothing ends where it starts) */
const endOf = ({ offset, length, placesBefore, endPlacesBefore }: FastDocViewTextChange): PlaceInText => ({ offset: offset + length, places: endPlacesBefore ?? (length === 0 ? placesBefore : undefined) })

/** caretAfterTextChange for a place beside things too: which of them are before it then. */
function placeAfterTextChange(place: PlaceInText, change: FastDocViewTextChange): PlaceInText {
  const start = startOf(change), end = endOf(change), takes = comesBefore(start, end)
  if (comesBefore(place, start) || (takes && !comesBefore(start, place))) return { offset: place.offset, places: place.places }
  const kept = change.text ? 0 : (start.places ?? 0) + (change.things ?? 0)      // (what stood before the text taken out stands before the place now, what was put in too)
  if (comesBefore(place, end)) return { offset: place.offset > change.offset ? caretAfterTextChange(place.offset, change) : change.offset + change.text.length, places: kept || undefined }
  const isAtEnd = place.offset === end.offset
  return { offset: place.offset + change.text.length - change.length, places: isAtEnd ? kept + (place.places ?? 0) - (end.places ?? 0) || (place.places === undefined ? undefined : 0) : place.places }
}

/**
 * `change` as it is made on the text `before` left (both told on the same text); null: both take or replace the same text. Text put in
 * where `before` put text goes after it, as the caret does; `isFirst`: `change` is the one that goes first there.
 */
export function movedTextChange(change: FastDocViewTextChange, before: FastDocViewTextChange, isFirst = false): FastDocViewTextChange | null {
  const start = startOf(change), end = endOf(change), otherStart = startOf(before), otherEnd = endOf(before)
  const isPoint = !comesBefore(start, end), isSamePoint = isPoint && !comesBefore(otherStart, otherEnd) && !comesBefore(start, otherStart) && !comesBefore(otherStart, start)
  if (isSamePoint ? isFirst : !comesBefore(otherStart, end)) return change
  // (typed inside text the other replaced: where its caret goes)
  if (comesBefore(start, otherEnd) && (!isPoint || isFirst)) return null
  const from = placeAfterTextChange(start, before), to = isPoint ? from : placeAfterTextChange(end, before)
  const { placesBefore: _start, endPlacesBefore: _end, ...text } = change
  return { ...text, offset: from.offset, ...placesOf({ placesBefore: from.places, endPlacesBefore: change.endPlacesBefore === undefined ? undefined : to.places }) }
}

/** `places`: how many of the things at `offset` that have no text are before it (FastDocViewPlacesBefore). */
export interface FastDocViewTextPlace { block: number; offset: number; places?: number }

/** An edit of another view, made before what waits here: blocks [first, oldLast] became [first, newLast]; `textIn`: what it did to a block's text in them (null: more than
 * one change of it, or not known); `replaced`: the one change over paragraphs it was (an Enter, a join, a paste), where told;
 * `isTextUnknown`: an undo or a redo of several changes, which may have put in or taken out what has no letter too. */
export interface FastDocViewSplice { first: number; oldLast: number; newLast: number; textIn: (block: number) => FastDocViewTextChange | 'none' | null; replaced?: FastDocViewReplacedRange; isTextUnknown?: boolean }

export const textChangeAt = (splice: FastDocViewSplice, block: number) =>
  block < splice.first || block > splice.oldLast ? 'none' : splice.textIn(block)

export const movedBlock = ({ oldLast, newLast }: FastDocViewSplice, block: number) =>
  block > oldLast ? block + newLast - oldLast : block > newLast ? newLast : block

const isBefore = (a: FastDocViewTextPlace, b: FastDocViewTextPlace) => a.block < b.block || (a.block === b.block && comesBefore(a, b))

/** The two ends of a change over paragraphs, the first `first` (one that takes nothing ends where it starts). */
function endsOf(first: number, { offset, endBlock, endOffset, placesBefore, endPlacesBefore }: FastDocViewReplacedRange): [FastDocViewTextPlace, FastDocViewTextPlace] {
  const isPoint = first === endBlock && offset === endOffset
  return [{ block: first, offset, places: placesBefore }, { block: endBlock, offset: endOffset, places: endPlacesBefore ?? (isPoint ? placesBefore : undefined) }]
}

/** caretAfterTextChange over paragraphs; null: inside text replaced by other text (which of its letters it stood at is not told). */
function caretAfterReplaced(first: number, replaced: FastDocViewReplacedRange, place: FastDocViewTextPlace): FastDocViewTextPlace | null {
  const { offset, endBlock, endOffset, lines } = replaced, [start, end] = endsOf(first, replaced)
  if (isBefore(place, start) || (isBefore(start, end) && !isBefore(start, place))) return place
  if (!isBefore(place, end)) {
    const isAtEnd = place.block === endBlock && place.offset === endOffset, kept = lines.length === 1 && !lines[0] ? start.places ?? 0 : 0
    return { block: first + lines.length - 1, offset: (lines.length === 1 ? offset : 0) + lines.at(-1)!.length + place.offset - endOffset,
      places: isAtEnd ? kept + (place.places ?? 0) - (end.places ?? 0) || undefined : place.places }
  }
  return lines.length === 1 && !lines[0] ? start : null
}

/** Where a caret stands after the edit; null: not known. */
export function followedPlace(splice: FastDocViewSplice, { block, offset, places }: FastDocViewTextPlace): FastDocViewTextPlace | null {
  const change = textChangeAt(splice, block)
  if (change === null && splice.replaced) return caretAfterReplaced(splice.first, splice.replaced, { block, offset, places })
  return change === null ? null : { block: movedBlock(splice, block), ...(change === 'none' ? { offset, places } : placeAfterTextChange({ offset, places }, change)) }
}

/** The text `shown` of `place`'s paragraph as the edit left the paragraph the place is in now; undefined: not told. */
export function shownAfter(splice: FastDocViewSplice, place: FastDocViewTextPlace, shown: string, at: FastDocViewTextPlace | null = followedPlace(splice, place)): string | undefined {
  const change = textChangeAt(splice, place.block)
  if (change === 'none') return shown
  if (change) return withTextChange(shown, change)
  if (!splice.replaced) return shown
  const { offset, endBlock, endOffset, lines } = splice.replaced
  if (splice.first !== endBlock || lines.length === 1) return undefined
  return at?.block === place.block ? shown.slice(0, offset) + lines[0] : lines.at(-1)! + shown.slice(endOffset)
}

/**
 * Where the text of a range an edit is to replace is after the edit; null: not known, or it is not what it was. `isFirst`: at the same
 * place the range's edit goes first.
 */
export function followedRange(splice: FastDocViewSplice, start: FastDocViewTextPlace, end: FastDocViewTextPlace, isFirst = false): [FastDocViewTextPlace, FastDocViewTextPlace] | null {
  if (splice.replaced && start.block <= splice.oldLast && end.block >= splice.first) {
    const [from, to] = endsOf(splice.first, splice.replaced)
    const isPoint = !isBefore(start, end)
    if ((!isPoint || isFirst) && !isBefore(from, end)) return [start, end]
    if (!isPoint && isBefore(start, to)) return null
    const at = followedPlace(splice, start), after = followedPlace(splice, end)
    return at && after && [at, after]
  }
  const from = followedPlace(splice, start), to = followedPlace(splice, end)
  if (!from || !to) return null
  const atStart = textChangeAt(splice, start.block), atEnd = textChangeAt(splice, end.block)
  if (start.block !== end.block) {
    if ((atStart && atStart !== 'none' && atStart.offset + atStart.length > start.offset) || (atEnd && atEnd !== 'none' && atEnd.offset < end.offset)) return null
    // (text put in right at its end is no part of it)
    return [from, atEnd && atEnd !== 'none' && atEnd.offset === end.offset && comesBefore(startOf(atEnd), end) ? to : { ...to, offset: end.offset, places: end.places }]
  }
  if (!atStart || atStart === 'none' || !isBefore(start, end)) return [from, to]
  const range = movedTextChange({ offset: start.offset, length: end.offset - start.offset, text: '', placesBefore: start.places, endPlacesBefore: end.places }, atStart)
  return range && [{ ...from, offset: range.offset, places: range.placesBefore }, { ...to, offset: range.offset + range.length, places: range.endPlacesBefore }]
}

export interface FastDocViewSelectionEnd extends FastDocViewTextPlace { isEmptied?: true }
/**
 * Where a caret (`start` and `end` the same) or a selection the user made after the edit was pressed is, the page not showing it yet: the letters
 * selected that are left, with what the edit put in between them; none left: a caret after what replaced them, `isEmptied`. Null: what the edit did is not told.
 */
export function followedSelection(splice: FastDocViewSplice, start: FastDocViewTextPlace, end: FastDocViewTextPlace): [FastDocViewSelectionEnd, FastDocViewSelectionEnd] | null {
  const block = [start.block, end.block].find((one) => textChangeAt(splice, one) !== 'none')
  const change = block === undefined ? 'none' : textChangeAt(splice, block)
  if (change === null && !splice.replaced) return null
  if (change === 'none') return [followedPlace(splice, start)!, followedPlace(splice, end)!]
  const [from, to]: [FastDocViewTextPlace, FastDocViewTextPlace] = change ? [{ block: block!, ...startOf(change) }, { block: block!, ...endOf(change) }] : endsOf(splice.first, splice.replaced!)
  const after = followedPlace(splice, to)!, moved = (place: FastDocViewTextPlace) => followedPlace(splice, place) ?? after
  if (!isBefore(start, end)) return [moved(start), moved(end)]
  const isStartTaken = !isBefore(start, from) && isBefore(start, to)
  if (isStartTaken && !isBefore(to, end)) return [{ ...after, isEmptied: true }, { ...after, isEmptied: true }]
  return [isStartTaken ? after : moved(start), !isBefore(from, end) ? end : isBefore(to, end) ? moved(end) : from]
}

/** The edits made at places in the text, not on whole paragraphs. */
const AT_PLACES = new Set<string>(['text', 'deleteBeside', 'replace', 'split', 'join', 'insertTable', 'insertNote', 'format', 'table', 'splitCell'])

/** `action` as it is made after the edit (the same object when nothing in it moves); null: its place is not known, or both take the same letters. */
export function movedAction(splice: FastDocViewSplice, action: FastDocViewEditAction): FastDocViewEditAction | null {
  if (!('block' in action)) return action
  // a replace to the document's own edge takes all that stands there, and is told as one still
  const isFromEdge = action.action === 'replace' && action.offset === FAST_DOC_VIEW_DOCUMENT_EDGE, isToEdge = action.action === 'replace' && action.endOffset === FAST_DOC_VIEW_DOCUMENT_EDGE
  const offset = isFromEdge ? 0 : 'offset' in action ? action.offset : 0
  const placesBefore = 'placesBefore' in action ? action.placesBefore : undefined, endPlacesBefore = 'endPlacesBefore' in action ? action.endPlacesBefore : undefined
  const start: FastDocViewTextPlace = { block: action.block, offset, places: placesBefore }
  const end: FastDocViewTextPlace = { block: 'endBlock' in action ? action.endBlock : action.block, places: endPlacesBefore,
    offset: isToEdge ? Infinity : 'endOffset' in action ? action.endOffset : action.action === 'text' ? offset + action.length : offset }
  // paragraphs added or taken away among its own (a join takes the next one too): which are its own is known only where the place is told
  const last = action.action === 'join' ? end.block + 1 : end.block
  if (splice.newLast !== splice.oldLast && splice.first <= last && splice.oldLast >= start.block && !(splice.replaced && AT_PLACES.has(action.action))) return null
  let places: readonly [FastDocViewTextPlace, FastDocViewTextPlace] | null
  let edits: number[] | undefined
  switch (action.action) {
    case 'text': case 'replace':
      places = followedRange(splice, start, end)
      break
    case 'replaceEach': {
      edits = []
      for (let at = 0; at < action.places.length; at += 4) {
        const [fromBlock, from, toBlock, to] = action.places.slice(at, at + 4) as [number, number, number, number]
        const range = followedRange(splice, { block: fromBlock, offset: from }, { block: toBlock, offset: to })
        if (!range) return null
        edits.push(range[0].block, range[0].offset, range[1].block, range[1].offset)
      }
      places = [{ ...start, block: movedBlock(splice, start.block) }, { ...end, block: movedBlock(splice, end.block) }]
      break
    }
    case 'deleteBeside': {
      if (action.backward && placesBefore) {      // the thing before the key
        const at = followedPlace(splice, start)
        places = at && [at, at]
        break
      }
      // the letter beside the key, whatever was typed right there since: its unit nearest the key (no edit stands inside a letter of two)
      const letter = [action.offset - (action.backward ? 1 : 0), action.offset + (action.backward ? 0 : 1)].map((offset) => ({ block: action.block, offset })) as [FastDocViewTextPlace, FastDocViewTextPlace]
      const range = followedRange(splice, ...letter)
      if (!range || range[0].block !== range[1].block || range[1].offset - range[0].offset !== 1) return null
      const at = range[action.backward ? 1 : 0]
      places = [at, at]
      break
    }
    case 'join': {
      // the end of its paragraph; gone when the other took it out
      if (splice.replaced && splice.first <= action.block && action.block < splice.replaced.endBlock) return null
      const at = followedPlace(splice, { block: action.block, offset: Infinity })?.block ?? movedBlock(splice, action.block)
      places = [{ block: at, offset: 0 }, { block: at, offset: 0 }]
      break
    }
    case 'split': case 'insertTable': case 'insertNote': case 'format': case 'replacePlain': case 'table': case 'splitCell': {
      const from = followedPlace(splice, start), to = followedPlace(splice, end)
      places = from && to && [from, to]
      break
    }
    default: {
      // whole paragraphs: their offsets name a cell's paragraph, or nothing
      const change = textChangeAt(splice, start.block)
      if (action.action === 'paragraph' && action.deleteTextStart && change !== 'none' && !(change && change.offset >= action.deleteTextStart)) return null
      places = [start, end].map((place) => followedPlace(splice, place) ?? { ...place, block: movedBlock(splice, place.block) }) as [FastDocViewTextPlace, FastDocViewTextPlace]
    }
  }
  if (!places) return null
  const [from, to] = places
  const isSame = (a: FastDocViewTextPlace, b: FastDocViewTextPlace) => a.block === b.block && a.offset === b.offset && (a.places ?? 0) === (b.places ?? 0)
  if (isSame(from, start) && isSame(to, end) && !edits?.some((value, at) => value !== (action as { places: number[] }).places[at])) return action
  return {
    ...action, block: from.block,
    ...('offset' in action ? { offset: isFromEdge ? FAST_DOC_VIEW_DOCUMENT_EDGE : from.offset } : {}),
    ...('endBlock' in action ? { endBlock: to.block } : {}),
    ...('endOffset' in action ? { endOffset: isToEdge ? FAST_DOC_VIEW_DOCUMENT_EDGE : to.offset } : {}),
    ...(action.action === 'text' ? { length: to.offset - from.offset } : {}),
    ...(placesBefore !== undefined ? { placesBefore: from.places ?? 0 } : {}),
    ...(endPlacesBefore !== undefined ? { endPlacesBefore: to.places ?? 0 } : {}),
    ...(edits ? { places: edits } : {}),
  } as FastDocViewEditAction
}

/**
 * The edit `splice` as it comes to what the page shows after `own`, an edit of this view's the page drew and the file does not have yet
 * (both told on the same text; the other's text goes first where both put some in). `joinedAt`: for a join, the length of its first
 * paragraph and the number of its second one.
 */
export function spliceAfter(splice: FastDocViewSplice, own: FastDocViewEditAction, joinedAt?: FastDocViewTextPlace): FastDocViewSplice {
  const made = replacedBy(own, joinedAt)
  if (splice.replaced && made && 'block' in own) {
    const { lines } = splice.replaced
    const oldLast = made.endBlock, newLast = own.action === 'join' ? oldLast - 1 : own.block + made.lines.length - 1
    const range = followedRange({ first: own.block, oldLast, newLast, textIn: () => null, replaced: made }, ...endsOf(splice.first, splice.replaced), true)
    if (range) return { first: range[0].block, oldLast: range[1].block, newLast: range[1].block + splice.newLast - splice.oldLast, textIn: () => null,
      replaced: { offset: range[0].offset, endBlock: range[1].block, endOffset: range[1].offset, lines, ...placesOf({ placesBefore: range[0].places, endPlacesBefore: range[1].places }) } }
  }
  splice = { ...splice, replaced: undefined }      // both changed the same text: only the blocks are known
  if (own.action === 'text') {
    const change = textChangeAt(splice, own.block)
    if (!change || change === 'none') return splice
    const after = movedTextChange(change, own, true)
    return { ...splice, textIn: (block) => block === own.block ? after : splice.textIn(block) }
  }
  if (own.action !== 'split' && own.action !== 'join' && own.action !== 'replace') return splice
  const lines = own.action === 'split' ? ['', ''] : own.action === 'join' ? [''] : own.lines
  const start = { block: own.block, offset: own.action === 'join' ? joinedAt?.offset ?? 0 : own.offset }
  const end = own.action === 'replace' ? { block: own.endBlock, offset: own.endOffset } : own.action === 'join' ? { block: joinedAt?.block ?? own.block + 1, offset: 0 } : start
  const added = own.action === 'join' ? -1 : lines.length - 1 - (end.block - start.block)      // (a join: what stands between the two stays)
  if (splice.first > end.block) return { first: splice.first + added, oldLast: splice.oldLast + added, newLast: splice.newLast + added, textIn: (block) => splice.textIn(block - added) }
  if (splice.oldLast < start.block) return splice
  const at = (block: number, change: FastDocViewTextChange | 'none'): FastDocViewSplice => ({ first: block, oldLast: block, newLast: block, textIn: () => change })
  const change = splice.first === splice.oldLast && splice.first === splice.newLast ? splice.textIn(splice.first) : null
  if (change === 'none') return at(start.block, 'none')
  if (change) {
    if (splice.first === start.block && change.offset + change.length <= start.offset) return splice
    if (splice.first === end.block && change.offset >= end.offset)
      return at(start.block + lines.length - 1, { ...change, offset: change.offset - end.offset + lines.at(-1)!.length + (lines.length === 1 ? start.offset : 0),
        ...(made && change.offset === end.offset && change.placesBefore !== undefined && { placesBefore: caretAfterReplaced(own.block, made, { block: end.block, ...startOf(change) })?.places ?? 0 }) })
    // in what the own edit takes out
    if ((splice.first > start.block || change.offset >= start.offset) && (splice.first < end.block || change.offset + change.length <= end.offset)) return at(start.block, 'none')
  }
  const oldLast = Math.max(splice.oldLast + added, start.block + lines.length - 1)
  return { first: Math.min(splice.first, start.block), oldLast, newLast: oldLast + splice.newLast - splice.oldLast, textIn: () => null }
}

/**
 * What made paragraphs [first, newLast] of the paragraphs that said `was`, one change (an undo: which paragraphs alone is told): what is the
 * same at both ends is kept, `caret` (where the undo left it) at the change's end among letters alike (the splice of the paragraphs in between alone). Reads at most one paragraph more than there were, from each end.
 */
export async function replacedBetween(first: number, was: readonly string[], newLast: number, read: (block: number) => Promise<string>, caret?: FastDocViewTextPlace): Promise<FastDocViewSplice> {
  const now = newLast - first + 1, some = Math.min(now, was.length + 1)
  const before = was.join('\n')
  const at = async (from: number) => (await Promise.all(Array.from({ length: some }, (_, index) => read(from + index)))).join('\n')
  const head = await at(first), tail = some === now ? head : await at(newLast - some + 1)
  // what comes after the caret, when it was there before
  const line = caret ? caret.block - (first + now - some) : -1
  const after0 = line < 0 || line >= some ? undefined : tail.split('\n').slice(line).join('\n').slice(caret!.offset)
  const known = after0 !== undefined && before.endsWith(after0) ? after0.length : undefined
  let start = 0
  const mostStart = known === undefined ? Infinity : Math.min(before.length - known, some === now ? head.length - known : Infinity)
  while (start < mostStart && start < before.length && start < head.length && before[start] === head[start]) start++
  let end = known ?? 0
  const most = Math.min(before.length - start, some === now ? head.length - start : tail.length)
  while (end < most && before[before.length - 1 - end] === tail[tail.length - 1 - end]) end++
  const placeIn = (text: string, offset: number) => {
    const lines = text.slice(0, offset).split('\n')
    return { line: lines.length - 1, offset: lines.at(-1)!.length }
  }
  const from = placeIn(before, start), to = placeIn(before, before.length - end), after = placeIn(tail, tail.length - end)
  const lines = Array.from({ length: now - some + after.line - from.line + 1 }, () => '')
  // (only the last one's length is asked: where what comes after it stands)
  lines[lines.length - 1] = tail.slice(tail.length - end - (after.offset - (lines.length === 1 ? from.offset : 0)), tail.length - end)
  const block = first + from.line, oldLast = first + to.line, change = { offset: from.offset, length: to.offset - from.offset, text: lines[0]! }
  return { first: block, oldLast, newLast: block + lines.length - 1, textIn: () => block === oldLast && lines.length === 1 ? change : null,
    replaced: { offset: from.offset, endBlock: oldLast, endOffset: to.offset, lines } }
}

/** `next`, made on the text `between` that `change` left, and `change` as one; null: at two places. */
export function joinedTextChange(change: FastDocViewTextChange, next: FastDocViewTextChange, between: string): FastDocViewTextChange | null {
  const end = change.offset + change.text.length, nextEnd = next.offset + next.length
  if (next.offset > end || nextEnd < change.offset) return null
  const from = Math.min(change.offset, next.offset), to = Math.max(end, nextEnd)
  return { offset: from, length: to - from - change.text.length + change.length, text: between.slice(from, next.offset) + next.text + between.slice(nextEnd, to) }
}

/** The change that made `text` of `was`: where they differ; with `caret`, where the change left it, the letters put in before it or taken out at it (one letter among its like). */
export function textChangeBetween(was: string, text: string, caret?: number): FastDocViewTextChange {
  const added = text.length - was.length
  if (caret !== undefined && added > 0 && caret >= added && text.slice(0, caret - added) + text.slice(caret) === was)
    return { offset: caret - added, length: 0, text: text.slice(caret - added, caret) }
  if (caret !== undefined && added < 0 && was.slice(0, caret) + was.slice(caret - added) === text) return { offset: caret, length: -added, text: '' }
  let start = 0
  while (start < text.length && start < was.length && text[start] === was[start]) start++
  let end = 0
  while (end < text.length - start && end < was.length - start && text[text.length - 1 - end] === was[was.length - 1 - end]) end++
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? was[start] ?? '')) start--
  if (end > 0 && /[\uDC00-\uDFFF]/.test(text[text.length - end] ?? '')) end--
  return { offset: start, length: was.length - start - end, text: text.slice(start, text.length - end) }
}
