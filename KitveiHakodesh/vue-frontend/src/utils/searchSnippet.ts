import type { ReaderSearchSnippet } from '@/components/sideBar/readerSideBarTypes'

/** Characters kept before the match / after it in a side bar's result row (it shows three lines at most). */
const BEFORE_CHARS = 50
const AFTER_CHARS = 140

const collapse = (s: string) => s.replace(/\s+/g, ' ')

/**
 * The text around match number `occurrence` (0-based) of HTML whose matches are already marked
 * (highlightSearchMatches / highlightFastDocViewSearchMatches: `<mark class="search-match">`,
 * numbered by `data-search-part` where a match was split, its later parts
 * `search-match-continued`) - cut where the page marks it, so the row shows the same match the
 * text does. Null when the HTML holds no such match.
 */
export function snippetFromMarkedHtml(markedHtml: string, occurrence: number): ReaderSearchSnippet | null {
  const doc = new DOMParser().parseFromString(`<body>${markedHtml}</body>`, 'text/html')
  const body = doc.body
  // Text the reader never sees as text.
  body.querySelectorAll('script, style, rt').forEach((element) => element.remove())
  const numbered = body.querySelector<HTMLElement>(`mark.search-match[data-search-part="${occurrence}"]`)
  const first = numbered ?? body.querySelectorAll<HTMLElement>('mark.search-match')[occurrence]
  if (!first) return null
  const part = first.getAttribute('data-search-part')
  const parts = new Set<Node>([first])
  if (part != null) body.querySelectorAll(`mark[data-search-part="${part}"]`).forEach((mark) => parts.add(mark))

  let before = ''
  let match = ''
  let after = ''
  let state: 'before' | 'match' | 'after' = 'before'
  const walker = doc.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const inPart = [...parts].some((mark) => mark.contains(node))
    if (inPart) {
      state = 'match'
      match += node.textContent ?? ''
    } else if (state === 'before') before += node.textContent ?? ''
    else {
      state = 'after'
      after += node.textContent ?? ''
      if (after.length > AFTER_CHARS * 2) break
    }
  }
  before = collapse(before).trimStart()
  after = collapse(after).trimEnd()
  if (before.length > BEFORE_CHARS) {
    const cut = before.slice(-BEFORE_CHARS)
    const space = cut.indexOf(' ')
    before = '…' + (space >= 0 && space < 15 ? cut.slice(space + 1) : cut)
  }
  if (after.length > AFTER_CHARS) after = after.slice(0, AFTER_CHARS) + '…'
  return { before, match: collapse(match), after }
}
