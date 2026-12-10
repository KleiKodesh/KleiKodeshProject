import { getDocument } from 'pdfjs-dist'
import { deflate, inflate, readStreamObject, stripInvisibleText } from './pdfInvisibleText'
import { appendObjects, lastTrailer, latin1, readObjectValue, valueEnd } from '@/features/pdf-organizer/pdfRotationUpdate'

/**
 * Adds a text layer to pages of a PDF from Tesseract's own "text only" PDF of each page (what
 * the service's native Tesseract writes, Core Ocr/PdfOcr.cs TextOnlyPdf): invisible text (render mode 3) in its GlyphLessFont, with
 * Tesseract's own placement of every word and its own handling of right-to-left lines (a mirrored
 * text matrix, the letters in reading order). Nothing of that is redone here:
 * - the font objects of the first Tesseract page are copied once and shared;
 * - each page's content stream is copied (its font name changed to ours) and drawn through a matrix
 *   that maps Tesseract's page (points, from the image's pixels) onto the real page - so the page's
 *   size, turn and crop origin are all taken care of by that one matrix;
 * - the page's dictionary gets its /Contents wrapped (our `q` before, `Q` after) and the font in its
 *   /Resources.
 * One incremental update is appended; the page's own content is untouched.
 */

export interface OcrPageText {
  /** 0-based page. */
  pageIndex: number
  /** Tesseract's text-only PDF of the page image. */
  pdf: Uint8Array
  /**
   * Where the image's corners are on the real page (user space): its bottom-left pixel corner
   * (0, height), its bottom-right (width, height) and its top-left (0, 0).
   */
  corners: { origin: number[]; xEnd: number[]; yEnd: number[] }
}

const FONT_NAME = 'KKOcr'

const num = (v: number) => String(Math.round(v * 1e6) / 1e6)


/** An object of Tesseract's PDF: its dictionary text and, when it has one, its stream bytes. */
interface TessObject {
  dict: string
  stream: Uint8Array | null
}

/** Tesseract's PDF: plain "n 0 obj" objects with a direct /Length on every stream. */
function parseTessPdf(bytes: Uint8Array): Map<number, TessObject> {
  const text = latin1(bytes)
  const objects = new Map<number, TessObject>()
  const re = /(?:^|\n)(\d+) 0 obj\s*/g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = m.index + m[0].length
    if (!text.startsWith('<<', start)) continue
    const end = valueEnd(text, start)
    const dict = text.slice(start, end)
    let stream: Uint8Array | null = null
    const keyword = /^\s*stream\r?\n/.exec(text.slice(end, end + 16))
    if (keyword) {
      const length = Number(/\/Length\s+(\d+)/.exec(dict)?.[1])
      if (!Number.isFinite(length)) throw new Error('Tesseract PDF: stream without a length')
      const dataStart = end + keyword[0].length
      stream = bytes.subarray(dataStart, dataStart + length)
      re.lastIndex = dataStart + length
    } else re.lastIndex = end
    objects.set(Number(m[1]), { dict, stream })
  }
  return objects
}

/** The page object of a Tesseract PDF, with what it points to. */
function tessPage(objects: Map<number, TessObject>) {
  for (const [, o] of objects) {
    if (!/\/Type\s*\/Page\b/.test(o.dict)) continue
    const box = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/.exec(o.dict)
    const contents = /\/Contents\s+(\d+)\s+0\s+R/.exec(o.dict)
    const font = /\/Font\s*<<\s*(\/\S+)\s+(\d+)\s+0\s+R/.exec(o.dict)
    if (!box || !contents || !font) throw new Error('Tesseract PDF: unexpected page')
    return { width: Number(box[1]), height: Number(box[2]), contents: Number(contents[1]), fontName: font[1]!, fontObject: Number(font[2]) }
  }
  throw new Error('Tesseract PDF: no page')
}

const stream = (dict: string, body: string) => `${dict}\nstream\n${body}\nendstream`
const plainStream = (body: string) => stream(`<</Length ${body.length}>>`, body)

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
 * `bytes` with the Tesseract text of `pages` added as invisible text. With `replaceOld`, the page's
 * existing INVISIBLE text (an earlier OCR layer; see pdfInvisibleText) is taken out first, so the layer
 * is replaced and not doubled. Throws for an encrypted file (its strings and streams would have to be
 * encrypted too).
 */
