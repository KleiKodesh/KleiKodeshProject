import { PagedPageList, encodePagedLayout, pageGeometry, type PagedDocumentSource, type PagedLayoutSnapshot, type PagedSection } from '@fast-doc-view-paged'
import type { PagedLayoutStore } from '@/components/pagedView/PagedViewHost.vue'
import dafWordsCss from './dafWords.css?raw'

// The daf layout of a Talmud Bavli masechet, as the talmud-bavli-project exports it (demo-website/data/<masechet>/):
// one JSON document per daf, every word placed at its printed spot (x, baseline y, size, squeezed width, face).
// This is a port of that site's renderer (js/daf/*.js) and its generated words.css: the geometry in every file was
// measured against exactly those rules, so they are copied, not redesigned. Everything is built in the document the
// daf is drawn in (all windows alike), never the global one.

/** A masechet the app carries the daf layout for, by its book title in the library. */
const DAF_LAYOUT_FOLDERS: Record<string, string> = {
  'ערכין': 'arachin',
}

const DAF_ROOT = `${import.meta.env.BASE_URL}talmud-daf/`

/** The library titles of the commentaries printed on the daf, by tier (1 Rashi, 2 Tosafot), for a masechet title. */
export function dafCommentaryTitles(title: string): Record<number, string> {
  return { 1: `רש"י על ${title}`, 2: `תוספות על ${title}` }
}

/** The folder of a book's daf layout, or null when the app has none for it. The titles are Bavli-only
 *  (the Mishna's is "משנה ערכין", the Yerushalmi has no ערכין), so the title alone decides. */
export function dafLayoutFolderFor(title: string | null | undefined): string | null {
  return (title && DAF_LAYOUT_FOLDERS[title.trim()]) || null
}

export interface DafIndexEntry { daf: string; path: string; n: number; page: number; w: number; h: number }
export interface DafIndex { v: number; tractate: string; dapim: DafIndexEntry[] }
interface DafWord { t: string; x: number; y: number; s: number; cw: number; f: number; wt?: number; k?: number; l?: number; r?: string; i?: number }
interface DafRegion { kind: string; x: number; y: number; w: number; h: number; band?: number }
export interface DafDocument { v: number; daf: string; tractate: string; w: number; h: number; faces: string[]; words: DafWord[]; regions?: DafRegion[] }

const SUPPORTED_VERSION = 1

export async function loadDafIndex(folder: string): Promise<DafIndex> {
  const res = await fetch(`${DAF_ROOT}${folder}/index.json`)
  if (!res.ok) throw new Error(`daf layout index ${folder}: HTTP ${res.status}`)
  return res.json()
}

export async function loadDaf(folder: string, entry: DafIndexEntry): Promise<DafDocument> {
  const res = await fetch(`${DAF_ROOT}${folder}/${encodeURIComponent(entry.path)}`)
  if (!res.ok) throw new Error(`daf layout ${folder}/${entry.path}: HTTP ${res.status}`)
  const doc = (await res.json()) as DafDocument
  if (doc.v !== SUPPORTED_VERSION) throw new Error(`daf layout v${doc.v}, this reader knows v${SUPPORTED_VERSION}`)
  return doc
}

// ── Faces ──────────────────────────────────────────────────────────────────────
// The faces the site declares (site.css), with the same size-adjust: the coordinates were measured with them.
const FACES: { family: string; file: string; weight: string; sizeAdjust: string }[] = [
  { family: 'Vilna', file: 'Vilna-Regular.woff2', weight: '400', sizeAdjust: '124%' },
  { family: 'Vilna', file: 'Vilna-Bold.woff2', weight: '700', sizeAdjust: '124%' },
  { family: 'Rashi', file: 'Rashi-Regular.woff2', weight: '400', sizeAdjust: '122%' },
]
const facesLoaded = new WeakMap<Document, Promise<void>>()

