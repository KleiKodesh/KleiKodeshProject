import { highlightSearchMatches, highlightSearchPhrase, highlightSearchWords, SEARCH_MATCH_CONTINUED_CLASS } from '@/utils/searchMatchHighlight'

/**
 * The class FastDocView gives the span holding a phonetic guide's rest after its comma, on the base line
 * (FastDocView's Fields.WordFieldRuby.GuideRestClass, the same in .docx / .doc / RTF).
 */
const GUIDE_REST_CLASS = 'ruby-guide-rest'

/** Placeholders while the matches are found; tags, so they add no searched text. Never reach the page. */
const SPLIT = '<x-fdv-ruby-split>'
const COMMA_OPEN = '<x-fdv-ruby-comma>'
const COMMA_CLOSE = '</x-fdv-ruby-comma>'
const HIDDEN = (index: number) => `<x-fdv-ruby-hidden-${index}>`

/**
 * FastDocView's mark on a drawn element whose text the page does not show: a web archive's display:none element, or a ::before /
 * ::after box made visibility:hidden (MarkupBlockRenderer, WebArchiveStylesheet.HiddenAttribute). The library's search does not
 * count that text (Edge's Find does not find it), so it is set aside while the matches are found and put back unmarked.
 */
const UNSHOWN_ATTRIBUTE = 'data-wa-hidden'
/**
 * FastDocView's mark on a drawn element (or ::before / ::after box) that sets its OWN visibility (WebArchiveStylesheet.VisibilityAttribute):
 * "hidden" (visibility:hidden / collapse - its room kept, its text not shown) or "visible" (shown again inside a hidden one). Visibility is
 * inherited, so a text is shown unless the nearest element carrying this mark says hidden - as the library's shown text reads it.
 */
const VISIBILITY_ATTRIBUTE = 'data-wa-visibility'
/** Elements without an end tag (they hold no text, so they never change the visibility of what follows). */
const VOID_ELEMENTS = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'param', 'source', 'track', 'wbr'])

const RUBY = /<ruby>([\s\S]*?)(<rt\b[^>]*>[\s\S]*?<\/rt>)<\/ruby>/g
const HEAD_MARK = '<mark class="search-match">'

/**
 * A FastDocView block's HTML with the search query's matches marked, as the library's search counts them.
 *
 * A phonetic guide (HTML `<ruby>base<rt>guide</rt></ruby>`) is drawn base first, but Word's Find - and the library's
 * search - reads the guide first: "gdbase" is one match across guide and base. A guide with a comma is drawn split (its
 * head over the base line, its rest at the start of that line, then a comma and the base) and read as written: head,
 * comma, rest - the base after it is not searched (FastDocView DocxRubyText.SearchText / WordFieldRuby.ToHtml, checked
 * with Word 16's Find). So each ruby is laid out in reading order while the matches are found, then put back.
 *
 * A match never crosses a tag: one that runs over several runs (each a span), a ruby's parts or a note mark is split into
 * its first mark (counted, `search-match`) and continuation marks (`search-match-continued`) sharing its
 * `data-search-part` number - otherwise the page's parser closes the mark at the first end tag and leaves the rest
 * unmarked (and with a ruby, closes the ruby early). The first marks are numbered in reading order, which setCurrentMark
 * follows, since the page order of guide and base differs.
 */
export function highlightFastDocViewSearchMatches(html: string, query: string, words: readonly string[] | null = null, options: { phrase?: boolean } = {}): string {
  const unshown: string[] = []
  const visible = html.includes(UNSHOWN_ATTRIBUTE) ? withoutUnshown(html, unshown) : html
  const shown = visible.includes(VISIBILITY_ATTRIBUTE) ? withoutInvisibleText(visible, unshown) : visible
  const hidden: string[] = []
  const reading = !shown.includes('<ruby') ? shown : shown.replace(RUBY, (whole, base: string, guide: string) => {
    if (base.includes('<ruby')) return whole
    const rest = guideRestOf(base)
    if (!rest) return `<ruby>${guide}${SPLIT}${base}</ruby>`
    hidden.push(base.slice(rest.length))
    return `<ruby>${guide}${SPLIT}${COMMA_OPEN},${COMMA_CLOSE}${rest}${HIDDEN(hidden.length - 1)}</ruby>`
  })
  // `words` (not null): the words a query language matched (wildcards, fuzzy...), marked instead of the typed text - none yet, none marked
  // `phrase`: the typed words in order, next to each other, as the document's own search finds them; else the text literally
  const marked = words ? highlightSearchWords(reading, words, { ignoreCase: true })
    : options.phrase ? highlightSearchPhrase(reading, query, { ignoreCase: true, withinLine: true, splitAtTags: false })
    : highlightSearchMatches(reading, query, { ignoreCase: true })
  if (marked === reading) return html

  const placed = splitMarksAtTags(marked)
    .replace(/<ruby>([\s\S]*?)<x-fdv-ruby-split>([\s\S]*?)<\/ruby>/g, (_whole, guide: string, base: string) => `<ruby>${base}${guide}</ruby>`)
    .replace(/<x-fdv-ruby-comma>((?:<[^>]*>)*),((?:<[^>]*>)*)<\/x-fdv-ruby-comma>/g, '$1$2')
    .replace(/<x-fdv-ruby-hidden-(\d+)>/g, (_whole, index: string) => hidden[Number(index)] ?? '')
    .replace(new RegExp(`<mark class="${SEARCH_MATCH_CONTINUED_CLASS}" data-search-part="\\d+"></mark>`, 'g'), '')
  return unshown.length === 0 ? placed : placed.replace(/<x-fdv-unshown-(\d+)>/g, (_whole, index: string) => unshown[Number(index)] ?? '')
}

