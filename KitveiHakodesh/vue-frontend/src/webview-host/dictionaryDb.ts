// Dictionary lookups. Core does the whole lookup (Dictionary.db and the reference works in
// seforim.db: tiers, parsing, suggestions); the page sends the word and shows the answer.

import { serviceCall } from './serviceClient'

export interface SenseRow {
  headword:  string
  nikud:     string | null
  text:      string
  source:    string | null
  source_id: number | null
  /** Dicta's rank of the meaning (1 = likeliest); absent / null when unranked. */
  rank?:     number | null
}

export interface DictLink {
  kind: string
  word: string
}

/** A מצודת ציון / מלבי"ם entry: the bold headword and its definition. */
export interface MetzudatRow {
  word:       string
  definition: string
  bookTitle:  string
  bookId:     number
  lineId:     number
  lineIndex:  number
}

/** An entry of מחברת מנחם, ספר הערוך or מיקרופדיה (plain text). */
export interface ReferenceRow {
  word:      string
  text:      string
  bookId:    number
  lineId:    number
  lineIndex: number
}
export type MenchemRow = ReferenceRow
export type AruchRow = ReferenceRow
export type MicropediaRow = ReferenceRow

/** Everything the dictionary page shows for one word (Core DictionaryWordPage). */
export interface DictLookupResult {
  headword:               string
  isExact:                boolean
  senses:                 SenseRow[]
  radak:                  SenseRow[]
  metzudat:               MetzudatRow[]
  malbim:                 MetzudatRow[]
  menachemRows:           ReferenceRow[]
  micropediaRows:         ReferenceRow[]
  aruchRows:              ReferenceRow[]
  links:                  DictLink[]
  synonyms:               string[]
  variants:               string[]
  ketivSuggestions:       string[]
  levenshteinSuggestions: string[]
  /** For the no-results bar (empty on an exact hit). */
  suggestions:            string[]
}

/** The dictionary page's one lookup. */
export function dictLookup(term: string): Promise<DictLookupResult> {
  return serviceCall<DictLookupResult>('dictLookup', { term })
}

/**
 * Abbreviation lookup for the book-view selection tooltip. Candidates are tried in order
 * (full term first, then prefix-stripped forms like מהשי"ת → השי"ת): every exact match
 * first, then contains. The first candidate that matched, with its rows; null when none.
 */
export async function dictAbbrevSenses(
  candidates: string[],
): Promise<{ matched: string; rows: SenseRow[] } | null> {
  const r = await serviceCall<{ matched: string | null; rows: SenseRow[] }>('dictAbbrevSenses', { candidates })
  return r.matched ? { matched: r.matched, rows: r.rows } : null
}
