import { removeDiacriticsForSearch, stripHtmlForSearch, isSearchIgnoredMark } from '@/utils/hebrewTextProcessing'
import { findSearchPhrase, type SearchPhraseOptions } from '@/utils/searchPhrase'

/**
 * Wraps every occurrence of `query` in an HTML fragment in <mark class="search-match">, with the
 * app's in-text search normalisation (removeDiacriticsForSearch: niqqud / teamim ignored, maqaf
 * as a space, quote glyphs folded): positions are found in the stripped text and mapped back
 * through a walk that skips tags and keeps entities atomic. Shared by the book view's lines and
 * the FastDocView page.
 */
export function highlightSearchMatches(
  content: string,
  query: string,
  options: { ignoreCase?: boolean } = {},
): string {
  return highlightNeedles(content, [query], false, options)
}

/**
 * The same marking for a list of WORDS (the words a query language matched - wildcards, fuzzy, grammatical forms...): each
 * is marked where it stands as a whole word, never inside a longer one.
 */
export function highlightSearchWords(
  content: string,
  words: readonly string[],
  options: { ignoreCase?: boolean } = {},
): string {
  return highlightNeedles(content, words, true, options)
}

/**
 * The same marking for an in-document search's plain query (book, commentary, FastDocView's reader): its words in order, next to each other
 * (searchPhrase.ts), ONE match per phrase. A match that crosses a tag is marked in parts (the later ones
 * SEARCH_MATCH_CONTINUED_CLASS), so the HTML stays well nested and the whole phrase is marked.
 */