/** Adds the faces to this document (once) and waits for them: every squeeze is measured against the real glyphs. */
export function ensureDafFaces(doc: Document): Promise<void> {
  let ready = facesLoaded.get(doc)
  if (!ready) {
    const FontFaceCtor = (doc.defaultView as (Window & typeof globalThis) | null)?.FontFace ?? FontFace
    ready = Promise.all(FACES.map(async (face) => {
      const url = new URL(`${DAF_ROOT}fonts/${face.file}`, doc.baseURI).href
      const ff = new FontFaceCtor(face.family, `url("${url}")`, { weight: face.weight, display: 'block' })
      ;(ff as FontFace & { sizeAdjust?: string }).sizeAdjust = face.sizeAdjust
      doc.fonts.add(await ff.load())
    })).then(() => undefined)
    facesLoaded.set(doc, ready)
  }
  return ready
}

function familyOf(faces: string[], index: number): string {
  const name = faces[index]
  return name ? `"${name}", serif` : 'serif'
}

const baselineCache = new WeakMap<Document, Map<string, number>>()

/** The browser's real top-to-baseline distance of a line-height:1 span in this face, in em (the site's strut). */
function baselineOffsetOf(doc: Document, family: string): number {
  let cache = baselineCache.get(doc)
  if (!cache) baselineCache.set(doc, (cache = new Map()))
  const cached = cache.get(family)
  if (cached !== undefined) return cached
  let ratio = 0.8
  const SIZE = 100
  const span = doc.createElement('span')
  span.style.cssText = `position:absolute;top:0;left:0;line-height:1;white-space:pre;font-size:${SIZE}px;visibility:hidden`
  span.style.fontFamily = family
  span.textContent = 'אבג'
  const strut = doc.createElement('span')
  strut.style.cssText = 'display:inline-block;height:0;width:0'
  span.append(strut)
  doc.body.append(span)
  const measured = (strut.getBoundingClientRect().bottom - span.getBoundingClientRect().top) / SIZE
  span.remove()
  if (measured > 0) ratio = measured
  cache.set(family, ratio)
  return ratio
}

const contexts = new WeakMap<Document, CanvasRenderingContext2D>()
const REFERENCE_SIZE = 100

/** Target width over natural width: the print justifies, so each word is squeezed to its measured width. */
function scaleXFor(doc: Document, text: string, family: string, weight: number, targetWidth: number, fontSize: number): number {
  if (!targetWidth || !fontSize) return 1
  let ctx = contexts.get(doc)
  if (!ctx) {
    ctx = doc.createElement('canvas').getContext('2d')!
    contexts.set(doc, ctx)
  }
  ctx.font = `${weight} ${REFERENCE_SIZE}px ${family}`
  const natural = ctx.measureText(text).width
  if (!natural) return 1
  const atSize = (natural * fontSize) / REFERENCE_SIZE
  return atSize ? targetWidth / atSize : 1
}

const pct = (value: number, extent: number) => `${((100 * value) / extent).toFixed(2)}%`
const round3 = (value: number) => String(Math.round(value * 1000) / 1000)
const TIERS = ['gemara', 'rashi', 'tosafot']

// ── As a Pages view source: one daf = one block on its own page, sized to the daf ──────────────────────────────

const PT_TO_PX = 96 / 72
const MARGIN_PT = 24
const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

function fontFaceCss(): string {
  return FACES.map((f) => `@font-face{font-family:'${f.family}';src:url('${new URL(`${DAF_ROOT}fonts/${f.file}`, document.baseURI).href}') format('woff2');font-weight:${f.weight};font-display:block;size-adjust:${f.sizeAdjust}}`).join(' ')
}

// ── Drawing: the site's placed spans; each carries its source line (data-i) and tier (data-k) for clicks ────────

/** The fetched dafim, by page: the few last drawn only (a page drawn again reads it from here). */
const docCache = new Map<string, DafDocument>()
const DOC_CACHE_LIMIT = 16

