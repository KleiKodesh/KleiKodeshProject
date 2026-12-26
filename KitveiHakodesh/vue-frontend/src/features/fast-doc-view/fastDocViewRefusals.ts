import { isEditRefused } from '@/webview-host/notebooksApi'
import { typedServiceError } from '@/webview-host/serviceClient'

type Translate = (key: string, named?: Record<string, unknown>) => string

/** Why a place is not edited, as the page names it (DocxEditRefusal); any other is 'Other'. */
const PLACE_REASONS = ['Field', 'TrackedChange', 'Style', 'StyleName', 'NotRectangle', 'TooManyColumns'] as const
/** Why the document is not edited anywhere: each its own sentence. */
const DOCUMENT_REASONS = new Map<unknown, string>([['ChangedOutside', 'changedOutside'], ['Indexing', 'indexing'], ['WaitingEdits', 'waitingEdits'], ['TooBig', 'tooBig']])

const reasonOf = (error: unknown): unknown => isEditRefused(error) ? typedServiceError(error)!.data.reason : undefined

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
