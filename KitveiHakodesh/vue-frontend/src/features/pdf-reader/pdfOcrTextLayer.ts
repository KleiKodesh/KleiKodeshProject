import { getDocument } from 'pdfjs-dist'
import { appendObjects, lastTrailer, latin1, readObjectValue, valueEnd } from '@/features/pdf-organizer/pdfRotationUpdate'

/**
 * Adds a text layer to pages of a PDF: the recognised words as invisible text (render mode 3)
 * drawn over the page, so the page looks the same but can be searched, selected and copied.
 * Written as one incremental update (the page's own content is untouched):
 * - one shared font (Type0 / Identity-H, not embedded) whose ToUnicode map says which letter each
 *   code is - nothing is drawn with it, so no glyphs are needed;
 * - per page, one small content stream with the words, each placed on its box (position, angle,
 *   size, and a horizontal scale that stretches the word's letters over the box);
 * - the page's dictionary again, with its /Contents wrapped (`q` before, `Q` after, so the page's
 *   own graphics state can not leak into the words) and the font in its /Resources.
 */

/** One recognised word, in the page's user space. */
export interface OcrWord {
  text: string
  /** Left end of the word's baseline. */
  x: number
  y: number
  /** Direction of the baseline, radians (0 = along +x of user space). */
  angle: number
  /** Length of the word along its baseline. */
  width: number
  /** Height of the word's box. */
  size: number
}
export interface OcrPageText {
  /** 0-based page. */
  pageIndex: number
  words: OcrWord[]
}

const FONT_NAME = 'KKOcr'

const HAS_RTL = /[֐-ࣿ]/
const IS_LTR = /[A-Za-z0-9]/
/**
 * A word's letters in VISUAL order (left to right as drawn). PDF.js reads a content stream as
 * visual order and turns Hebrew / Arabic back into reading order itself (its bidi step), so a word
 * written in reading order would come out reversed: "באו" read as "ואב". Right-to-left runs are
 * reversed, left-to-right runs (digits, Latin) keep their order, and the runs swap places.
 */
function visualOrder(letters: string[]): string[] {
  if (!letters.some((ch) => HAS_RTL.test(ch))) return letters
  const runs: { ltr: boolean; chars: string[] }[] = []
  for (const ch of letters) {
    const ltr = IS_LTR.test(ch)
    const last = runs[runs.length - 1]
    if (last && last.ltr === ltr) last.chars.push(ch)
    else runs.push({ ltr, chars: [ch] })
  }
  return runs.reverse().flatMap((run) => (run.ltr ? run.chars : run.chars.reverse()))
}

const num = (v: number) => String(Math.round(v * 1000) / 1000)

/** The text as UTF-16BE hex, for a ToUnicode entry. */
function utf16Hex(ch: string): string {
  let out = ''
  for (let i = 0; i < ch.length; i++) out += ch.charCodeAt(i).toString(16).padStart(4, '0')
  return out.toUpperCase()
}

function toUnicodeCMap(chars: string[]): string {
  const lines = [
    '/CIDInit /ProcSet findresource begin',
    '12 dict begin',
    'begincmap',
    '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
    '/CMapName /Adobe-Identity-UCS def',
    '/CMapType 2 def',
    '1 begincodespacerange',
    '<0000> <FFFF>',
    'endcodespacerange',
  ]
  for (let i = 0; i < chars.length; i += 100) {
    const chunk = chars.slice(i, i + 100)
    lines.push(`${chunk.length} beginbfchar`)
    chunk.forEach((ch, k) => lines.push(`<${(i + k + 1).toString(16).padStart(4, '0').toUpperCase()}> <${utf16Hex(ch)}>`))
    lines.push('endbfchar')
  }
  lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end')
  return lines.join('\n')
}

const stream = (body: string) => `<</Length ${body.length}>>\nstream\n${body}\nendstream`

/** `/Name value` of a page dictionary's top level, value being a reference or a direct array / dictionary. */
function keyRange(dict: string, key: string): { start: number; end: number; value: string } | null {
  const m = new RegExp(`/${key}(?![A-Za-z])\\s*`).exec(dict)
  if (!m) return null
  const valueStart = m.index + m[0].length
  const ref = /^(\d+)\s+(\d+)\s+R/.exec(dict.slice(valueStart, valueStart + 32))
  if (ref) return { start: m.index, end: valueStart + ref[0].length, value: ref[0] }
  const end = valueEnd(dict, valueStart)
  return { start: m.index, end, value: dict.slice(valueStart, end) }
}
const isRef = (v: string) => /^\d+\s+\d+\s+R$/.test(v.trim())
const refParts = (v: string) => {
  const m = /^(\d+)\s+(\d+)\s+R$/.exec(v.trim())!
  return { num: Number(m[1]), gen: Number(m[2]) }
}

/**
 * `bytes` with the words of `pages` added as invisible text. Throws for an encrypted file (its
 * strings and streams would have to be encrypted too).
 */