async function cachedDaf(folder: string, entry: DafIndexEntry): Promise<DafDocument> {
  const key = `${folder}/${entry.path}`
  const hit = docCache.get(key)
  if (hit) { docCache.delete(key); docCache.set(key, hit); return hit }
  const doc = await loadDaf(folder, entry)
  docCache.set(key, doc)
  while (docCache.size > DOC_CACHE_LIMIT) docCache.delete(docCache.keys().next().value!)
  return doc
}

/** One daf's block: a box of the daf's own size (px at 100 %), its frames and its placed words. */
function dafBlockHtml(daf: DafDocument, page: number): string {
  const doc = document
  const parts: string[] = []
  for (const region of daf.regions ?? []) {
    const band = region.band ? `--frame-ribbon:calc(var(--total-scale-factor) * ${Math.round(region.band * 100) / 100}px);` : ''
    parts.push(`<div class="region-${region.kind}" style="left:${pct(region.x, daf.w)};top:${pct(region.y, daf.h)};width:${pct(region.w, daf.w)};height:${pct(region.h, daf.h)};${band}"></div>`)
  }
  for (const word of daf.words) {
    const family = familyOf(daf.faces, word.f)
    const weight = word.wt ?? 400
    const cls = `w w-${TIERS[word.k ?? 0] ?? 'gemara'}${word.r && word.r !== 'body' ? ` w-${word.r}` : ''}`
    // Literal values (the block's scale is fixed; the host's transform zooms): what words.css computes from
    // --font-height / --ascent / --scale-x, baked in, so inserting a page resolves no var()/calc() per word.
    const fontPx = round3(word.s * PT_TO_PX)
    const lift = round3(word.s * baselineOffsetOf(doc, family) * PT_TO_PX)
    const squeeze = round3(scaleXFor(doc, word.t, family, weight, word.cw, word.s))
    const style = `left:${pct(word.x, daf.w)};top:${pct(word.y, daf.h)};font-family:${family.replace(/"/g, "'")};font-size:${fontPx}px;transform:translateY(-${lift}px) scaleX(${squeeze})${weight !== 400 ? `;font-weight:${weight}` : ''}`
    const data = `${word.k != null ? ` data-k="${word.k}"` : ''}${word.i != null ? ` data-i="${word.i}"` : ''}`
    parts.push(`<span class="${cls}" dir="rtl" style="${style}"${data}>${escapeHtml(word.t)}<i class="wsp"> </i></span>`)
  }
  return `<div class="daf-block" data-daf-page="${page}" style="position:relative;width:${daf.w * PT_TO_PX}px;height:${daf.h * PT_TO_PX}px;--total-scale-factor:${PT_TO_PX}"><div class="word-layer">${parts.join('')}</div></div>`
}

export interface DafSource {
  source: PagedDocumentSource
  index: DafIndex
  layoutStore: PagedLayoutStore
  /** The first gemara line (the book's line index) on a page, null when the page has none. */
  firstGemaraLine: (page: number) => Promise<number | null>
  /** A page's daf document (from the small cache; fetched when it was dropped). */
  dafOfPage: (page: number) => Promise<DafDocument>
  /** The page holding a gemara line of the book (the last page starting at or before it). */
  pageOfLine: (lineIndex: number) => Promise<number>
}

