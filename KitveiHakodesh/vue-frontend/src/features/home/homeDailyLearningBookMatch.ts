/**
 * Heading text as the daily-learning cycles spell it. Matching books and TOC entries is
 * Core's (SeforimDbDailyLearningTargets); this is only used to word the cards.
 */

const NIQQUD_PATTERN = /[֑-ֽֿ-ׇ]/g
const GERESH_PATTERN = /[׳״'"]/g
const MAQAF_PATTERN = /־/g

/** Heading text as the cycles spell it: no niqqud or geresh, maqaf as a space, single spaces. */
export function normalizeHeadingText(text: string): string {
  return text
    .replace(MAQAF_PATTERN, ' ')
    .replace(NIQQUD_PATTERN, '')
    .replace(GERESH_PATTERN, '')
    .replace(/\s+/g, ' ')
    .trim()
}