export async function addOcrTextLayer(bytes: Uint8Array, pages: OcrPageText[]): Promise<Uint8Array> {
  const withWords = pages.filter((p) => p.words.length)
  if (!withWords.length) return bytes
  const text = latin1(bytes)
  const trailer = lastTrailer(text)
  if (/\/Encrypt\b/.test(trailer.dict)) throw new Error('encrypted')

  // The page objects (from PDF.js, like the rotation update).
  const doc = await getDocument({ data: bytes.slice() }).promise
  const refs = new Map<number, { num: number; gen: number }>()
  try {
    for (const p of withWords) {
      const page = await doc.getPage(p.pageIndex + 1)
      if (!page.ref) throw new Error(`page ${p.pageIndex + 1} has no object`)
      refs.set(p.pageIndex, { num: page.ref.num, gen: page.ref.gen })
    }
  } finally {
    void doc.loadingTask.destroy()
  }

  // Object numbers for what is new.
  let next = trailer.size
  const parts: { num: number; gen: number; body: string }[] = []
  const add = (body: string) => {
    const n = next++
    parts.push({ num: n, gen: 0, body })
    return n
  }

  // The letters used: code = position + 1.
  const codes = new Map<string, number>()
  const chars: string[] = []
  const codeOf = (ch: string) => {
    let c = codes.get(ch)
    if (!c) {
      chars.push(ch)
      codes.set(ch, (c = chars.length))
    }
    return c
  }
  const contents = new Map<number, string>()
  for (const p of withWords) {
    let body = ''
    for (const w of p.words) {
      const letters = visualOrder(Array.from(w.text.replace(/\s+/g, '')))
      if (!letters.length || w.width <= 0 || w.size <= 0) continue
      const hex = letters.map((ch) => codeOf(ch).toString(16).padStart(4, '0')).join('')
      const scale = (w.width / (letters.length * w.size)) * 100
      const c = Math.cos(w.angle)
      const s = Math.sin(w.angle)
      body += `BT 3 Tr /${FONT_NAME} ${num(w.size)} Tf ${num(scale)} Tz ${num(c)} ${num(s)} ${num(-s)} ${num(c)} ${num(w.x)} ${num(w.y)} Tm <${hex}> Tj ET\n`
    }
    if (body) contents.set(p.pageIndex, body)
  }
  if (!contents.size) return bytes

  // The font.
  const toUnicode = add(stream(toUnicodeCMap(chars)))
  const descriptor = add(`<</Type /FontDescriptor /FontName /KKOcrInvisible /Flags 4 /FontBBox [0 -200 1000 800] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80>>`)
  const cidFont = add(`<</Type /Font /Subtype /CIDFontType2 /BaseFont /KKOcrInvisible /CIDSystemInfo <</Registry (Adobe) /Ordering (Identity) /Supplement 0>> /FontDescriptor ${descriptor} 0 R /DW 1000 /CIDToGIDMap /Identity>>`)
  const font = add(`<</Type /Font /Subtype /Type0 /BaseFont /KKOcrInvisible /Encoding /Identity-H /DescendantFonts [${cidFont} 0 R] /ToUnicode ${toUnicode} 0 R>>`)
  const before = add(stream('q'))

  const cache: { streams?: Map<number, string> } = {}
  const objectText = (r: { num: number; gen: number }) => readObjectValue(bytes, text, r.num, r.gen, cache)

  /** The page's /Resources value as direct text: its own, the one it points to, or the parent's. */
  async function resourcesOf(pageDict: string): Promise<string | null> {
    let dict: string | null = pageDict
    for (let hops = 0; dict && hops < 32; hops++) {
      const key = keyRange(dict, 'Resources')
      if (key) return isRef(key.value) ? await objectText(refParts(key.value)) : key.value
      const parent = keyRange(dict, 'Parent')
      if (!parent || !isRef(parent.value)) return null
      dict = await objectText(refParts(parent.value))
    }
    return null
  }
  /** `resources` with the font added to its /Font (a direct dictionary, or the one it points to copied in). */
  async function withFont(resources: string | null): Promise<string> {
    const entry = `/${FONT_NAME} ${font} 0 R`
    if (!resources || !resources.trim().startsWith('<<')) return `<</Font <<${entry}>>>>`
    const key = keyRange(resources, 'Font')
    if (!key) return `<</Font <<${entry}>> ` + resources.slice(2)
    let fonts = key.value
    if (isRef(fonts)) fonts = (await objectText(refParts(fonts))) ?? '<<>>'
    if (!fonts.trim().startsWith('<<')) fonts = '<<>>'
    const merged = `<<${entry} ${fonts.trim().slice(2)}`
    return resources.slice(0, key.start) + `/Font ${merged}` + resources.slice(key.end)
  }

  for (const p of withWords) {
    const body = contents.get(p.pageIndex)
    const ref = refs.get(p.pageIndex)
    if (!body || !ref) continue
    const dict = await objectText(ref)
    if (!dict || !/\/Type\s*\/Page\b/.test(dict)) throw new Error(`page object ${ref.num} not found`)
    const after = add(stream(`Q\nq\n${body}Q`))

    // /Contents: our `q`, the page's own streams, our words.
    const contentsKey = keyRange(dict, 'Contents')
    let own = ''
    if (contentsKey) {
      if (isRef(contentsKey.value)) {
        const target = await objectText(refParts(contentsKey.value))
        own = target?.trim().startsWith('[') ? target.trim().slice(1, -1) : contentsKey.value
      } else own = contentsKey.value.trim().replace(/^\[|\]$/g, '')
    }
    const resources = await withFont(await resourcesOf(dict))

    // Remove the page's own /Contents and /Resources (the later one first, so offsets hold).
    const removals = [keyRange(dict, 'Contents'), keyRange(dict, 'Resources')].filter((k): k is NonNullable<typeof k> => !!k).sort((a, b) => b.start - a.start)
    let cleaned = dict
    for (const k of removals) cleaned = cleaned.slice(0, k.start) + cleaned.slice(k.end)
    const rest = cleaned.slice(2)
    parts.push({ num: ref.num, gen: ref.gen, body: `<</Contents [${before} 0 R ${own} ${after} 0 R] /Resources ${resources}` + rest })
  }

  return appendObjects(bytes, text, parts)
}
