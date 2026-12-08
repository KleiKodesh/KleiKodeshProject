// No-loss check for compressed PDFs, shared by the app (browser canvas) and CI (Node + @napi-rs/canvas).
// Pure module: no imports, only erasable TypeScript, so Node runs it directly (type stripping).
// Compares page count, outline (titles, targets resolved to page numbers, URLs), and per page:
// text content, annotations/links, and a full render pixel by pixel at (at least) the native
// resolution of the page's images, so every image pixel is compared.

/* eslint-disable @typescript-eslint/no-explicit-any */
export interface VerifyCanvasFactory {
  create(width: number, height: number): { canvas: any; context: any }
}

export interface VerifyResult {
  ok: boolean
  /** 1-based page that failed, 0 for document-level checks. */
  page?: number
  reason?: string
  pages: number
  /** Highest render scale used (pages with images render at their native resolution). */
  maxScale?: number
}

export interface VerifyOptions {
  scale?: number
  canvasFactory: VerifyCanvasFactory
  /** Called after each page, for progress. */
  onPage?: (page: number, pages: number) => void
  /** Cap on pixels per rendered page (memory). Default 60 million. */
  maxPixels?: number
}

async function destPage(doc: any, dest: any): Promise<number | null> {
  try {
    const d = typeof dest === 'string' ? await doc.getDestination(dest) : dest
    if (!Array.isArray(d) || d.length === 0) return null
    const ref = d[0]
    if (typeof ref === 'number') return ref
    return await doc.getPageIndex(ref)
  } catch {
    return -1 // unresolvable in both files compares equal; a difference still shows
  }
}

async function outlineSig(doc: any, items: any[] | null): Promise<any[]> {
  if (!items) return []
  const out: any[] = []
  for (const it of items) {
    out.push({
      title: it.title, url: it.url ?? null, unsafeUrl: it.unsafeUrl ?? null, bold: !!it.bold, italic: !!it.italic,
      color: it.color ? Array.from(it.color) : null, action: it.action ?? null,
      page: it.dest ? await destPage(doc, it.dest) : null,
      items: await outlineSig(doc, it.items),
    })
  }
  return out
}

const ANNOT_KEYS = ['annotationType', 'subtype', 'url', 'unsafeUrl', 'action', 'newWindow', 'fieldType', 'fieldName',
  'fieldValue', 'hasAppearance', 'noView', 'noHTML', 'quadPoints', 'borderStyle', 'color']

async function annotSig(doc: any, annots: any[]): Promise<string> {
  const out: any[] = []
  for (const a of annots) {
    const o: any = { rect: a.rect ? Array.from(a.rect).map((n: any) => Math.round(Number(n) * 1000) / 1000) : null }
    for (const k of ANNOT_KEYS) if (a[k] !== undefined) o[k] = a[k] instanceof Uint8ClampedArray ? Array.from(a[k]) : a[k]
    o.contents = a.contentsObj?.str ?? null
    o.title = a.titleObj?.str ?? null
    o.attachment = a.attachment?.filename ?? null
    if (a.dest) o.page = await destPage(doc, a.dest)
    out.push(o)
  }
  return JSON.stringify(out)
}

function textSig(tc: any): string {
  return JSON.stringify(tc.items.map((i: any) => [i.str, i.dir, i.hasEOL, (i.transform ?? []).map((n: number) => Math.round(n * 1000) / 1000)]))
}

/** Render scale at which the page's widest image is drawn at least 1:1 (paintImageXObject /
 *  paintImageMaskXObject args carry the image's pixel size), so the pixel compare sees every
 *  image pixel; at least `min`, capped by `maxPixels`. */
async function nativeScale(page: any, min: number, maxPixels: number): Promise<number> {
  const ops = await page.getOperatorList()
  let need = 0
  const vp = page.getViewport({ scale: 1 })
  for (let i = 0; i < ops.argsArray.length; i++) {
    const a = ops.argsArray[i]
    if (Array.isArray(a) && typeof a[0] === 'string' && typeof a[1] === 'number' && typeof a[2] === 'number' && /img/.test(a[0]))
      need = Math.max(need, a[1] / vp.width, a[2] / vp.height)
    else if (Array.isArray(a) && a[0] && typeof a[0] === 'object' && typeof a[0].width === 'number' && typeof a[0].height === 'number')
      need = Math.max(need, a[0].width / vp.width, a[0].height / vp.height)
  }
  let scale = Math.max(min, Math.ceil(need * 100) / 100)
  const cap = Math.sqrt(maxPixels / (vp.width * vp.height))
  if (scale > cap) scale = cap
  return scale
}

async function render(page: any, scale: number, f: VerifyCanvasFactory): Promise<Uint8ClampedArray> {
  const vp = page.getViewport({ scale })
  const w = Math.ceil(vp.width), h = Math.ceil(vp.height)
  const { canvas, context } = f.create(w, h)
  await page.render({ canvasContext: context, canvas, viewport: vp, annotationMode: 1 }).promise
  return context.getImageData(0, 0, w, h).data
}

export async function verifyCompressedPdf(a: any, b: any, opts: VerifyOptions): Promise<VerifyResult> {
  const scale = opts.scale ?? 2
  const pages = a.numPages
  if (b.numPages !== pages) return { ok: false, page: 0, reason: `page count ${pages} -> ${b.numPages}`, pages }
  const [oa, ob] = await Promise.all([a.getOutline(), b.getOutline()])
  const [sa, sb] = [JSON.stringify(await outlineSig(a, oa)), JSON.stringify(await outlineSig(b, ob))]
  if (sa !== sb) return { ok: false, page: 0, reason: 'bookmarks differ', pages }

  let maxScale = 0
  for (let n = 1; n <= pages; n++) {
    const [pa, pb] = await Promise.all([a.getPage(n), b.getPage(n)])
    try {
      if (JSON.stringify(pa.view) !== JSON.stringify(pb.view) || pa.rotate !== pb.rotate)
        return { ok: false, page: n, reason: 'page size or rotation differs', pages }
      const [ta, tb] = await Promise.all([pa.getTextContent(), pb.getTextContent()])
      if (textSig(ta) !== textSig(tb)) return { ok: false, page: n, reason: 'text differs', pages }
      const [aa, ab] = await Promise.all([pa.getAnnotations(), pb.getAnnotations()])
      if ((await annotSig(a, aa)) !== (await annotSig(b, ab))) return { ok: false, page: n, reason: 'links or annotations differ', pages }
      const sc = Math.max(await nativeScale(pa, scale, opts.maxPixels ?? 60e6), await nativeScale(pb, scale, opts.maxPixels ?? 60e6))
      const ra = await render(pa, sc, opts.canvasFactory)
      const rb = await render(pb, sc, opts.canvasFactory)
      if (ra.length !== rb.length) return { ok: false, page: n, reason: 'render size differs', pages }
      for (let i = 0; i < ra.length; i++)
        if (ra[i] !== rb[i]) return { ok: false, page: n, reason: `pixel differs at ${Math.floor(i / 4)} (scale ${sc.toFixed(2)})`, pages }
      maxScale = Math.max(maxScale, sc)
    } finally {
      pa.cleanup(); pb.cleanup()
    }
    opts.onPage?.(n, pages)
  }
  return { ok: true, pages, maxScale }
}
