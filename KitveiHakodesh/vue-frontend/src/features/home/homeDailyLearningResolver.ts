import { serviceCall } from '@/webview-host/serviceClient'
import type { HomeDailyLearningTarget, HomeDailyLearningTocStep } from './homeDailyLearningTypes'

/** A daily-learning target resolved against the library: the book to open and, when found, the place. */
export interface HomeDailyLearningResolvedTarget {
  bookId: number
  bookTitle: string
  tocEntryId?: number
  tocLineIndex?: number
}

interface WireTocStep { patterns: string[]; anySpelling: boolean }
interface WirePlace { bookId: number; bookTitle: string; tocEntryId: number; lineIndex: number }

const toWireStep = (step: HomeDailyLearningTocStep): WireTocStep =>
  Array.isArray(step) ? { patterns: step, anySpelling: false } : { patterns: step.anySpelling, anySpelling: true }

/**
 * Every target's book and place in ONE service call (Core SeforimDbDailyLearningTargets): the
 * book by name, then the main TOC path, an alt TOC, the fallback path, a line anchor, or the
 * book start. null = the book is not in the library (the card is hidden). Throws when the
 * library or the service can't answer, so callers can tell "not there" from "try again".
 */
export async function resolveHomeDailyLearningTargets(
  targets: readonly HomeDailyLearningTarget[],
): Promise<(HomeDailyLearningResolvedTarget | null)[]> {
  if (!targets.length) return []
  const { places } = await serviceCall<{ places: WirePlace[] }>('resolveDailyLearning', {
    targets: targets.map((target) => ({
      books: target.books.map((book) => ({ title: book.title, section: book.section ?? null })),
      tocPath: target.tocPath.map(toWireStep),
      altTocKey: target.altTocKey ?? null,
      fallbackTocPath: target.fallbackTocPath?.map(toWireStep) ?? null,
      pageMarkerOverlay: target.lineAnchor?.pageMarker?.overlay ?? null,
      pageMarkerValues: target.lineAnchor?.pageMarker?.values ?? null,
      heRefSuffix: target.lineAnchor?.heRefSuffix ?? null,
    })),
  })
  return places.map((place) =>
    !place.bookId
      ? null
      : {
          bookId: place.bookId,
          bookTitle: place.bookTitle,
          tocEntryId: place.tocEntryId || undefined,
          tocLineIndex: place.lineIndex >= 0 ? place.lineIndex : undefined,
        },
  )
}

/** One target (see resolveHomeDailyLearningTargets). */
export async function resolveHomeDailyLearningTarget(
  target: HomeDailyLearningTarget,
): Promise<HomeDailyLearningResolvedTarget | null> {
  return (await resolveHomeDailyLearningTargets([target]))[0] ?? null
}