export async function addOcrTextLayer(bytes: Uint8Array, pages: OcrPageText[], options: { replaceOld?: boolean } = {}): Promise<Uint8Array> {
  if (!pages.length) return bytes
  const text = latin1(bytes)
  const trailer = lastTrailer(text)
  if (/\/Encrypt\b/.test(trailer.dict)) throw new Error('encrypted')

  // The page objects (from PDF.js, like the rotation update).
  const doc = await getDocument({ data: bytes.slice() }).promise
  const refs = new Map<number, { num: number; gen: number }>()
  try {
    for (const p of pages) {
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

  // The font (Tesseract's GlyphLessFont and what it points to), copied once from the first page.
  const first = parseTessPdf(pages[0]!.pdf)
  const firstPage = tessPage(first)
  const renumber = new Map<number, number>()
  const queue = [firstPage.fontObject]
  while (queue.length) {
    const n = queue.shift()!
    if (renumber.has(n)) continue
    const o = first.get(n)
    if (!o) throw new Error(`Tesseract PDF: object ${n} missing`)
    renumber.set(n, next++)
    for (const m of o.dict.matchAll(/(\d+)\s+0\s+R/g)) queue.push(Number(m[1]))
  }
  for (const [old, now] of renumber) {
    const o = first.get(old)!
    const dict = o.dict.replace(/(\d+)\s+0\s+R/g, (_, n: string) => `${renumber.get(Number(n))} 0 R`)
    parts.push({ num: now, gen: 0, body: o.stream ? stream(dict, latin1(o.stream)) : dict })
  }
  const font = renumber.get(firstPage.fontObject)!

  const before = add(plainStream('q'))
  const end = add(plainStream('Q'))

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

  /** Content streams already rewritten (a stream can be shared by pages). */
  const rewritten = new Set<string>()
  for (const p of pages) {
    const ref = refs.get(p.pageIndex)
    if (!ref) continue
    const dict = await objectText(ref)
    if (!dict || !/\/Type\s*\/Page\b/.test(dict)) throw new Error(`page object ${ref.num} not found`)

    // Tesseract's text content for this page, with our font name.
    const objects = parseTessPdf(p.pdf)
    const tess = tessPage(objects)
    const contentObject = objects.get(tess.contents)
    if (!contentObject?.stream) throw new Error('Tesseract PDF: no content stream')
    const flate = /\/FlateDecode/.test(contentObject.dict)
    const raw = flate ? await inflate(contentObject.stream) : contentObject.stream
    const content = latin1(raw).split(tess.fontName).join(`/${FONT_NAME}`)
    const packed = latin1(await deflate(Uint8Array.from(content, (c) => c.charCodeAt(0))))
    const contentRef = add(stream(`<</Length ${packed.length} /Filter /FlateDecode>>`, packed))

    // Tesseract's page (0..W, 0..H points, y up) onto the real page: the matrix from its three corners.
    const [ox = 0, oy = 0] = p.corners.origin
    const [xx = 0, xy = 0] = p.corners.xEnd
    const [yx = 0, yy = 0] = p.corners.yEnd
    const matrix = [(xx - ox) / tess.width, (xy - oy) / tess.width, (yx - ox) / tess.height, (yy - oy) / tess.height, ox, oy]
      .map((v) => num(v))
      .join(' ')
    const mid = add(plainStream(`Q\nq\n${matrix} cm`))

    // /Contents: our `q`, the page's own streams, then Tesseract's text under the matrix.
    const contentsKey = keyRange(dict, 'Contents')
    let own = ''
    if (contentsKey) {
      if (isRef(contentsKey.value)) {
        const target = await objectText(refParts(contentsKey.value))
        own = target?.trim().startsWith('[') ? target.trim().slice(1, -1) : contentsKey.value
      } else own = contentsKey.value.trim().replace(/^\[|\]$/g, '')
    }
    if (options.replaceOld) {
      for (const m of own.matchAll(/(\d+)\s+(\d+)\s+R/g)) {
        const key = `${m[1]} ${m[2]}`
        if (rewritten.has(key)) continue
        rewritten.add(key)
        try {
          const object = readStreamObject(bytes, text, Number(m[1]), Number(m[2]))
          if (!object) continue
          const filter = /\/Filter\s*(?:\[\s*)?\/(\w+)/.exec(object.dict)?.[1]
          if ((filter && filter !== 'FlateDecode') || /\/DecodeParms/.test(object.dict)) continue
          const stripped = stripInvisibleText(latin1(filter ? await inflate(object.data) : object.data))
          if (stripped === null) continue
          const repacked = latin1(await deflate(Uint8Array.from(stripped, (c) => c.charCodeAt(0))))
          parts.push({ num: Number(m[1]), gen: Number(m[2]), body: stream(`<</Length ${repacked.length} /Filter /FlateDecode>>`, repacked) })
        } catch (err) {
          // A stream that can not be read or unpacked is left as it is (its old text, if any, stays): the rest goes on.
          console.warn('[PdfReaderOcr] content stream left as it is', key, err)
        }
      }
    }
    const resources = await withFont(await resourcesOf(dict))

    // Remove the page's own /Contents and /Resources (the later one first, so offsets hold).
    const removals = [keyRange(dict, 'Contents'), keyRange(dict, 'Resources')].filter((k): k is NonNullable<typeof k> => !!k).sort((a, b) => b.start - a.start)
    let cleaned = dict
    for (const k of removals) cleaned = cleaned.slice(0, k.start) + cleaned.slice(k.end)
    parts.push({
      num: ref.num,
      gen: ref.gen,
      body: `<</Contents [${before} 0 R ${own} ${mid} 0 R ${contentRef} 0 R ${end} 0 R] /Resources ${resources}` + cleaned.slice(2),
    })
  }

  return appendObjects(bytes, text, parts)
}