/** The masechet as a Pages view document: fixed pages, windowed (a daf's file is fetched only when its page is drawn). */
export async function openDafSource(folder: string): Promise<DafSource> {
  const index = await loadDafIndex(folder)
  await ensureDafFaces(document)
  const tw = (pt: number) => Math.round(pt * 20)
  const sections: PagedSection[] = index.dapim.map((d, i) => ({
    firstBlockIndex: i,
    textWidthTwips: tw(d.w), columnLeftTwips: tw(MARGIN_PT),
    topMarginTwips: tw(MARGIN_PT), bottomMarginTwips: tw(MARGIN_PT),
    pageWidthTwips: tw(d.w + 2 * MARGIN_PT), pageHeightTwips: tw(d.h + 2 * MARGIN_PT + 2),
    columnCount: 1, columnSpacingTwips: 0, hasColumnSeparator: false,
    start: 'NextPage', isRightToLeft: true, hasTitlePage: false, isColumnBalanceOff: true,
    headerDistanceTwips: 0, footerDistanceTwips: 0, pageNumberStart: i + 1,
  }))
  const source: PagedDocumentSource = {
    knownBlockCount: () => index.dapim.length,
    isIndexComplete: () => true,
    scan: async () => index.dapim.length,
    stylesheet: `${fontFaceCss()} ${dafWordsCss}
.daf-block{line-height:0;contain:strict;content-visibility:auto}
.daf-block .w[data-i]{cursor:pointer}
`,
    isRightToLeft: true,
    sections,
    anchors: [],
    weights: Int32Array.from(index.dapim, (d) => d.n),
    async renderBlocks(first, count) {
      const entries = index.dapim.slice(first, first + count)
      const docs = await Promise.all(entries.map((e) => cachedDaf(folder, e)))
      return docs.map((daf, j) => ({ index: first + j, html: dafBlockHtml(daf, first + j) }))
    },
  }

  const dafOfPage = (page: number) => cachedDaf(folder, index.dapim[page]!)
  const firstLines = new Map<number, number | null>()
  async function firstGemaraLine(page: number): Promise<number | null> {
    if (firstLines.has(page)) return firstLines.get(page)!
    const entry = index.dapim[page]
    if (!entry) return null
    const daf = await cachedDaf(folder, entry)
    let first: number | null = null
    for (const word of daf.words) if ((word.k ?? 0) === 0 && word.i != null && (first == null || word.i < first)) first = word.i
    firstLines.set(page, first)
    return first
  }

  /** Binary search on the pages' first gemara lines (they rise page by page); a page with none takes its neighbour's. */
  async function pageOfLine(lineIndex: number): Promise<number> {
    let lo = 0
    let hi = index.dapim.length - 1
    let found = 0
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      let probe = mid
      let first = await firstGemaraLine(probe)
      while (first == null && probe > lo) first = await firstGemaraLine(--probe)
      if (first == null || first <= lineIndex) { found = mid; lo = mid + 1 } else hi = probe - 1
    }
    // A line with no word on any daf (a TOC heading: the amud's own label) lies after one daf's last gemara line and
    // before the next daf's first: it belongs to the daf that follows.
    if (found + 1 < index.dapim.length) {
      const daf = await dafOfPage(found)
      let last = -1
      for (const word of daf.words) if ((word.k ?? 0) === 0 && word.i != null && word.i > last) last = word.i
      if (last >= 0 && lineIndex > last) return found + 1
    }
    return found
  }

  return {
    source, index, layoutStore: knownLayoutStore(sections), dafOfPage,
    firstGemaraLine, pageOfLine,
  }
}

/**
 * The page index is known before anything is drawn (one daf = one page, its size from index.json), so the paginator is
 * handed it finished: nothing is measured, and a daf's file is fetched only when its page is drawn.
 */
function knownLayoutStore(sections: PagedSection[]): PagedLayoutStore {
  const pages = new PagedPageList()
  for (const section of sections) {
    const geometry = pageGeometry(section)
    pages.push({ block: section.firstBlockIndex, offset: 0, y0: 0 }, geometry, geometry.bodyHeight, [])
  }
  const snapshot: PagedLayoutSnapshot = {
    regions: [{ kind: 'run', run: { pages, next: null } }],
    weightPerPage: 1, measuredWeight: sections.length, measuredPages: sections.length,
  }
  const bytes = encodePagedLayout(snapshot)
  return { load: async () => bytes, save: async () => {} }
}

