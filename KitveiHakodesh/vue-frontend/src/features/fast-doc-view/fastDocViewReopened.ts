import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { FastDocViewPlaceChanged } from './fastDocViewEditing'
import { caretAfterTextChanges, movedAction, movedBlock, replacedBy, shownAfter, spliceAfter, textChangeAt, textChangeOf, textChangesBetween, thingPutBy, withTextChanges, type FastDocViewSplice } from './fastDocViewTextChange'

/** The paragraphs a view had drawn when its file was opened again, side by side, by number: what each said, with the letters on their way and without them. */
export type DrawnBefore = ReadonlyMap<number, readonly string[]>
/** A paragraph as a view had it when its file was opened again. `typed`: its text with the letters on their way; `inFile`: without them; the two beside it: null: there was none, undefined: not drawn. `drawn`: it and those around it. `count`: the paragraphs there were. */
export interface ParagraphBefore { block: number; typed: string; inFile: string; before: string | null | undefined; after: string | null | undefined; drawn?: DrawnBefore; count: number }
/** What a view answers when its file is about to be opened again: the paragraphs it asks for, and those drawn as the file has them, of `count` (none: not known by the file's numbers). */
export interface ViewBefore { asked: ParagraphBefore[]; drawn?: DrawnBefore; count: number }
/** Where it is in the file opened again, and what it says there. */
export interface ParagraphNow { block: number; text: string }
/** By the number each had before; `now` null: not known where it is. Moved on with every edit made since (movedAgain); `isCut`: an Enter there, or a thing put in, was made since, or another view changed it. */
export type ParagraphsNow = ReadonlyMap<number, { readonly now: ParagraphNow | null; readonly isCut?: true }>

/**
 * That paragraph in the file as it is now, of `count` paragraphs; null: not known. VS Code's edits of a file read again leave the lines that are the same at its start and at its end
 * (modelService.ts _computeEdits): a paragraph of those has its old number, or the number moved by as many as there are more. Not the whole file is compared, but the paragraph and the two
 * beside it: its own text and one beside it the same; or both beside it, in a file of as many paragraphs (its own words were changed).
 * One of several alike side by side: alikeNow.
 */
export async function paragraphNow(was: ParagraphBefore, count: number, textOf: (block: number) => Promise<string | undefined>): Promise<ParagraphNow | null> {
  const textAt = async (block: number) => block < 0 || block >= count ? null : await textOf(block)
  if (was.before === was.inFile || was.after === was.inFile) {
    const block = await alikeNow(was.drawn ?? new Map(), was.block, was.count, count, textAt), text = block === null ? null : await textAt(block)
    return block === null || typeof text !== 'string' ? null : { block, text }
  }
  let best: ParagraphNow & { alike: number } | null = null, isOnly = true
  for (const block of new Set([was.block, was.block + count - was.count])) {
    const text = await textAt(block)
    if (typeof text !== 'string') continue
    const beside = [[await textAt(block - 1), was.before], [await textAt(block + 1), was.after]].filter(([now, then]) => then !== undefined && now === then).length
    const isOwn = text === was.typed || text === was.inFile, alike = isOwn && beside > 0 ? 2 + beside : beside === 2 && count === was.count ? 1 : 0
    if (alike === 0 || alike < (best?.alike ?? 0)) continue
    isOnly = alike !== best?.alike
    best = { block, text, alike }
  }
  return isOnly && best ? { block: best.block, text: best.text } : null
}

/**
 * Where paragraph `block` is that says the same as one beside it: its own number when all drawn from the first one up to it read as they did, else the one moved by as many as there are more when all from it on do
 * (modelService.ts _computeEdits: _commonPrefix goes first, _commonSuffix of what is left); null: neither, or nothing but paragraphs alike was compared and the file goes on beyond them.
 */