/**
 * The HTML with every element marked UNSHOWN_ATTRIBUTE (start tag, content, end tag) moved into `unshown` and replaced by a
 * placeholder tag: a tag adds no searched text, so a match runs across it as the library's search runs past the unshown text.
 */
function withoutUnshown(html: string, unshown: string[]): string {
  const out: string[] = []
  const start = new RegExp(`<([a-zA-Z][\\w:.-]*)(?=[^>]*\\s${UNSHOWN_ATTRIBUTE}[\\s=/>])[^>]*>`, 'g')
  let last = 0
  let found: RegExpExecArray | null
  while ((found = start.exec(html))) {
    const end = found[0].endsWith('/>') ? start.lastIndex : endOfElement(html, found[1]!.toLowerCase(), start.lastIndex)
    out.push(html.slice(last, found.index), `<x-fdv-unshown-${unshown.length}>`)
    unshown.push(html.slice(found.index, end))
    last = end
    start.lastIndex = end
  }
  out.push(html.slice(last))
  return out.join('')
}

/**
 * The HTML with every text run whose visibility is hidden (VISIBILITY_ATTRIBUTE on the nearest marked ancestor) moved into `unshown`
 * and replaced by a placeholder tag; the tags stay, so the shown text inside (a visible child) is still searched in place.
 */
function withoutInvisibleText(html: string, unshown: string[]): string {
  const out: string[] = []
  const stack: { name: string; isInvisible: boolean }[] = []
  const isInvisible = () => stack.length > 0 && stack[stack.length - 1]!.isInvisible
  const tag = /<(\/?)([a-zA-Z][\w:.-]*)([^>]*)>/g
  let last = 0
  let found: RegExpExecArray | null
  const text = (end: number) => {
    if (end <= last) return
    const run = html.slice(last, end)
    if (isInvisible()) { out.push(`<x-fdv-unshown-${unshown.length}>`); unshown.push(run) } else out.push(run)
  }
  while ((found = tag.exec(html))) {
    text(found.index)
    out.push(found[0])
    last = tag.lastIndex
    const name = found[2]!.toLowerCase()
    if (found[1]) {
      // an end tag closes its element and any left open inside it (as the page's parser does); an unmatched one changes nothing
      const at = stack.map((entry) => entry.name).lastIndexOf(name)
      if (at >= 0) stack.length = at
      continue
    }
    // "<div/>" opens a div (the parser ignores the slash on an HTML element); a self-closed foreign element left on the stack
    // only inherits, and goes with its parent's end tag (so do the <x-fdv-unshown-N> placeholders withoutUnshown left)
    if (VOID_ELEMENTS.has(name)) continue
    const own = new RegExp(`\\s${VISIBILITY_ATTRIBUTE}="(hidden|visible)"`).exec(found[3]!)?.[1]
    stack.push({ name, isInvisible: own ? own === 'hidden' : isInvisible() })
  }
  text(html.length)
  return out.join('')
}

/** Just past the end tag of the `name` element whose content starts at `from` (nested ones of that name counted); the HTML's end when none. */
function endOfElement(html: string, name: string, from: number): number {
  const tag = /<(\/?)([a-zA-Z][\w:.-]*)[^>]*>/g
  tag.lastIndex = from
  let depth = 1
  let found: RegExpExecArray | null
  while ((found = tag.exec(html))) {
    if (found[2]!.toLowerCase() !== name || found[0].endsWith('/>')) continue
    depth += found[1] ? -1 : 1
    if (depth === 0) return tag.lastIndex
  }
  return html.length
}

/** The leading `<span class="ruby-guide-rest" ...>...</span>` of a ruby's base (its nested spans included), or null. */
function guideRestOf(base: string): string | null {
  if (!base.startsWith(`<span class="${GUIDE_REST_CLASS}"`)) return null
  const tag = /<(\/?)span\b[^>]*>/g
  let depth = 0
  let found: RegExpExecArray | null
  while ((found = tag.exec(base))) {
    depth += found[1] ? -1 : 1
    if (depth === 0) return base.slice(0, tag.lastIndex)
  }
  return null
}

/**
 * Numbers every first mark in reading order and, where a mark is open at a tag (a run's span, a ruby's parts, the reading
 * placeholders but the comma's), closes it before the tag and continues it after, so no mark holds a tag: the ruby parts
 * can be moved back and the page's parser never sees a mark crossing an element.
 */
function splitMarksAtTags(html: string): string {
  const out: string[] = []
  const tag = /<[^>]*>/g
  let last = 0
  let part = -1
  let open = false
  let found: RegExpExecArray | null
  while ((found = tag.exec(html))) {
    out.push(html.slice(last, found.index))
    last = tag.lastIndex
    const token = found[0]
    if (token === HEAD_MARK) {
      part++
      open = true
      out.push(`<mark class="search-match" data-search-part="${part}">`)
    } else if (token === '</mark>') {
      open = false
      out.push(token)
    } else if (open && token !== COMMA_OPEN && token !== COMMA_CLOSE) {
      out.push('</mark>', token, `<mark class="${SEARCH_MATCH_CONTINUED_CLASS}" data-search-part="${part}">`)
    } else {
      out.push(token)
    }
  }
  out.push(html.slice(last))
  return out.join('')
}
