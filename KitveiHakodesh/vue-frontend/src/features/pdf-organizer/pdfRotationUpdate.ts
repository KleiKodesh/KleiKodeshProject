import { getDocument } from 'pdfjs-dist'

/**
 * Turns pages of a PDF by appending one incremental update: each turned page's dictionary is
 * written again with a new /Rotate, followed by an uncompressed cross-reference stream.
 * PDF.js's page editor (extractPages) has no rotation, so the organizer turns pages after it.
 *
 * The page's dictionary is read from the file itself: a plain "n g obj" or an entry of an
 * object stream (FlateDecode, as PDF.js writes them). The page keeps its object number, so
 * strings in an encrypted file stay valid, and nothing else in the file changes.
 */

export const enc = (s: string): Uint8Array => {
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff
  return out
}
export function latin1(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return s
}

/** End (exclusive) of the PDF value starting at `start` - a dictionary, array, string or plain token. */
export function valueEnd(text: string, start: number): number {
  let depth = 0
  let i = start
  for (; i < text.length; i++) {
    const c = text[i]!
    if (c === '%') { while (i < text.length && text[i] !== '\n' && text[i] !== '\r') i++; continue }
    if (c === '(') {
      let nest = 1
      for (i++; i < text.length && nest; i++) {
        if (text[i] === '\\') i++
        else if (text[i] === '(') nest++
        else if (text[i] === ')') nest--
      }
      i--
      if (!depth) return i + 1
      continue
    }
    if (c === '<' && text[i + 1] === '<') { depth++; i++; continue }
    if (c === '>' && text[i + 1] === '>') { depth--; i++; if (!depth) return i + 1; continue }
    if (c === '<') { i = text.indexOf('>', i); if (!depth) return i + 1; continue }
    if (c === '[') { depth++; continue }
    if (c === ']') { depth--; if (!depth) return i + 1; continue }
    if (!depth && i > start && /[\s/]/.test(c)) return i
  }
  return i
}

export function dictAt(text: string, from: number): string | null {
  const open = text.indexOf('<<', from)
  if (open < 0) return null
  return text.slice(open, valueEnd(text, open))
}

async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/** A direct integer, or an indirect one resolved from a plain object. */
function intValue(text: string, dict: string, key: string): number | null {
  const ref = new RegExp(`/${key}\\s+(\\d+)\\s+(\\d+)\\s+R`).exec(dict)
  if (ref) {
    const m = [...text.matchAll(new RegExp(`(?:^|\\s)${ref[1]}\\s+${ref[2]}\\s+obj\\s+(\\d+)`, 'g'))].pop()
    return m ? Number(m[1]) : null
  }
  const direct = new RegExp(`/${key}\\s+(\\d+)`).exec(dict)
  return direct ? Number(direct[1]) : null
}

/** Every object held in an object stream, by number (later streams win). */
export async function objectStreamObjects(bytes: Uint8Array, text: string): Promise<Map<number, string>> {
  const objects = new Map<number, string>()
  const re = /(\d+)\s+(\d+)\s+obj\s*<</g
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const dictStart = m.index + m[0].length - 2
    const end = valueEnd(text, dictStart)
    const dict = text.slice(dictStart, end)
    re.lastIndex = end
    if (!/\/Type\s*\/ObjStm\b/.test(dict)) continue
    const streamKw = /^\s*stream\r?\n/.exec(text.slice(end, end + 16))
    const length = intValue(text, dict, 'Length')
    if (!streamKw || length == null) continue
    const dataStart = end + streamKw[0].length
    let data = bytes.subarray(dataStart, dataStart + length)
    const filter = /\/Filter\s*\[?\s*\/(\w+)/.exec(dict)?.[1]
    if (filter === 'FlateDecode') {
      if (/\/DecodeParms/.test(dict)) continue // predictors: not written by PDF.js for object streams
      try { data = await inflate(data) } catch { continue }
    } else if (filter) continue
    const n = Number(/\/N\s+(\d+)/.exec(dict)?.[1])
    const first = Number(/\/First\s+(\d+)/.exec(dict)?.[1])
    if (!Number.isFinite(n) || !Number.isFinite(first)) continue
    const body = latin1(data)
    const header = body.slice(0, first).trim().split(/\s+/).map(Number)
    for (let k = 0; k < n; k++) {
      const num = header[2 * k]!
      const off = first + header[2 * k + 1]!
      const next = k + 1 < n ? first + header[2 * k + 3]! : body.length
      objects.set(num, body.slice(off, next).trim())
    }
  }
  return objects
}

