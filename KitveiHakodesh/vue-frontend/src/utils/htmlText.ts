/**
 * Small helpers for moving between plain text and HTML strings, used by the copy
 * paths where a value is assembled as plain text but the clipboard writer treats
 * the whole result as HTML (setData('text/html', …)). Without these, bare `<`/`>`/`&`
 * in the text would be interpreted as markup and lost from the text/plain round-trip.
 */

/**
 * Escapes plain text for safe embedding in an HTML string. Escape a value ONCE,
 * and only after any entities have been decoded (see htmlToText) — escaping an
 * already-encoded entity like `&thinsp;` would double-encode it to `&amp;thinsp;`.
 */
export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Decodes an HTML-ish string (tags stripped, entities still encoded) to real plain
 * text — e.g. `&amp;` -> `&`, `&thinsp;` -> the thin space char. Run before
 * escapeHtml so surviving entities aren't double-encoded on the way to the clipboard.
 */
export function htmlToText(html: string): string {
  const tmp = document.createElement('div')
  tmp.innerHTML = html
  return tmp.textContent ?? ''
}

const HEADING_TAG = /<(\/?)h[1-6]\b[^>]*>/gi
const BLOCK_TAG = /<\/?(?:div|p|li|ul|ol|table|tbody|tr|td|th|blockquote|center|hr|br)\b[^>]*>/gi

/** `html` as one inline run: no tag left that starts a new line in Word. A heading stays bold. */
export function flattenToInlineHtml(html: string): string {
  return html
    .replace(HEADING_TAG, (_tag, slash: string) => (slash ? '</b> ' : ' <b>'))
    .replace(BLOCK_TAG, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
}

/** The text of `html` on one line: a space where a line ended, none where only the formatting changed. */
export function htmlToInlineText(html: string): string {
  return htmlToText(flattenToInlineHtml(html)).replace(/\s+/g, ' ').trim()
}

/**
 * Adds `suffix` (HTML) right after the last text of `html`, inside its block: after the block, Word starts a new
 * line. An empty last line (a drag that ended at the start of the next line) is not the last text.
 */
export function appendToLastLine(html: string, suffix: string): string {
  const root = document.createElement('div')
  root.innerHTML = html
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let last: Node | null = null
  for (let text = walker.nextNode(); text; text = walker.nextNode()) if (text.textContent?.trim()) last = text
  if (!last) return html + suffix
  // Out of the inline formatting (a closing <b>), never out of the block.
  while (last.parentNode !== root && !/^(?:DIV|P|H[1-6]|LI|TD|TH|BLOCKQUOTE|CENTER)$/.test(last.parentNode!.nodeName)) last = last.parentNode!
  const added = document.createElement('template')
  added.innerHTML = suffix
  last.parentNode!.insertBefore(added.content, last.nextSibling)
  return root.innerHTML
}

/** A user note's plain text as HTML, its line breaks kept. */
export function noteTextHtml(text: string): string {
  return escapeHtml(text).replace(/\r\n?|\n/g, '<br>')
}

/**
 * Serializes a selection Range to HTML with the formatting it sits in.
 *
 * `range.cloneContents()` already clones, closed, every element the selection only
 * partly covers (a <b> or <h2> it starts or ends inside). What it leaves out is the
 * range's common ancestor and everything above it: a selection wholly inside one <b>
 * clones as bare text.
 *
 * So only that chain, from the common ancestor up to `scopeEl`, is rebuilt: each element
 * cloned shallowly (attributes kept, children dropped) around the fragment. Never start
 * from the range's START: its <b> is already in the fragment, and wrapping it again
 * spreads the bold over the whole selection.
 *
 * `scopeEl` bounds the walk so the chain stops at the scroller rather than climbing to
 * <body> and dragging layout containers into the payload; pass the copy scroller. When
 * it is null the walk is unbounded and stops at the document root.
 */
export function serializeRangeBalanced(range: Range, scopeEl: HTMLElement | null): string {
  const fragment = range.cloneContents()

  const chain: HTMLElement[] = []
  const common = range.commonAncestorContainer
  let node: HTMLElement | null =
    common.nodeType === Node.ELEMENT_NODE ? (common as HTMLElement) : common.parentElement
  // A selection reaching outside the scope has no formatting of the scope's around all of it.
  if (scopeEl && !scopeEl.contains(node)) node = null
  while (node && node !== scopeEl) {
    chain.push(node)
    node = node.parentElement
  }

  // Innermost ancestor first, so wrapping outward reproduces the original nesting.
  let wrapped: Node = fragment
  for (const ancestor of chain) {
    const shell = ancestor.cloneNode(false) as HTMLElement
    shell.appendChild(wrapped)
    wrapped = shell
  }

  const tmp = document.createElement('div')
  tmp.appendChild(wrapped)
  return tmp.innerHTML
}
