/**
 * The ribbon, the clipboard and the menu act on the note being typed in, when there is one, else on the text: the editor's
 * own commands, sent to the note's field. A place in a note is told as block -1 - paragraph, never a block of the body.
 */
import { computed } from 'vue'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import { pastedTextLines } from './fastDocViewPasteText'
import type { useFastDocViewEditor } from './useFastDocViewEditor'
import type { NotePlace } from './fastDocViewNoteText'
import type { FastDocViewNoteField, NoteRange } from './useFastDocViewNoteField'

type Editor = ReturnType<typeof useFastDocViewEditor>
type Target = ReturnType<Editor['captureFormatTarget']>
type Place = { block: number; offset: number; places?: number; within?: number }

/** The note paragraph a place's block stands for (a body block: negative). */
export const noteParagraphOf = (block: number) => -1 - block
const sidesOf = ({ places, within }: { places?: number; within?: number }) => ({ ...(places !== undefined && { places }), ...(within !== undefined && { within }) })
const toPlace = (at: NotePlace): Place => ({ ...sidesOf(at), block: -1 - at.paragraph, offset: at.offset })
const toNote = (at: Place): NotePlace => ({ ...sidesOf(at), paragraph: noteParagraphOf(at.block), offset: at.offset })

export function withNoteTyping(editor: Editor, typedIn: () => FastDocViewNoteField | null) {
  /** A command of the text runs in its turn: it acts on the text, whatever is typed in by then (VS Code: a command runs on the editor its key went to, editorExtensions.ts EditorCommand.runEditorCommand). */
  let isOfText = false
  const note = () => isOfText ? null : typedIn()
  const refused = () => showToast(t('notebooks.cannotEditHere'))
  const isOfNote = (target: Target) => !!target?.places && target.places[0].block < 0
  /** A command on `target`: the note's way, or the body's. A target taken in a note closed since does nothing. */
  function on(target: Target, inNote: (field: FastDocViewNoteField, range: NoteRange) => void, inBody: () => void): void {
    if (!target?.places || !isOfNote(target)) { inBody(); return }
    const field = note()
    if (field) inNote(field, [toNote(target.places[0]), toNote(target.places[1])])
  }
  function target(keepsDrawing = true): Target {
    const field = note()
    if (!field) return editor.captureFormatTarget(keepsDrawing)
    const [start, end] = field.selection()
    return { selected: null, places: [toPlace(start), toPlace(end)] }
  }
  /** A command with no target of its own: not in a note. */
  const inTextOnly = <A extends unknown[]>(command: (...args: A) => void) => (...args: A) => { if (note()) refused(); else command(...args) }

  return {
    ...editor,
    captureFormatTarget: target,
    commandInTurn: (command: () => void) => {
      if (note()) { command(); return }
      editor.commandInTurn(() => {
        const was = isOfText
        isOfText = true
        try { command() } finally { isOfText = was }
      })
    },
    selectionOrCaret: () => note() ? target() : editor.selectionOrCaret(),
    selectionTo: (back: NonNullable<Target>) => on(back, (field, range) => field.focus(range), () => editor.selectionTo(back)),
    placeToLookAt: (place: Place) => place.block < 0 ? Promise.resolve(place) : editor.placeToLookAt(place),
    caretFormatVersion: computed(() => editor.caretFormatVersion.value + (note()?.caretFormatVersion.value ?? 0)),
    caretFormatHere: () => { const field = note(); return field ? field.caretFormat() : editor.caretFormatHere() },
    firstTextInSelection: () => { const field = note(); return field ? field.firstText() : editor.firstTextInSelection() },
    pendingFormatHere: () => { const field = note(); return field ? field.pendingFormat() : editor.pendingFormatHere() },
    selectionLooks: () => { const field = note(); return field ? field.looks() : editor.selectionLooks() },
    applyRunFormat: (to: Target, format: Parameters<Editor['applyRunFormat']>[1]) =>
      on(to, (field, range) => field.applyRunFormat(range, format), () => editor.applyRunFormat(to, format)),
    clearFormatting: (to: Target, resetParagraphs: boolean) =>
      on(to, (field, range) => field.clearFormatting(range, resetParagraphs), () => editor.clearFormatting(to, resetParagraphs)),
    applyParagraphFormat: (to: Target, ...[format, drawnAs]: Parameters<Editor['applyParagraphFormat']> extends [unknown, ...infer Rest] ? Rest : never) =>
      on(to, (field, range) => field.applyParagraphFormat(range, format), () => editor.applyParagraphFormat(to, format, drawnAs)),
    // not in a note: a style, a sort, a table, another note
    applyParagraphStyle: (...edit: Parameters<Editor['applyParagraphStyle']>) => on(edit[0], refused, () => editor.applyParagraphStyle(...edit)),
    createParagraphStyle: (...edit: Parameters<Editor['createParagraphStyle']>) => on(edit[0], refused, () => editor.createParagraphStyle(...edit)),
    updateParagraphStyle: (...edit: Parameters<Editor['updateParagraphStyle']>) => on(edit[0], refused, () => editor.updateParagraphStyle(...edit)),
    sortParagraphs: (...edit: Parameters<Editor['sortParagraphs']>) => on(edit[0], refused, () => editor.sortParagraphs(...edit)),
    insertTable: inTextOnly(editor.insertTable),
    insertNote: inTextOnly(editor.insertNote),
    applyTableCommand: inTextOnly(editor.applyTableCommand),
    insertColumnAt: inTextOnly(editor.insertColumnAt),
    splitCell: inTextOnly(editor.splitCell),
    // no place is meant: the styles are the document's
    changeOwnStyle: (to: Target, styleId: string, styleName: string | null) => editor.changeOwnStyle(isOfNote(to) ? null : to, styleId, styleName),
    pasteContent: async (...[lines, paragraphs, at, tables, coming]: Parameters<Editor['pasteContent']>): ReturnType<Editor['pasteContent']> => {
      const field = note()
      if (at ? at[0].block >= 0 : !field) return editor.pasteContent(lines, paragraphs, at, tables, coming)
      if (!field) return null
      if (coming) {      // (copied in the text, pasted in the note)
        const content = await coming
        if (!content) return null
        ;({ lines, paragraphs } = content)
      }
      const over = at ? [toNote(at[0]), toNote(at[1])] as const : field.selection()
      const pasted = await field.paste(over && [...over], lines, paragraphs)
      return pasted && over && { over: [toPlace(over[0]), toPlace(over[1])] }
    },
    pasteText: (text: string) => {
      const field = note()
      if (field) void field.paste(field.selection(), pastedTextLines(text))
      else editor.pasteText(text)
    },
    cutSelection: () => { const field = note(); if (field) field.cut(); else editor.cutSelection() },
    copySelection: () => note() ? Promise.resolve(null) : editor.copySelection(),
    selectAll: () => { const field = note(); if (field) field.selectAll(); else editor.selectAll() },
    undo: () => { const field = note(); if (field) field.undo(false); else editor.undo() },
    undoInTurn: (redo: boolean, steps = 1) => { const field = note(); if (field) field.undo(redo, steps); else editor.undoInTurn(redo, steps) },
    editHistory: async () => { await note()?.sendNow(); return editor.editHistory() },
  }
}
