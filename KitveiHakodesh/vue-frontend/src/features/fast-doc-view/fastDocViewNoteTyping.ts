/**
 * The ribbon, the clipboard and the menu act on the note being typed in, when there is one, else on the text: the editor's
 * own commands, sent to the note's field. A place in a note is told as block -1 - paragraph, never a block of the body.
 */
import { computed } from 'vue'
import { showToast } from '@/composables/useToast'
import { t } from '@/i18n'
import type { useFastDocViewEditor } from './useFastDocViewEditor'
import type { NotePlace } from './fastDocViewNoteText'
import type { FastDocViewNoteField, NoteRange } from './useFastDocViewNoteField'

type Editor = ReturnType<typeof useFastDocViewEditor>
type Target = ReturnType<Editor['captureFormatTarget']>
type Place = { block: number; offset: number }

/** The note paragraph a place's block stands for (a body block: negative). */
export const noteParagraphOf = (block: number) => -1 - block
const toPlace = (at: NotePlace): Place => ({ block: -1 - at.paragraph, offset: at.offset })
const toNote = (at: Place): NotePlace => ({ paragraph: noteParagraphOf(at.block), offset: at.offset })

/** `noteBlock`: the paragraph holding the reference of the note typed in. */
export function withNoteTyping(editor: Editor, note: () => FastDocViewNoteField | null, noteBlock: () => number | null) {
  const refused = () => showToast(t('notebooks.cannotEditHere'))
  const isOfNote = (target: Target) => !!target?.places && target.places[0].block < 0
  /** A command on `target`: the note's way, or the body's. A target taken in a note closed since does nothing. */
  function on(target: Target, inNote: (field: FastDocViewNoteField, range: NoteRange) => void, inBody: () => void): void {
    if (!target?.places || !isOfNote(target)) { inBody(); return }
    const field = note()
    if (field) inNote(field, [toNote(target.places[0]), toNote(target.places[1])])
  }
  function target(): Target {
    const field = note()
    if (!field) return editor.captureFormatTarget()
    const [start, end] = field.selection()
    return { selected: null, places: [toPlace(start), toPlace(end)] }
  }
  /** A command with no target of its own: not in a note. */
  const inTextOnly = <A extends unknown[]>(command: (...args: A) => void) => (...args: A) => { if (note()) refused(); else command(...args) }

  return {
    ...editor,
    captureFormatTarget: target,
    selectionOrCaret: () => note() ? target() : editor.selectionOrCaret(),
    selectionTo: (back: NonNullable<Target>) => on(back, (field, range) => field.focus(range), () => editor.selectionTo(back)),
    placeToLookAt: (place: Place) => place.block < 0 ? Promise.resolve(place) : editor.placeToLookAt(place),
    caretFormatVersion: computed(() => editor.caretFormatVersion.value + (note()?.caretFormatVersion.value ?? 0)),
    caretFormatHere: () => { const field = note(); return field ? field.caretFormat() : editor.caretFormatHere() },
    firstTextInSelection: () => { const field = note(); return field ? field.firstText() : editor.firstTextInSelection() },
    selectionLooks: () => {
      const field = note()
      if (!field) return editor.selectionLooks()
      const drawn = field.drawnLooks(), pending = field.caretFormat()
      if (!pending) return drawn
      const base = pending.clear ? { bold: false, italic: false, underline: false } : drawn
      return { bold: pending.format.bold ?? base.bold, italic: pending.format.italic ?? base.italic, underline: pending.format.underline ?? base.underline }
    },
    applyRunFormat: (to: Target, format: Parameters<Editor['applyRunFormat']>[1]) =>
      on(to, (field, range) => field.applyRunFormat(range, format), () => editor.applyRunFormat(to, format)),
    clearFormatting: (to: Target, resetParagraphs: boolean) =>
      on(to, (field, range) => field.clearFormatting(range, resetParagraphs), () => editor.clearFormatting(to, resetParagraphs)),
    applyParagraphFormat: (to: Target, format: Parameters<Editor['applyParagraphFormat']>[1]) =>
      on(to, (field, range) => field.applyParagraphFormat(range, format), () => editor.applyParagraphFormat(to, format)),
    // Layout > Page Setup in a note: the section of its reference
    selectedBlocks: (): [number, number] | null => {
      const block = note() ? noteBlock() : null
      return block === null ? editor.selectedBlocks() : [block, block]
    },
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
    pasteContent: async (...[lines, paragraphs, at]: Parameters<Editor['pasteContent']>): ReturnType<Editor['pasteContent']> => {
      const field = note()
      if (at ? at.block >= 0 : !field) return editor.pasteContent(lines, paragraphs, at)
      if (!field) return null
      const pasted = await field.paste(at ? [toNote(at), toNote(at)] : field.selection(), lines, paragraphs)
      return pasted && [toPlace(pasted[0]), toPlace(pasted[1])]
    },
    pasteText: (text: string) => {
      const field = note()
      if (field) void field.paste(field.selection(), text.replace(/\r\n?/g, '\n').split('\n'))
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
