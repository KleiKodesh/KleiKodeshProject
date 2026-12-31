/** A notebook just made: what is typed before its file is there goes into a first paragraph of the page's own, and from there into the file. */
import type { Place } from './fastDocViewCaretState'
import { whereItIs, sideOf, sidesOfRange } from './fastDocViewPlaces'
import { nextTick, onScopeDispose, watch } from 'vue'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewStartBlockFunctions {
  startPending: () => boolean
}

export function useFastDocViewStartBlock({
  session, fastDocument, host, hostWindow, caretState, nextFrame, kindAt, count, textOfCaretBlock, placeCaretWhenDrawn, editHere, isListItem, leaveList, isEmptyListItem,
  listFromMarker, deleteCharacter, caretMoves, caretFormatAt, caretFormatFields, wordEdge,
}: Pick<EditorFunctions,
  'session' | 'fastDocument' | 'host' | 'hostWindow' | 'caretState' | 'nextFrame' | 'kindAt' | 'count' | 'textOfCaretBlock' | 'placeCaretWhenDrawn' | 'editHere' |
  'isListItem' | 'leaveList' | 'isEmptyListItem' | 'listFromMarker' | 'deleteCharacter' | 'caretMoves' | 'caretFormatAt' | 'caretFormatFields' | 'wordEdge'>) {
  /** A notebook just made: its start caret not placed yet (keys wait in the replay, as for a caret landing). */
  let startPending = !!session.startCaret

  /**
   * One input typed as edits at `at` (the model's place), as the regular path types it; the place after it returned.
   * Deletes at a paragraph edge join with the paragraph beside only when it is a paragraph (never into a table or markup).
   */
  async function typeIntoModel(input: { type: string; data: string | null }, at: Place): Promise<Place> {
    const type = input.type
    if (type === 'deleteContentBackward' || type === 'deleteWordBackward') {
      if (at.offset > 0 || at.places) {
        const known = await session.paragraphText(at.block)
        if (type === 'deleteContentBackward' || at.places) return deleteCharacter(at, true)
        const from = wordEdge(known, at.offset, true)
        await editHere({ action: 'text', block: at.block, offset: from, length: at.offset - from, text: '' })
        return { block: at.block, offset: from }
      }
      if (await whereItIs(at, isListItem)) return leaveList(at.block)
      if (at.block === 0) return at
      if (kindAt(at.block - 1) !== 'paragraph') {
        console.warn('[FastDocView] a Backspace typed while the notebook was made was not typed: the block before is not a paragraph', at)
        return at
      }
      const previous = (await session.paragraphText(at.block - 1)).length
      await editHere({ action: 'join', block: at.block - 1 })
      return { block: at.block - 1, offset: previous }
    }
    if (type === 'deleteContentForward' || type === 'deleteWordForward') {
      const known = await session.paragraphText(at.block)
      if (at.offset < known.length) {
        if (type === 'deleteContentForward') return deleteCharacter(at, false)
        const to = wordEdge(known, at.offset, false)
        await editHere({ action: 'text', block: at.block, offset: at.offset, length: to - at.offset, text: '' })
        return at
      }
      if (kindAt(at.block + 1) !== 'paragraph') {
        if (at.block + 1 < count()) console.warn('[FastDocView] a Delete typed while the notebook was made was not typed: the block after is not a paragraph', at)
        return at
      }
      await editHere({ action: 'join', block: at.block })
      return at
    }
    if (!type.startsWith('insert')) {
      console.warn('[FastDocView] a key typed while the notebook was made is not typed (its kind is not text)', type)
      return at
    }
    const text = type === 'insertParagraph' || type === 'insertLineBreak' ? '\n' : input.data ?? ''
    if (type === 'insertParagraph') {
      if (at.offset === 0 && await whereItIs(at, isEmptyListItem)) return leaveList(at.block)
    }
    let place = at
    const lines = text.split(/\r\n?|\n/)
    // a caret format at this place (the draft's Bold carried over): every line typed with it; after an Enter it moves to
    // the new paragraph's start (Word keeps the look across Enter)
    const pending = caretFormatAt(at)
    for (let index = 0; index < lines.length; index++) {
      if (index > 0) {
        await editHere({ action: 'split', block: place.block, offset: place.offset, ...sideOf(place) })
        place = { block: place.block + 1, offset: 0 }
        if (pending && !lines.slice(index).some(Boolean)) caretState.caretFormat = { ...pending, at: place }
      }
      const line = lines[index]!
      if (!line) continue
      if (pending) caretState.caretFormat = null
      await editHere({ action: 'text', block: place.block, offset: place.offset, length: 0, text: line, ...sidesOfRange(place, place), ...(pending ? caretFormatFields(pending) : {}) })
      place = { block: place.block, offset: place.offset + line.length }
    }
    if (text === ' ') return listFromMarker(place)
    return place
  }

  /** The longest wait for a new notebook's start block to be drawn: past it the keys are typed anyway, never held for good. */
  const START_BLOCK_WAIT_MS = 15_000

  /**
   * The hand-over of a notebook just made: the editing host focused, the keys typed meanwhile typed into the model in
   * order from the start caret (VS Code: input is a model edit; the view only draws it - never replayed through the DOM,
   * whose drawing may still be the draft's), then the caret placed. Whatever fails, startPending ends (in `finally`), so
   * the keys queued meanwhile are typed after; a key that fails is logged and the next ones still go.
   */
  async function handOver(start: Place, blockShown: boolean): Promise<void> {
    let caretPlaced = false
    try {
      await nextTick()
      for (let tries = 0; blockShown && tries < 600; tries++) {
        const root = host.value
        if (root) {
          if (hostWindow.document.activeElement !== root) root.focus()
          if (hostWindow.document.activeElement === root) break
        }
        await nextFrame()
      }
      if (hostWindow.document.activeElement !== host.value) console.warn('[FastDocView] the editor of a notebook just made did not get the focus')
      // the draft's pressed looks (Bold pressed, nothing typed with it yet): the caret format at the start caret
      if (session.startFormat) caretState.caretFormat = { at: start, format: session.startFormat, clear: false, moves: caretMoves() }
      const typed = session.takeTypedMeanwhile?.() ?? []
      let at: Place = start
      for (const input of typed) {
        try { at = await typeIntoModel(input, at) }
        catch (error) { console.error('[FastDocView] a key typed while the notebook was made could not be typed', { input, at, error }) }
      }
      if (!blockShown) return
      const text = await textOfCaretBlock(at.block)
      // only now, with the caret's wait begun in the same turn: a queued key let go between the two had no caret and went to the text's start
      startPending = false
      caretPlaced = await placeCaretWhenDrawn(at, text)
    } finally {
      startPending = false
      try { session.handedOver?.(caretPlaced) } catch (error) { console.error('[FastDocView] the end of a hand-over could not be told', error) }
    }
  }

  if (session.startCaret) {
    const start = session.startCaret
    let taken = false
    let stop: (() => void) | null = null
    const take = (blockShown: boolean) => {
      if (taken) return
      taken = true
      clearTimeout(timer)
      queueMicrotask(() => stop?.())
      handOver(start, blockShown).catch((error) => console.error('[FastDocView] the hand-over of a notebook just made failed', error))
    }
    // the start block never drawn (a read failed, the block is not there): the keys are typed into the model anyway
    const timer = setTimeout(() => {
      if (taken) return
      console.warn('[FastDocView] the start block of a notebook just made was not drawn; its keys are typed without it', start)
      take(false)
    }, START_BLOCK_WAIT_MS)
    onScopeDispose(() => {
      clearTimeout(timer)
      if (!taken) { taken = true; startPending = false }
    })
    try {
      stop = watch(() => fastDocument.blockAt(start.block), (block) => { if (block) take(true) }, { immediate: true })
    } catch (error) {
      console.error('[FastDocView] watching for the start block of a notebook just made failed', error)
      take(false)
    }
  }

  return { startPending: () => startPending }
}