/**
 * Returns `bytes` with the pages at the given 0-based indexes turned by the given extra
 * degrees (clockwise) on top of their own rotation.
 */
/** A visible area of a page in PDF user space: [x0, y0, x1, y1]. */
export type PageBox = [number, number, number, number]

/**
 * `boxes`: pages (0-based) whose /CropBox is set - a box, or a function given the page's current
 * view ([x0, y0, x1, y1]) that returns the box (picture pages, cropped to the picture).
 */
export async function setPageRotations(
  bytes: Uint8Array,
  turns: Map<number, number>,
  boxes: Map<number, PageBox | ((view: PageBox) => PageBox)> = new Map(),
  pictures: Map<number, { width: number; height: number }> = new Map(),
): Promise<Uint8Array> {
  // Page objects and their current (inherited) rotation, from PDF.js.
  const doc = await getDocument({ data: bytes.slice() }).promise
  const targets: { num: number; gen: number; rotate: number; box?: PageBox; picture?: { width: number; height: number; scale: number; left: number; bottom: number } }[] = []
  try {
    for (const index of new Set([...turns.keys(), ...boxes.keys(), ...pictures.keys()])) {
      const page = await doc.getPage(index + 1)
      const ref = page.ref
      if (!ref) throw new Error(`page ${index + 1} has no object`)
      const box = boxes.get(index)
      const size = pictures.get(index)
      let picture: (typeof targets)[number]['picture']
      if (size) {
        // The picture sits (as drawn by the page editor) in `drawn`; the page becomes the picture's own size.
        const drawn = (typeof box === 'function' ? box(page.view as PageBox) : box) as PageBox
        const scale = size.width / (drawn[2] - drawn[0])
        picture = { ...size, scale, left: drawn[0], bottom: drawn[1] }
      }
      targets.push({
        picture,
        num: ref.num,
        gen: ref.gen,
        rotate: (((page.rotate + (turns.get(index) ?? 0)) % 360) + 360) % 360,
        box: picture ? [0, 0, picture.width, picture.height] : typeof box === 'function' ? box(page.view as PageBox) : box,
      })
    }
  } finally {
    void doc.loadingTask.destroy()
  }

  const text = latin1(bytes)
  let streamObjects: Map<number, string> | null = null
  const parts: { num: number; gen: number; body: string }[] = []
  let nextNum = lastTrailer(text).size
  const stream = (content: string) => {
    const num = nextNum++
    parts.push({ num, gen: 0, body: `<</Length ${content.length}>>\nstream\n${content}\nendstream` })
    return `${num} 0 R`
  }
  for (const t of targets) {
    let dict: string | null = null
    const plain = [...text.matchAll(new RegExp(`(?:^|[\\s>])${t.num}\\s+${t.gen}\\s+obj\\b`, 'g'))].pop()
    if (plain) dict = dictAt(text, plain.index! + plain[0].length)
    if (!dict) {
      streamObjects ??= await objectStreamObjects(bytes, text)
      const obj = streamObjects.get(t.num)
      dict = obj ? dictAt(obj, 0) : null
    }
    if (!dict || !/\/Type\s*\/Page\b/.test(dict)) throw new Error(`page object ${t.num} not found`)
    const crop = t.box ? ` /CropBox [${t.box.map((v) => v.toFixed(3)).join(' ')}]` : ''
    let rest = dict.slice(2).replace(/\/Rotate\s+-?\d+(?:\.\d+)?/g, '')
    if (t.box) rest = rest.replace(/\/CropBox\s*(?:\[[^\]]*\]|\d+\s+\d+\s+R)/g, '')
    let media = ''
    if (t.picture) {
      // Scale the page content so the picture fills a page of exactly its own width and height.
      const { scale, left, bottom, width, height } = t.picture
      const contents = /\/Contents\s*(\[[^\]]*\]|\d+\s+\d+\s+R)/.exec(rest)
      if (!contents) throw new Error(`picture page ${t.num} has no content`)
      const n = (v: number) => v.toFixed(4)
      const before = stream(`q ${n(scale)} 0 0 ${n(scale)} ${n(-left * scale)} ${n(-bottom * scale)} cm`)
      const after = stream('Q')
      const inner = contents[1]!.replace(/^\[|\]$/g, '')
      rest = rest.replace(contents[0], `/Contents [${before} ${inner} ${after}]`).replace(/\/MediaBox\s*\[[^\]]*\]/g, '')
      media = ` /MediaBox [0 0 ${n(width)} ${n(height)}]`
    }
    const body = `<</Rotate ${t.rotate}${crop}${media}` + rest
    parts.push({ num: t.num, gen: t.gen, body })
  }

  return appendObjects(bytes, text, parts)
}

