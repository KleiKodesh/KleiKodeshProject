/**
 * One change of a paragraph's text (VS Code textModelEvents.ts IModelContentChange: rangeOffset, rangeLength, text), and how what
 * another view typed or a caret moves through one made before it.
 */
import type { FastDocViewEditAction } from '@/webview-host/notebooksApi'

export interface FastDocViewTextChange { offset: number; length: number; text: string }

/** What `action` does to its paragraph's text, when it changes that text alone and in one place; undefined: more, or not told. */
export function textChangeOf(action: FastDocViewEditAction): FastDocViewTextChange | undefined {
  if (action.action === 'text') return { offset: action.offset, length: action.length, text: action.text }
  if (action.action === 'replace' && action.block === action.endBlock && action.lines.length === 1)
    return { offset: action.offset, length: action.endOffset - action.offset, text: action.lines[0]! }
  return undefined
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

/**
 * `change` as it is made on the text `before` left (both told on the same text); null: both take or replace the same text. Text put in
 * where `before` put text goes after it, as the caret does; `isFirst`: `change` is the one that goes first there.
 */
export function movedTextChange(change: FastDocViewTextChange, before: FastDocViewTextChange, isFirst = false): FastDocViewTextChange | null {
  const end = change.offset + change.length, beforeEnd = before.offset + before.length
  const isSamePoint = change.offset === before.offset && change.length === 0 && before.length === 0
  if (isSamePoint ? isFirst : end <= before.offset) return change
  if (change.offset >= beforeEnd) return { ...change, offset: change.offset + before.text.length - before.length }
  // typed inside text the other replaced: where its caret goes
  return change.length === 0 && !isFirst ? { ...change, offset: caretAfterTextChange(change.offset, before) } : null
}

/** The change that made `text` of `was`: where they differ; with `caret`, a caret text was typed up to, ending there (one letter among its like). */
export function textChangeBetween(was: string, text: string, caret?: number): FastDocViewTextChange {
  const added = text.length - was.length
  if (caret !== undefined && added > 0 && caret >= added && text.slice(0, caret - added) + text.slice(caret) === was)
    return { offset: caret - added, length: 0, text: text.slice(caret - added, caret) }
  let start = 0
  while (start < text.length && start < was.length && text[start] === was[start]) start++
  let end = 0
  while (end < text.length - start && end < was.length - start && text[text.length - 1 - end] === was[was.length - 1 - end]) end++
  if (start > 0 && /[\uDC00-\uDFFF]/.test(text[start] ?? was[start] ?? '')) start--
  if (end > 0 && /[\uDC00-\uDFFF]/.test(text[text.length - end] ?? '')) end--
  return { offset: start, length: was.length - start - end, text: text.slice(start, text.length - end) }
}
