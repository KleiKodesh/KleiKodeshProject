/** Keys that wait (for the caret of an edit before them, or for its answer) and are then made one by one, each as if pressed there (fastDocViewInputReplay.ts holds them). */
import type { FastDocViewReplayedInput, WaitingRange } from './fastDocViewEditorParts'
import { editTrail } from './editTrail'
import { samePlace, isEmptiedAt, caretOf } from './fastDocViewPlaces'
import { RefusedAsChanged } from './fastDocViewEditing'
import type { Place, VirtualSelection } from './fastDocViewCaretState'
import { FastDocViewInputReplay } from './fastDocViewInputReplay'
import type { ClipboardWriting } from './fastDocViewClipboardWriting'
import { onScopeDispose } from 'vue'
import type { EditorFunctions } from './fastDocViewEditorFunctions'

/** What the other parts take of this one. */
export interface FastDocViewInputReplayFunctions {
  inTurn: (action: () => void, isForSelection?: boolean, onTaken?: () => void, at?: WaitingRange) => void
  replay: FastDocViewInputReplay<FastDocViewReplayedInput>
  rangeInTurn: () => [Place, Place] | null
  queue: (input: FastDocViewReplayedInput, at?: WaitingRange | null) => void
  isSelectionToCome: () => boolean
  isLeftLost: () => boolean
  queuedWritings: Set<ClipboardWriting>
  letInputGo: (given: FastDocViewReplayedInput) => void
  pressedAt: () => number | null
}