async function alikeNow(drawn: DrawnBefore, block: number, countBefore: number, count: number, textAt: (block: number) => Promise<string | null | undefined>): Promise<number | null> {
  const own = drawn.get(block)
  if (!own) return null
  const isSame = async (step: number, added: number) => {
    let tells = false
    for (let at = block; ; at += step) {
      const was = drawn.get(at)
      if (!was) return tells || at < 0 || at >= countBefore
      const now = await textAt(at + added)
      if (typeof now !== 'string' || !was.includes(now)) return false
      tells ||= !was.some((text) => own.includes(text))
    }
  }
  if (await isSame(-1, 0)) return block
  return await isSame(1, count - countBefore) ? block + count - countBefore : null
}
/** The paragraphs of `drawn` that say the same as one beside them, each where it is now (throughEdit takes them on). All are read at once, and only where there are such. */
export async function alikeParagraphs({ drawn, count: countBefore }: ViewBefore, count: number, textOf: (block: number) => Promise<string | undefined>): Promise<KnownParagraph[]> {
  const isAlike = (block: number) => [block - 1, block + 1].some((at) => drawn!.get(at)?.at(-1) === drawn!.get(block)!.at(-1))
  const alike = [...drawn?.keys() ?? []].filter(isAlike)
  if (alike.length === 0) return []
  const reads = new Map<number, Promise<string | undefined>>()
  const textAt = async (block: number) => {
    if (block < 0 || block >= count) return null
    if (!reads.has(block)) reads.set(block, textOf(block))
    return await reads.get(block)
  }
  for (const block of drawn!.keys()) for (const added of [0, count - countBefore]) void textAt(block + added)
  return await Promise.all(alike.map(async (block) => {
    const now = await alikeNow(drawn!, block, countBefore, count, textAt)
    return { was: block, ours: drawn!.get(block)!.at(-1)!, now, file: now === null ? '' : (await textAt(now))! }
  }))
}

/**
 * `drawn`, of `count` paragraphs, by the numbers of the file, which has not the `edits` the page has drawn and the letters it has not sent (`typing`): each taken back out of it, the last one first. No count of
 * the file's paragraphs and no texts where that is not told (a delete over several). Behind an Enter the letters before it are not told by their paragraph any more.
 */
export function withoutDrawnEdits(drawn: DrawnBefore, count: number, edits: readonly { action: FastDocViewEditAction; joinedAt?: { block: number; offset: number } }[], typing: { block: number; sentText: string } | null): Pick<ViewBefore, 'drawn' | 'count'> {
  const letters = (texts: readonly string[], from: number, to?: number) => texts.map((text) => text.slice(from, to))
  let rows = [...drawn].map(([at, texts]): [number, readonly string[]] => [at, [texts[0]!, typing?.block === at ? typing.sentText : texts[0]!]])
  for (const { action, joinedAt } of [...edits].reverse()) {
    if (action.action === 'text') {      // (what it took out is not told: then its paragraph is left out)
      const { block, offset, length, text } = action
      rows = rows.flatMap(([at, texts]) => at !== block ? [[at, texts]] : length === 0 && texts[1]!.startsWith(text, offset) ? [[at, [texts[0]!, texts[1]!.slice(0, offset) + texts[1]!.slice(offset + text.length)]]] : [])
    } else if (action.action === 'join' && joinedAt?.block === action.block + 1) {
      const { block } = action
      rows = rows.flatMap(([at, texts]) => at !== block ? [[at > block ? at + 1 : at, texts]] : [[at, letters(texts, 0, joinedAt.offset)], [at + 1, letters(texts, joinedAt.offset)]])
      count++
    } else if (action.action === 'split') {
      const { block } = action, [first, second] = [block, block + 1].map((half) => rows.find(([at]) => at === half)?.[1])
      rows = rows.flatMap(([at, texts]) => at === block + 1 ? [] : at !== block ? [[at > block ? at - 1 : at, texts]] : second ? [[at, first!.map((text, k) => text + second[k]!)]] : [])
      count--
    } else return { count }
  }
  return { drawn: new Map(rows), count }
}

/** The edit puts something in at a place and takes nothing out: a letter, an Enter, lines pasted at the caret, a note, a table. */
export function isPutIn(action: FastDocViewEditAction): boolean {
  if (action.action === 'split' || action.action === 'insertTable' || action.action === 'insertNote') return true
  if (action.action === 'text') return action.length === 0 && (action.placesBefore ?? 0) === (action.endPlacesBefore ?? 0)
  return (action.action === 'replace' || action.action === 'pasteBlocks') && action.block === action.endBlock && action.offset === action.endOffset && (action.placesBefore ?? 0) === (action.endPlacesBefore ?? 0)
    && !('isCell' in action && action.isCell)
}

/**
 * Where an edit puts something in (nothing taken out): its paragraph, the text it had when the edit was made (undefined: not known) and, of an empty one,
 * the known texts beside it, [block, text]; and the opening of the file it was made on.
 */
