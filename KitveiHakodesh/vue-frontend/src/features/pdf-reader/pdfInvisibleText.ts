import { dictAt, valueEnd } from '@/features/pdf-organizer/pdfRotationUpdate'

/**
 * Takes the INVISIBLE text out of a page's content: the text objects (BT ... ET) drawn in text render
 * mode 3, which is what an OCR layer is. Visible text (a real text page) and everything else in the
 * content is left alone. Used by "add text layer" with "overwrite existing text layer", so the old
 * layer is replaced and not doubled.
 *
 * Only the page's own content streams are read (Flate or none); text inside form XObjects is not.
 */

async function pipeBytes(data: Uint8Array, transform: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(transform)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
export const inflate = (data: Uint8Array) => pipeBytes(data, new DecompressionStream('deflate'))
export const deflate = (data: Uint8Array) => pipeBytes(data, new CompressionStream('deflate'))

const isSpace = (c: string) => c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\f' || c === '\0'
const isDelimiter = (c: string) => '()<>[]{}/%'.includes(c)

/**
 * `content` without its invisible text objects, or null when it has none. A small scanner: it knows
 * strings, hex strings, comments and inline images (whose bytes must not be read as operators), and
 * follows the text render mode (`n Tr`, wherever it is set) to know what a text object is drawn in.
 */
export function stripInvisibleText(content: string): string | null {
  const n = content.length
  const removed: { start: number; end: number }[] = []
  let mode = 0
  /** The render mode is graphics state: q saves it, Q brings it back. */
  const saved: number[] = []
  let previous = ''
  let textStart = -1
  /** In the text object being read: text shown in mode 3 / in any other mode. */
  let hidden = false
  let visible = false
  let i = 0
  while (i < n) {
    const c = content[i]!
    if (isSpace(c)) { i++; continue }
    if (c === '%') {
      while (i < n && content[i] !== '\n' && content[i] !== '\r') i++
      continue
    }
    if (c === '(') {
      // A string: nested parentheses and backslash escapes.
      let depth = 1
      i++
      while (i < n && depth) {
        const d = content[i]!
        if (d === '\\') i++
        else if (d === '(') depth++
        else if (d === ')') depth--
        i++
      }
      previous = '(string)'
      continue
    }
    if (c === '<') {
      if (content[i + 1] === '<') { i += 2; previous = '<<'; continue }
      const close = content.indexOf('>', i)
      i = close < 0 ? n : close + 1
      previous = '<hex>'
      continue
    }
    if (c === '>') { i += content[i + 1] === '>' ? 2 : 1; previous = '>>'; continue }
    if ('[]{}'.includes(c)) { i++; previous = c; continue }
    if (c === '/') {
      let j = i + 1
      while (j < n && !isSpace(content[j]!) && !isDelimiter(content[j]!)) j++
      previous = content.slice(i, j)
      i = j
      continue
    }
    let j = i
    while (j < n && !isSpace(content[j]!) && !isDelimiter(content[j]!)) j++
    const token = content.slice(i, j)
    if (token === 'BT') {
      textStart = i
      hidden = visible = false
    } else if (token === 'ET') {
      // Only a text object that shows nothing but invisible text goes (one that also shows visible text stays).
      if (textStart >= 0 && hidden && !visible) removed.push({ start: textStart, end: j })
      textStart = -1
    } else if (token === 'Tr') mode = Number(previous)
    else if (token === 'q') saved.push(mode)
    else if (token === 'Q') mode = saved.pop() ?? mode
    else if (textStart >= 0 && (token === 'Tj' || token === 'TJ' || token === "'" || token === '"')) {
      if (mode === 3) hidden = true
      else visible = true
    }
    else if (token === 'BI') {
      // An inline image: its data runs to "EI" between white space.
      const end = /\sEI(?=\s|$)/.exec(content.slice(j))
      i = end ? j + end.index + end[0].length : n
      previous = 'EI'
      continue
    }
    previous = token
    i = j
  }
  if (!removed.length) return null
  let out = ''
  let from = 0
  for (const { start, end } of removed) {
    out += content.slice(from, start)
    from = end
  }
  return out + content.slice(from)
}

/** A stream object of the file as it stands now (latest definition): its dictionary and bytes. */
export function readStreamObject(bytes: Uint8Array, text: string, num: number, gen: number): { dict: string; data: Uint8Array } | null {
  const found = [...text.matchAll(new RegExp(`(?:^|[\\s>])${num}\\s+${gen}\\s+obj\\b`, 'g'))].pop()
  if (!found) return null
  const at = found.index! + found[0].length
  const dict = dictAt(text, at)
  if (!dict) return null
  const dictStart = text.indexOf('<<', at)
  const dictEnd = valueEnd(text, dictStart)
  const keyword = /^\s*stream\r?\n/.exec(text.slice(dictEnd, dictEnd + 16))
  if (!keyword) return null
  let length: number | null = null
  const direct = /\/Length\s+(\d+)(?!\d|\s+\d+\s+R)/.exec(dict)
  if (direct) length = Number(direct[1])
  else {
    const ref = /\/Length\s+(\d+)\s+(\d+)\s+R/.exec(dict)
    if (ref) {
      const target = [...text.matchAll(new RegExp(`(?:^|[\\s>])${ref[1]}\\s+${ref[2]}\\s+obj\\s+(\\d+)`, 'g'))].pop()
      if (target) length = Number(target[1])
    }
  }
  if (length == null) return null
  const dataStart = dictEnd + keyword[0].length
  return { dict, data: bytes.subarray(dataStart, dataStart + length) }
}
