import { isEditRefused } from '@/webview-host/notebooksApi'
import { typedServiceError } from '@/webview-host/serviceClient'
import { FastDocViewPlaceChanged, FastDocViewPlaceOutsideParagraph, FastDocViewTextChanged, RefusedAsChanged, RefusedAsNotDrawn, RefusedEdit } from './fastDocViewEditing'

type Translate = (key: string, named?: Record<string, unknown>) => string

/** Why a place is not edited, as the page names it (DocxEditRefusal); any other is 'Other'. */
const PLACE_REASONS = ['Field', 'TrackedChange', 'Style', 'StyleName', 'NotRectangle', 'TooManyColumns'] as const
/** Why nothing is edited, whatever the place: the document, what is looked for or what is pasted; each its own sentence. */
const DOCUMENT_REASONS = new Map<unknown, string>([['ChangedOutside', 'changedOutside'], ['Indexing', 'indexing'], ['WaitingEdits', 'waitingEdits'], ['TooBig', 'tooBig'],
  ['FindNotRead', 'findNotRead'], ['TooMuchPasted', 'tooMuchPasted']])

const reasonOf = (error: unknown): unknown => isEditRefused(error) ? typedServiceError(error)!.data.reason : undefined

/** A Replace All the user stopped: nothing to tell. */
export const isStopped = (error: unknown) => reasonOf(error) === 'Stopped'
/** The service does not read this expression: the page searches it itself. */
export const isNotRead = (error: unknown) => reasonOf(error) === 'FindNotRead'

/** The place's reason of a refusal. */
export function editRefusalReason(error: unknown): (typeof PLACE_REASONS)[number] | 'Other' {
  return PLACE_REASONS.find((reason) => reason === reasonOf(error)) ?? 'Other'
}

/** What the user is told when the document, not the place, takes no edit (with where the unsaved edits are kept, when the service says so); null: another error, or the place's refusal. */
export function documentRefusal(error: unknown, t: Translate): string | null {
  const key = DOCUMENT_REASONS.get(reasonOf(error))
  if (!key) return null
  const path = key === 'changedOutside' ? typedServiceError(error)!.data.keptAt : undefined
  return path ? t('fastDocView.notEdited.changedOutsideKept', { path }) : t(`fastDocView.notEdited.${key}`)
}

/** An edit was not made because it is not to be: an answer, no failure. */
export const isRefusal = (error: unknown) => error instanceof RefusedEdit || isEditRefused(error)

/** What the user is told when an edit was not made. */
export function failureText(error: unknown, t: Translate): string {
  if (error instanceof FastDocViewPlaceChanged) return t('notebooks.changedMeanwhile')
  if (error instanceof FastDocViewTextChanged) return t('notebooks.textChanged')
  if (error instanceof RefusedAsChanged) return t('notebooks.changedMeanwhile')
  if (error instanceof RefusedAsNotDrawn) return t('notebooks.notDrawnYet')
  const isPlace = isRefusal(error) || error instanceof FastDocViewPlaceOutsideParagraph
  return documentRefusal(error, t) ?? (isPlace ? t('notebooks.cannotEditHere') : error instanceof Error ? error.message : String(error))
}