export interface PlaceOfEdit { block: number; text: string | undefined; beside: [number, string][]; opens: number; otherTexts: number }
/** An edit put in at a place whose turn has not come. `action`: as it is to be made on the file as it was open when it was given, with every edit made since; null: not known any more. */
export interface WaitingEdit { view: object; action: FastDocViewEditAction | null; place: PlaceOfEdit; isDrawn: boolean }

/** What `action`, put in at a place, does to the paragraphs, of which there are `added` more after it. */
export function spliceOf(action: FastDocViewEditAction & { block: number }, added: number): FastDocViewSplice {
  const change = textChangeOf(action), thing = thingPutBy(action)
  return { first: action.block, oldLast: action.block, newLast: action.block + added, textIn: () => thing ? thing.changes : change === undefined ? null : change === 'none' ? change : [change], replaced: added > 0 ? replacedBy(action) : undefined }
}

/** An edit of `madeIn` was made (null: what it did is not known): the other views' that wait are to be made on the text with it, each behind its view's own before it (useFastDocViewPlacesThroughEdits.ts moves the view's in the same way). */
export function moveWaiting(waiting: Iterable<WaitingEdit>, madeIn: object, splice: FastDocViewSplice | null): void {
  const comes = new Map<object, FastDocViewSplice | null>()
  for (const one of waiting) {
    if (one.view === madeIn) continue
    const now = comes.has(one.view) ? comes.get(one.view)! : splice, was = one.action
    one.action = was && now && movedAction(now, was)
    if (!was || !now || !one.action || !('block' in was) || !('block' in one.action)) { comes.set(one.view, null); continue }
    const { block } = one.action, { text, beside } = one.place
    one.place = { ...one.place, block, text: text === undefined || !('offset' in was) ? undefined : shownAfter(now, was, text),
      beside: beside.flatMap(([at, text]): [number, string][] => {
        const change = textChangeAt(now, at), moved = movedBlock(now, at)
        return change && Math.abs(moved - block) === 1 ? [[moved, change === 'none' ? text : withTextChanges(text, change)]] : []
      }) }
    comes.set(one.view, one.isDrawn ? spliceAfter(now, was) : now)
  }
}

/** A paragraph a view stood in as the file was opened again: its number (`was`) and text (`ours`) in the file as it was, and where it is and what it says in the file as it is, all with the edits made since. `now` null: not known where. */
export interface KnownParagraph { was: number; ours: string; now: number | null; file: string }
/**
 * The file was opened again, the one before being the `from`th opening: the paragraphs the view asked for (`paragraphs`: as it was told of them, `known`: for what it has still on its way), and how many more there are than before.
 * `isSameFile`: no other program wrote it (the service was started anew: its journal holds the edits it had taken).
 */
export interface OpenedAgain { from: number; paragraphs: Map<number, { now: ParagraphNow | null; isCut?: true }>; known: KnownParagraph[]; added: number; isSameFile: boolean }
/** An edit was made since: `before`: as it was given, on the file as it was (null: it was not); `now`: as it was made (null: the file opened had it already; 'unknown': what it did is not told). */
export function throughEdit(again: OpenedAgain, before: FastDocViewSplice | null, now: FastDocViewSplice | null | 'unknown'): void {
  if (now === 'unknown') {
    again.known = []
    for (const one of again.paragraphs.values()) one.isCut = true
    return
  }
  if (now) for (const one of again.paragraphs.values()) if (one.now) {
    if (textChangeAt(now, one.now.block) === null) one.isCut = true
    one.now = { ...one.now, block: movedBlock(now, one.now.block) }
  } else if (before && !now) one.isCut = true
  again.known = !before ? [] : again.known.flatMap((one): KnownParagraph[] => {
    const change = textChangeAt(before, one.was), was = movedBlock(before, one.was), at = now && one.now !== null ? movedBlock(now, one.now) : one.now
    if (change === 'none') return [{ ...one, was, now: at }]
    if (one.now === null) return now ? [{ ...one, was }] : []      // (it was there already, by its own text: found by that)
    const made = now && textChangeAt(now, one.now)
    if (change) return [{ was, ours: withTextChanges(one.ours, change), now: at, file: Array.isArray(made) ? withTextChanges(one.file, made) : one.file }]
    // an Enter: its two halves
    const cut = before.replaced?.offset, there = now?.replaced?.offset
    if (cut === undefined || there === undefined || before.first !== before.replaced!.endBlock || before.replaced!.endOffset !== cut || before.replaced!.lines.some((line) => line !== '') || before.replaced!.lines.length !== 2) return []
    return [{ was: one.was, ours: one.ours.slice(0, cut), now: one.now, file: one.file.slice(0, there) }, { was: one.was + 1, ours: one.ours.slice(cut), now: one.now + 1, file: one.file.slice(there) }]
  })
  if (before && !now) again.added -= before.newLast - before.oldLast      // (counted in it: it is no paragraph another program put in)
}
/** The copy open now, `count` paragraphs. `isTried`: the edit was sent to the service before it ended; `hasUnsavedEdits`: the journal brought edits back; `otherTexts`: as in PlaceOfEdit, now. */
export interface FileAgain { again: OpenedAgain | undefined; count: number; isTried: boolean; hasUnsavedEdits: boolean; otherTexts: number; textOf: (block: number) => Promise<string> }