/** The newest object `num gen`: its dictionary (plain "n g obj", else from an object stream), or null. */
export async function readObjectValue(bytes: Uint8Array, text: string, num: number, gen: number, cache: { streams?: Map<number, string> } = {}): Promise<string | null> {
  const plain = [...text.matchAll(new RegExp(`(?:^|[\\s>])${num}\\s+${gen}\\s+obj\\b`, 'g'))].pop()
  if (plain) {
    const at = plain.index! + plain[0].length
    const m = /^\s*/.exec(text.slice(at, at + 64))!
    const start = at + m[0].length
    return text.slice(start, valueEnd(text, start))
  }
  cache.streams ??= await objectStreamObjects(bytes, text)
  const obj = cache.streams.get(num)
  return obj ?? null
}

/** The last trailer (or xref stream dictionary) of the file: /Root, /Size, /Encrypt... */
export function lastTrailer(text: string): { dict: string; prev: number; size: number } {
  const startxref = [...text.matchAll(/startxref\s+(\d+)/g)].pop()
  if (!startxref) throw new Error('no startxref')
  const prev = Number(startxref[1])
  const dict = /^xref/.test(text.slice(prev, prev + 4)) ? dictAt(text, text.indexOf('trailer', prev)) : dictAt(text, prev)
  if (!dict) throw new Error('no trailer')
  const size = Number(/\/Size\s+(\d+)/.exec(dict)?.[1])
  if (!Number.isFinite(size)) throw new Error('no /Size')
  return { dict, prev, size }
}

/**
 * Appends one incremental update to `bytes`: the given objects (new or rewritten, by number),
 * then an uncompressed cross-reference stream (numbered after every object in it).
 */
export function appendObjects(bytes: Uint8Array, text: string, parts: { num: number; gen: number; body: string }[]): Uint8Array {
  const { dict: trailer, prev, size } = lastTrailer(text)
  const pick = (re: RegExp) => re.exec(trailer)?.[0] ?? ''
  const root = pick(/\/Root\s+\d+\s+\d+\s+R/)
  if (!root) throw new Error('no /Root')

  const chunks: Uint8Array[] = [bytes]
  let offset = bytes.length
  const push = (s: string | Uint8Array) => {
    const b = typeof s === 'string' ? enc(s) : s
    chunks.push(b)
    offset += b.length
  }
  if (bytes[bytes.length - 1] !== 0x0a) push('\n')
  const entries: { num: number; gen: number; offset: number }[] = []
  for (const p of [...parts].sort((a, b) => a.num - b.num)) {
    entries.push({ num: p.num, gen: p.gen, offset })
    push(`${p.num} ${p.gen} obj\n${p.body}\nendobj\n`)
  }
  const xrefNum = Math.max(size, ...parts.map((p) => p.num + 1))
  const xrefOffset = offset
  entries.push({ num: xrefNum, gen: 0, offset: xrefOffset })
  const row = (e: { gen: number; offset: number }) => [1, (e.offset >>> 24) & 0xff, (e.offset >>> 16) & 0xff, (e.offset >>> 8) & 0xff, e.offset & 0xff, (e.gen >>> 8) & 0xff, e.gen & 0xff]
  const data = new Uint8Array(entries.flatMap(row))
  const index = entries.map((e) => `${e.num} 1`).join(' ')
  const dict = `<</Type /XRef /Size ${xrefNum + 1} /W [1 4 2] /Index [${index}] ${root} ${pick(/\/Info\s+\d+\s+\d+\s+R/)} ${pick(/\/Encrypt\s+\d+\s+\d+\s+R/)} ${pick(/\/ID\s*\[[^\]]*\]/)} /Prev ${prev} /Length ${data.length}>>`
  push(`${xrefNum} 0 obj\n${dict}\nstream\n`)
  push(data)
  push(`\nendstream\nendobj\nstartxref\n${xrefOffset}\n%%EOF\n`)

  const out = new Uint8Array(offset)
  let at = 0
  for (const c of chunks) { out.set(c, at); at += c.length }
  return out
}
