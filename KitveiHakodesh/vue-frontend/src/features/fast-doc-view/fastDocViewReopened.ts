import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'
import { FastDocViewPlaceChanged } from './fastDocViewEditing'
import { caretAfterTextChanges, textChangesBetween } from './fastDocViewTextChange'

/** A paragraph as a view had it when its file was opened again. `typed`: its text with the letters on their way; `inFile`: without them; the two beside it: null: there was none, undefined: not drawn. `count`: the paragraphs there were. */
export interface ParagraphBefore { block: number; typed: string; inFile: string; before: string | null | undefined; after: string | null | undefined; count: number }
/** Where it is in the file opened again, and what it says there. */
export interface ParagraphNow { block: number; text: string }
/** By the number each had before; `now` null: not known where it is. Moved on with every edit made since (movedAgain); `isCut`: an Enter there, or a thing put in, was made since, or another view changed it. */
export type ParagraphsNow = ReadonlyMap<number, { readonly now: ParagraphNow | null; readonly isCut?: true }>

/**
 * That paragraph in the file as it is now, of `count` paragraphs; null: not known. VS Code's edits of a file read again leave the lines that are the same at its start and at its end
 * (modelService.ts _computeEdits): a paragraph of those has its old number, or the number moved by as many as there are more. Not the whole file is compared, but the paragraph and the two
 * beside it: its own text and one beside it the same; or both beside it, in a file of as many paragraphs (its own words were changed).
 */
export async function paragraphNow(was: ParagraphBefore, count: number, textOf: (block: number) => Promise<string | undefined>): Promise<ParagraphNow | null> {
  const textAt = async (block: number) => block < 0 || block >= count ? null : await textOf(block)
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
/**
 * The file was opened again, the one before being the `from`th opening: where the paragraphs the view asked for are, how many there are (`count`), and how many more than before. `ours`, `file`: such a paragraph as the view's next edit
 * there takes it to be, and as the file has it, both with the edits made since; `isCut`: an Enter there, or a thing put in, was made since. `isSameFile`: no other program wrote it (the service was started anew: its journal holds the edits it had taken).
 */
export interface OpenedAgain { from: number; paragraphs: Map<number, { now: ParagraphNow | null; ours: string; file: string; isCut?: true }>; count: number; added: number; isSameFile: boolean }
/** An edit was made since: paragraphs `first` to `oldLast` are `first` to `newLast` now. `isOwn`: the view's own, what it did to its paragraph is known (placeNow). */
export function movedAgain({ paragraphs }: OpenedAgain, { first, oldLast, newLast }: { first: number; oldLast: number; newLast: number }, isOwn: boolean): void {
  for (const one of paragraphs.values()) {
    if (!one.now || one.now.block < first) continue
    if (one.now.block > oldLast) one.now = { ...one.now, block: one.now.block + newLast - oldLast }
    else if (!isOwn) one.isCut = true
  }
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
  const asked = again.paragraphs.get(place.block)
  // (cut in two, or moved by an edit made since, an Enter above it or another window's: found by its text then, as any other)
  const own = asked?.isCut || (asked?.now && !await reads(asked.now.block, asked.file)) ? undefined : asked
  if (asked && !own && place.text === undefined) throw refused()
  const ours = own?.ours ?? place.text, { block, offset } = action
  const made = ours === undefined || action.action !== 'text' ? undefined : ours.slice(0, offset) + action.text + ours.slice(offset)
  if (isTried && again.isSameFile && hasUnsavedEdits) {
    if (ours === undefined) throw refused()
    const isMade = made !== undefined ? await reads(block, made)
      : action.action === 'split' && await reads(block, ours.slice(0, offset)) && await reads(block + 1, ours.slice(offset))
    if (isMade) {
      if (own && made !== undefined) own.ours = own.file = made
      else if (own) own.isCut = true      // (two paragraphs now: what was typed there after it is found by the text of each)
      return 'made'
    }
    if ((action.action !== 'text' && action.action !== 'split') || !await reads(block, ours)) throw refused()
  }
  if (own) {
    if (!own.now) throw refused()
    const there = caretAfterTextChanges(offset, textChangesBetween(own.ours, own.file)), moved = at(own.now.block, there)
    if (made !== undefined && action.action === 'text') {
      own.ours = made
      own.file = own.file.slice(0, there) + action.text + own.file.slice(there)
    } else own.isCut = true      // (so too; a note's mark or a table put in it as well)
    return moved
  }
  if (place.text === undefined) {
    if (place.otherTexts !== otherTexts) throw refused()
    return action
  }
  const found: number[] = []
  // (the last: another window's Enter made since)
  for (const added of new Set([0, again.added, again.added + count - again.count])) {
    let isSame = true
    for (const [at, text] of [[place.block, place.text] as const, ...place.beside]) isSame &&= await reads(at + added, text)
    if (isSame) found.push(place.block + added)
  }
  if (found.length !== 1) throw refused()
  return at(found[0]!, offset)
}