/**
 * The file was opened again since the edit was made (another program saved it): the edit goes into its paragraph where that is now, else it is refused. VS Code opens a file changed on the
 * disk again before a key can be typed on the old text, and moves the cursor by the difference (textFileEditorModelManager.ts onDidFilesChange, modelService.ts updateModel); here it is found
 * out by the edit. In the caret's paragraph: where the view was told it is. In another: at its old number or the one moved by as many paragraphs as there are more, whichever reads as it did,
 * one of them only; of an empty paragraph those beside it are compared too, as far as they are known. A text not known is no refusal where the same file was opened again.
 * 'made': it is in the file already. Edits go out one at a time, so that can be only the one that was out (`isTried`) when the service ended, brought back by the journal: the whole paragraph is
 * compared with what it was and with what the edit makes it; what neither tells (a note, a table) is not made again. Never twice.
 */
export async function placeNow(place: PlaceOfEdit, action: FastDocViewEditAction, file: FileAgain): Promise<FastDocViewEditAction | 'made'> {
  const at = (block: number, offset: number): FastDocViewEditAction => ({ ...action, block, offset, ...('endBlock' in action && { endBlock: block, endOffset: offset }) } as FastDocViewEditAction)
  const refused = () => new FastDocViewPlaceChanged('The paragraph the edit was made in is not known in the file opened again.')
  const { again, count, isTried, hasUnsavedEdits, otherTexts, textOf } = file
  if (!again || again.from !== place.opens || !('offset' in action)) throw refused()
  const reads = async (at: number, text: string) => at >= 0 && at < count && await textOf(at) === text
  // (its number is the file's as it was with every edit made since, `was` too)
  const own = again.known.find((one) => one.was === place.block)
  const ours = own?.ours ?? place.text, { block, offset } = action
  const made = ours === undefined || action.action !== 'text' ? undefined : ours.slice(0, offset) + action.text + ours.slice(offset)
  if (isTried && again.isSameFile && hasUnsavedEdits) {
    if (ours === undefined) throw refused()
    const isMade = made !== undefined ? await reads(block, made)
      : action.action === 'split' && await reads(block, ours.slice(0, offset)) && await reads(block + 1, ours.slice(offset))
    if (isMade) return 'made'
    if ((action.action !== 'text' && action.action !== 'split') || !await reads(block, ours)) throw refused()
  }
  if (own) {
    if (own.now === null || !await reads(own.now, own.file)) throw refused()
    return at(own.now, caretAfterTextChanges(offset, textChangesBetween(own.ours, own.file)))
  }
  if (place.text === undefined) {
    if (place.otherTexts !== otherTexts) throw refused()
    return action
  }
  const found: number[] = []
  // one of two alike side by side: which, the paragraphs beside it tell, as those beside an empty one
  const isAlike = place.text === '' || place.beside.some(([, text]) => text === place.text)
  if (place.beside.length > 0 && place.beside.every(([, text]) => text === place.text)) throw refused()      // (and where all those known are alike too, nothing does)
  for (const added of new Set([0, again.added])) {
    let isSame = true
    for (const [at, text] of [[place.block, place.text] as const, ...isAlike ? place.beside : []]) isSame &&= await reads(at + added, text)
    if (isSame) found.push(place.block + added)
  }
  if (found.length !== 1) throw refused()
  again.known.push({ was: place.block, ours: place.text, now: found[0]!, file: place.text })      // (what is put in there next, and in the halves an Enter makes of it, needs no search)
  return at(found[0]!, offset)
}
