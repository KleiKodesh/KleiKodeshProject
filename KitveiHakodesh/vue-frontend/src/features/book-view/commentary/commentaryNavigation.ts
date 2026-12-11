import {
  getNextSectionWithCommentary,
  getPrevSectionWithCommentary,
  getNextTocSectionWithCommentary,
  getPrevTocSectionWithCommentary,
} from '@/webview-host/seforimApi'
import type { TocEntry } from '@/webview-host/queries.types'
export interface SectionNavResult {
  id: number
  lineIndex: number
}

export async function findNextCommentarySection(
  mainBookId: number,
  commentaryBookId: number,
  currentLineIndex: number,
): Promise<SectionNavResult | null> {
  const rows = await getNextSectionWithCommentary(mainBookId, commentaryBookId, currentLineIndex)
  return rows[0] ?? null
}

export async function findPrevCommentarySection(
  mainBookId: number,
  commentaryBookId: number,
  currentLineIndex: number,
): Promise<SectionNavResult | null> {
  const rows = await getPrevSectionWithCommentary(mainBookId, commentaryBookId, currentLineIndex)
  return rows[0] ?? null
}

/** A TOC entry at the selected line's level, with its section's end line (999999999: the book's end). */
export interface TocSectionCandidate {
  entry: TocEntry & { lineIndex: number }
  sectionEnd: number
}

/**
 * The first candidate section (in the given order: after the line for next, before it
 * nearest first for previous) that has commentary from the book.
 */
export async function findTocCommentarySection(
  mainBookId: number,
  commentaryBookId: number,
  direction: 'next' | 'previous',
  candidates: TocSectionCandidate[],
): Promise<TocEntry | null> {
  if (!candidates.length) return null
  // Flat (sectionStart, sectionEnd) pairs for all candidates in one batch query.
  const rangePairs = candidates.flatMap((c) => [c.entry.lineIndex, c.sectionEnd])
  const fetch = direction === 'next' ? getNextTocSectionWithCommentary : getPrevTocSectionWithCommentary
  const rows = await fetch(mainBookId, commentaryBookId, rangePairs)
  if (!rows.length) return null
  const matchingStart = rows[0]!.sectionStart
  return candidates.find((c) => c.entry.lineIndex === matchingStart)?.entry ?? null
}