export function highlightSearchPhrase(content: string, query: string, options: SearchPhraseOptions & { splitAtTags?: boolean } = {}): string {
  const matchLengths = findSearchPhrase(content, query, options)
  return matchLengths.size ? markMatches(content, matchLengths, options.splitAtTags ?? true) : content
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u

function highlightNeedles(
  content: string,
  needles: readonly string[],
  wholeWords: boolean,
  options: { ignoreCase?: boolean },
): string {
  // ignoreCase: the FastDocView search folds case (library MatchCase false); lowercasing keeps
  // positions for the scripts it matters for (Latin, Hebrew has no case).
  const fold = (text: string) => (options.ignoreCase ? text.toLowerCase() : text)
  const queries = [...new Set(needles.map((needle) => fold(removeDiacriticsForSearch(needle.trim()))).filter(Boolean))]
    .sort((a, b) => b.length - a.length)
  if (!queries.length) return content

  const stripped = fold(stripHtmlForSearch(content))

  // Each marked start with its length; a longer needle wins where two overlap.
  const matchLengths = new Map<number, number>()
  const taken = new Uint8Array(stripped.length)
  for (const q of queries) {
    let idx = 0
    while ((idx = stripped.indexOf(q, idx)) !== -1) {
      const end = idx + q.length
      const bounded = !wholeWords || (!WORD_CHARACTER.test(stripped[idx - 1] ?? ' ') && !WORD_CHARACTER.test(stripped[end] ?? ' '))
      if (bounded && !taken.subarray(idx, end).some(Boolean)) {
        matchLengths.set(idx, q.length)
        taken.fill(1, idx, end)
      }
      idx++
    }
  }
  return matchLengths.size ? markMatches(content, matchLengths, false) : content
}

/** `content` with each match (start in the stripped text -> length) in a <mark>; `splitAtTags`: a mark never spans a tag. */
function markMatches(content: string, matchLengths: ReadonlyMap<number, number>, splitAtTags: boolean): string {
  let matchLength = 0
  // Split marks: which match is open (its number), where its first <mark> is in `out`, and whether a tag closed its mark.
  let matchNumber = -1
  let firstMarkAt = 0
  let markSuspended = false

  const out: string[] = []
  let strippedPos = 0,
    inTag2 = false,
    inMatch = false,
    matchStrippedCount = 0
  const openMark = () => {
    matchNumber++
    firstMarkAt = out.length
    out.push('<mark class="search-match">')
    inMatch = true
    matchStrippedCount = 0
    matchLength = matchLengths.get(strippedPos)!
  }
  /** Before a kept character of a match whose mark a tag closed: the match goes on in a mark of its own. */
  const resumeMark = () => {
    if (!markSuspended) return
    markSuspended = false
    out[firstMarkAt] = `<mark class="search-match" data-search-part="${matchNumber}">`
    out.push(`<mark class="${SEARCH_MATCH_CONTINUED_CLASS}" data-search-part="${matchNumber}">`)
  }
  let i = 0
  while (i < content.length) {
    const ch = content[i]!
    if (ch === '<' && splitAtTags && inMatch && !markSuspended) { out.push('</mark>'); markSuspended = true }
    if (ch === '<') { inTag2 = true; out.push(ch); i++; continue }
    if (ch === '>') { inTag2 = false; out.push(ch); i++; continue }
    if (inTag2) { out.push(ch); i++; continue }

    // Mirror the entity lookahead from stripHtmlForSearch.
    if (ch === '&') {
      let entityEnd = -1
      for (let j = i + 1; j < content.length && j <= i + 12; j++) {
        const c = content[j]!
        if (c === ';') { entityEnd = j; break }
        if (c === ' ' || c === '\t' || c === '\n' || c === '<') break
      }
      if (entityEnd !== -1) {
        // Real entity — emit it atomically, never open/close a mark inside it.
        if (!inMatch && matchLengths.has(strippedPos)) openMark()
        else resumeMark()
        for (let j = i; j <= entityEnd; j++) out.push(content[j]!)
        i = entityEnd + 1
        if (inMatch && ++matchStrippedCount === matchLength) {
          out.push('</mark>')
          inMatch = false
        }
        strippedPos++
        continue
      }
      // Bare & — treat as regular character.
    }

    const isDiacritic = isSearchIgnoredMark(ch)
    if (!isDiacritic && matchLengths.has(strippedPos) && !inMatch) openMark()
    else resumeMark()
    out.push(ch)
    if (!isDiacritic) {
      if (inMatch && ++matchStrippedCount === matchLength) {
        out.push('</mark>')
        inMatch = false
      }
      strippedPos++
    }
    i++
  }
  return out.join('')
}

/**
 * A match's later part where it had to be split: at a tag inside it (highlightSearchPhrase), or in the FastDocView page's phonetic
 * guides, read guide first but drawn base first. Not counted as a match; it shares its first mark's `data-search-part` and is
 * current with it.
 */
export const SEARCH_MATCH_CONTINUED_CLASS = 'search-match-continued'

/**
 * Move the `.current` class to the nth `<mark class="search-match">` inside
 * the rendered line at `lineIndex` within `container`. Scopes the query to
 * the scroller's row element with `data-index` so `occurrence` is per-line,
 * matching `occurrenceInLine` from the search scan. Where the row's first marks carry `data-search-part` (numbered in
 * reading order, which may differ from the page order), the nth is the one numbered n, and its continuations become
 * current too.
 *
 * Pass `lineIndex = -1` to clear all `.current` marks across the container.
 *
 * @param container  The scroller element
 * @param lineIndex  The row's data-index (its line index), or -1 to clear all
 * @param occurrence 0-based per-line occurrence index
 */
export function setCurrentMark(container: HTMLElement, lineIndex: number, occurrence: number): void {
  // Clear any existing .current marks across the whole scroller first.
  container.querySelectorAll<HTMLElement>(`mark.search-match.current, mark.${SEARCH_MATCH_CONTINUED_CLASS}.current`).forEach((mark) => {
    mark.classList.remove('current')
  })
  if (lineIndex === -1) return

  const row = container.querySelector<HTMLElement>(`[data-index="${lineIndex}"]`)
  if (!row) return

  const numbered = row.querySelector<HTMLElement>(`mark.search-match[data-search-part="${occurrence}"]`)
  const mark = numbered ?? row.querySelectorAll<HTMLElement>('mark.search-match')[occurrence]
  if (!mark) return
  mark.classList.add('current')
  if (numbered) {
    row.querySelectorAll<HTMLElement>(`mark.${SEARCH_MATCH_CONTINUED_CLASS}[data-search-part="${occurrence}"]`).forEach((part) => part.classList.add('current'))
  }
}