export function useFastDocViewInputReplay({
  host, hostWindow, caretState, selectionPlaces, opensNow, opensOf, isKeyRepeat, refusals, noteKeyLost, unlessRefused, isNothing, rangeOf, pendingInputs, movingInputs,
  tellInputsWait, landingPlace, waiting, enterAt, listFromMarker, isListItemKey, replace, replaceLines, insertLines, deleteBackward, deleteForward, follow, structureInPage,
  lostTypingCaret, placesNow, modelCaretFor, modelRangeFor, caretMoves, leftPlaces, movesPressed, selectionRests, noteUntoldMove, run, readFromDrawing, continuingTyping,
  typedInModel, tellKeysDropped, editsOver, running, keptSelected, caretFormatAt, caretFormatFields, undoOrRedo, deleteWordAt, startPending,
}: Pick<EditorFunctions,
  'host' | 'hostWindow' | 'caretState' | 'selectionPlaces' | 'opensNow' | 'opensOf' | 'isKeyRepeat' | 'refusals' | 'noteKeyLost' | 'unlessRefused' | 'isNothing' | 'rangeOf' |
  'pendingInputs' | 'movingInputs' | 'tellInputsWait' | 'landingPlace' | 'waiting' | 'enterAt' | 'listFromMarker' | 'isListItemKey' | 'replace' | 'replaceLines' |
  'insertLines' | 'deleteBackward' | 'deleteForward' | 'follow' | 'structureInPage' | 'lostTypingCaret' | 'placesNow' | 'modelCaretFor' | 'modelRangeFor' | 'caretMoves' |
  'leftPlaces' | 'movesPressed' | 'selectionRests' | 'noteUntoldMove' | 'run' | 'readFromDrawing' | 'continuingTyping' | 'typedInModel' | 'running' | 'tellKeysDropped' | 'editsOver' |
  'keptSelected' | 'caretFormatAt' | 'caretFormatFields' | 'undoOrRedo' | 'deleteWordAt' | 'startPending'>) {
  /** Types one replayed input at the caret (it goes through beforeinput again; a paste as lines). */
  function typeReplayed(input: FastDocViewReplayedInput): void {
    editTrail('replayed', () => ({ type: input.type, data: input.data, action: !!input.action, caretMoves: caretMoves(), modelCaretMoves: caretState.modelCaretMoves, modelCaret: caretState.modelCaret, active: hostWindow.document.activeElement === host.value }))
    if (input.refusals !== undefined && input.refusals !== refusals()) {
      letInputGo(input)
      noteKeyLost(!!input.isRepeat && input.type !== 'insertText')
      return
    }
    const outer = pressedAt
    pressedAt = input.moves ?? outer
    try { typeReplayedAt(input) } finally {
      pressedAt = outer
      selectionRests()
    }
  }
  function typeReplayedAt(input: FastDocViewReplayedInput): void {
    if (input.action) { input.action(); return }
    if (input.type === 'historyUndo' || input.type === 'historyRedo') { undoOrRedo(input.type === 'historyRedo', 1, input.sent, null, false); return }
    const left = leftPlaces()
    if (left) { typeReplayedIntoModel(input, left); return }
    // select all (or Ctrl+Shift+Home / End) made while keys waited: the key replaces all of it, as onBeforeInput does, not
    // its drawn rows
    if (caretState.virtual) {
      const selected = caretState.virtual
      caretState.virtual = null
      typeReplayedIntoModel(input, null, selected)
      return
    }
    if (input.type === 'insertParagraph' && enterReplayedInPage(input)) return
    // Typed at the drawn caret only when the editing host has the focus and the caret is in its text (the focus in the
    // find box or the note editor: not that box's caret). Otherwise the key goes to the model at the caret's last place (VS Code types into the model, whatever the DOM does); none known: dropped, told.
    // A key that waited for an edit goes where that edit left the model's caret (VS Code: the model's cursor, not the
    // drawing's, which may lag a redraw behind); resolved when its own turn comes, after the inputs queued before it.
    if (modelCaretFor(caretMoves())) {
      typeReplayedIntoModel(input, null)
      return
    }
    const places = hostWindow.document.activeElement === host.value ? placesNow() : null
    if (!places && caretState.lastCaret) {
      typeReplayedIntoModel(input, null)
      return
    }
    if (!places) {
      const taken = replay.takeAll()
      for (const left of [input, ...taken]) letInputGo(left)
      const dropped = taken.length + 1
      console.warn(`[FastDocView] ${dropped} typed key(s) dropped: the caret did not land in the text`)
      tellKeysDropped(dropped)
      return
    }
    if (input.type === 'insertFromPaste') {
      const text = input.data ?? ''
      run(unlessRefused(async () => {
        const at = placesNow() ?? places
        editsOver(...at)
        return insertLines(at[0], at[1], text)
      }), false, { places }, input.opens ?? opensOf(null), input.sent)
      return
    }
    // VS Code: a replayed key edits the model at the place read now, before anything draws it. Never execCommand: Chromium
    // fires no beforeinput for it, so the browser drew the key unseen and the place read after it was one past the model
    // (run 49450731951: a key sent at offset 4 of a 3-character paragraph)
    typeReplayedIntoModel(input, places)
  }

  /**
   * An Enter that waited, drawn by the page as one that did not (VS Code: every key takes the one path, cursor.ts CursorsController.type), when the
   * drawn caret is where the model's is: sent and read back from the file first, each of a held Enter's would wait for the one before it. Not the deletes: beside a
   * picture or a note's mark the caret's place alone does not say what they take (onBeforeInput).
   */
  function enterReplayedInPage(input: FastDocViewReplayedInput): boolean {
    const places = hostWindow.document.activeElement === host.value ? selectionPlaces() : null
    if (!places || (input.opens ?? opensOf(null)) !== opensNow() || lostTypingCaret() || isListItemKey(input.type, places[0])) return false
    const model = modelCaretFor(caretMoves())
    if (model && !(samePlace(places[0], model) && samePlace(places[1], model))) return false
    if (!structureInPage(input.type, places[0], places[1], input.sent)) return false
    return true      // (the keys that waited after it go to the new paragraph's start: caretAfterDrawnEdit)
  }

  /** A replayed key typed as a model edit over [start, end) (no page typing): text, Enter, the deletes, word deletes too. */
  function typeReplayedIntoModel(input: FastDocViewReplayedInput, at: [Place, Place] | null, selected: VirtualSelection | null = null): void {
    const data = input.data ?? ''
    const type = input.type
    const queuedMoves = movesPressed()
    run(keptSelected(selected, async () => {
      const [start, end] = at ?? (selected ? await rangeOf(selected) : null) ?? modelRangeFor(queuedMoves) ?? (caretState.lastCaret ? [caretState.lastCaret, caretState.lastCaret] : [null, null])
      if (!start || !end) {
        console.warn('[FastDocView] a queued key was dropped: no caret place is known', type)
        tellKeysDropped(1)
        return null
      }
      if (start.isLost || end.isLost) throw new RefusedAsChanged()      // (looked for in its turn, and not found: settleLost)
      follow(start, end)
      const now = running()
      if (now) now.opens ??= start.opens
      editsOver(start, end)
      const collapsed = isNothing(start, end)
      if (type.startsWith('delete') && isEmptiedAt(start)) return caretOf(start)
      if (!collapsed && type.startsWith('delete')) return replace(start, end, '', { ofSelection: true })
      switch (type) {
        case 'insertText': case 'insertReplacementText': {
          if (!collapsed || /[\r\n]/.test(data)) { caretState.modelTypedTo = null; return replace(start, end, data, { ofSelection: true }) }
          // VS Code's typing merge: replayed keys typed on one after another are one undo step; a caret format set
          // here meanwhile (Ctrl+B right after them) goes on this text, in the same edit
          const pendingFormat = caretFormatAt(start)
          if (pendingFormat) caretState.caretFormat = null
          const after = await replace(start, end, data, { ...continuingTyping(start, data), ...(pendingFormat ? caretFormatFields(pendingFormat) : {}) })
          typedInModel(after, data)
          return data === ' ' ? listFromMarker(after) : after
        }
        case 'insertFromPaste': return insertLines(start, end, data)
        case 'insertLineBreak': return replace(start, end, '\n', { ofSelection: true })
        case 'insertParagraph': return collapsed ? enterAt(start) : replaceLines(start, end, ['', ''], undefined, { ofSelection: true })
        case 'deleteContentBackward': return deleteBackward(start)
        case 'deleteContentForward': return deleteForward(start)
        case 'deleteWordBackward': case 'deleteWordForward': return deleteWordAt(start, type === 'deleteWordBackward')
        default:
          console.warn('[FastDocView] a queued input of an unknown kind was dropped', type)
          return null
      }
    }), type === 'insertText' || type === 'insertReplacementText', { places: at, selected }, selected ? opensOf(selected) : input.opens ?? opensOf(null), input.sent)
  }
  const replay = new FastDocViewInputReplay<FastDocViewReplayedInput>(() => startPending() || caretState.awaitingCaret > 0 || pendingInputs() > 0, () => new Promise((resolve) => hostWindow.requestAnimationFrame(resolve)), typeReplayed, () => tellInputsWait())
  /** The clipboard writes of inputs in the queue: the editor gone, nobody makes them. */
  const queuedWritings = new Set<ClipboardWriting>()
  onScopeDispose(() => { for (const writing of queuedWritings) writing.drop() })
  /** An input that leaves the queue and is not made, the one way out: what it holds ends with it. */
  function letInputGo({ onTaken, cut, writing }: FastDocViewReplayedInput): void {
    onTaken?.()
    if (cut && cut !== 'inTurn') waiting.delete(cut)
    if (!writing) return
    queuedWritings.delete(writing)
    writing.drop()
  }
  /** Puts an input behind the ones that wait, with the count of the user's caret moves it is pressed at. `at`: its places, moved while it waits. */
  function queue(input: FastDocViewReplayedInput, at?: WaitingRange | null): void {
    if (input.writing) {
      const { writing, action } = input
      queuedWritings.add(writing)
      input = { ...input, action: action && (() => { queuedWritings.delete(writing); try { action() } catch (error) { writing.drop(); throw error } }) }
    }
    if (!at) { replay.push({ moves: caretMoves(), ...input }); selectionRests(); return }
    const { action, onTaken } = input, taken: WaitingRange = { ...at, moves: caretMoves() }
    readFromDrawing(taken)
    waiting.add(taken)
    replay.push({ moves: caretMoves(), ...input,
      // (let go after it: what it runs at these places goes on with them as they were moved, readFromDrawing)
      action: action && (() => { try { action() } finally { waiting.delete(taken) } }), onTaken: () => { waiting.delete(taken); onTaken?.() } })
    selectionRests()
  }
  /** The count the replayed input made now was pressed at; null: none is. */
  let pressedAt: number | null = null

  /** What an input made in its turn acts on, where the one before it left it (its rows may still be drawn again); null: it is not in its turn, or the drawing tells. */
  const rangeInTurn = () => replay.typingNow ? modelRangeFor(caretMoves()) : null

  /**
   * Runs a key's action now, or in its turn after the keys still waiting (an undo never overtakes typing queued before it).
   * `isForSelection`: it takes what is selected - not carried out when an edit asked for before it is refused meanwhile. `onTaken`: as FastDocViewReplayedInput's. `at`: its places, moved till then.
   */
  function inTurn(action: () => void, isForSelection = false, onTaken?: () => void, at?: WaitingRange): void {
    // (what a command made in its turn asks for is made in that turn: the keys behind it wait for it)
    if (!replay.typingNow && (caretState.awaitingCaret > 0 || replay.pending)) queue({ type: 'action', data: null, action, onTaken, ...(isForSelection ? { refusals: refusals(), isRepeat: isKeyRepeat() } : {}) }, at)
    else action()
  }

  /** What a command acts on is not told by the drawing yet: a move, a landing or an edit that leaves the caret elsewhere is before it. (Not one from before the user put the caret or the selection where it is.) */
  const isSelectionToCome = () => {
    noteUntoldMove()
    const isSince = ({ moves }: { moves?: number }) => moves === caretMoves()
    return !replay.typingNow && (startPending() || !!landingPlace() || replay.some(isSince) || [...movingInputs].some(isSince))
  }
  /** The user has moved on since it was pressed, and where it was pressed is not known (a line's move with Shift behind an edit, before a click): not made, and told. */
  function isLeftLost(): boolean {
    if (leftPlaces()?.some(({ isLost }) => isLost === true) !== true) return false
    noteKeyLost(false)
    return true
  }
  /**
   * A command on what is selected, in its turn after the inputs that may move the selection: it reads the selection, and how it looks, then. Nothing of the kind waits: now, in the key
   * (formats do not: a second one goes over the same letters). VS Code runs a command on the model's cursor, moved by the command before it (cursor.ts _executeEditOperation: getSelections, then _interpretCommandResult: setSelections, in the key).
   * An edit before it was refused, the text having changed meanwhile: not made, and told. No app read has the case (VS Code runs the command in its key, LibreOffice at once): our own choice, as
   * for a cut and for letters typed there - what is selected then is not what was meant.
   */
  function commandInTurn(command: () => void): void {
    if (isSelectionToCome()) queue({ type: 'action', data: null, action: () => { if (!isLeftLost()) command() }, refusals: refusals(), isRepeat: isKeyRepeat() })
    else command()
  }

  return { typeReplayed, replay, queuedWritings, letInputGo, queue, pressedAt: () => pressedAt, inTurn, commandInTurn, isSelectionToCome, isLeftLost, rangeInTurn }
}
