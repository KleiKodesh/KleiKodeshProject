import { highlightSearchMatches } from '@/utils/searchMatchHighlight'

const escapeHtml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/**
 * Plain text as HTML with every word of a side bar tab's filter marked (<mark class="search-match">),
 * matched as the in-text search matches (highlightSearchMatches: niqqud / teamim ignored, any
 * case) - the bookmarks and notes tabs show why a row matched. Safe for v-html: the text is escaped.
 */
export function highlightFilterWords(text: string, filter: string): string {
  let html = escapeHtml(text)
  for (const word of new Set(filter.split(/\s+/).filter(Boolean))) html = highlightSearchMatches(html, word, { ignoreCase: true })
  return html
}
