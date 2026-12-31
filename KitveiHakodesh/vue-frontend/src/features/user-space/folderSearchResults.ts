/**
 * The computer-folder search's results as the page holds them - the library search's model: the page keeps the
 * hits as PACKED CHUNKS (columns of numbers, and the texts of the chunk as one UTF-8 byte block; MessagePack on the wire)
 * exactly as the service streamed them, and only the chunks the rows on screen (and the next ones) touch are turned into
 * strings. A hit costs a few numbers and its text bytes until its rows are shown; the same chunks are stored in the IndexedDB
 * result cache (folderSearchCacheStore) and restored with the tab.
 */
import { folderIndexHitPlaces } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'
import type { FullTextSearchResult } from '@/features/full-text-search/fullTextSearchTypes'

const NO_POSITIONS: number[] = []

/** A chunk as the service sends it (MessagePack): int arrays as number[], byte arrays as Uint8Array. */
export interface FolderSearchWireChunk {
  count: number
  paths: string[]
  pathOfHit: number[]
  blocks: number[]
  flags: Uint8Array
  textEnds: number[]
  markEnds: number[]
  marks: number[]
  text: Uint8Array
  /** Indexed folder search only (empty otherwise): per hit the note's index (-1 = body / PDF page), the engine's snippet score
   *  (smaller = closer) and word distance. Flag bit 2 = a PDF page (`blocks` holds the 1-based page number). */
  noteIndexes?: number[]
  scores?: number[]
  wordDistances?: number[]
  /** Indexed folder search only: per hit the engine's BM25 relevance over every index searched together (bigger = better;
   *  NaN = none). Float32 on the wire. */
  relevances?: number[] | Float32Array
  /** Indexed folder search only: per hit the engine line id as two 32-bit halves (ids pass a JS number's exact range). */
  lineIdHighs?: number[]
  lineIdLows?: number[]
  /** Every hit is pending: only paths, pathOfHit, relevances and the line ids are sent (the rest is filled here). */
  allPending?: boolean
  /** Indexed folder search, snippets only: per hit a PDF hit's place on its page as a fraction of the page's text (NaN = none). */
  pdfCenters?: number[] | Float32Array
}


/** Where the snippets of an indexed search's pending hits are asked for (Core UserSpaceFolderIndexSnippetsRequest). */
export interface FolderSnippetSource {
  /** The live search's id; a stale one (a restored tab) makes the service search again and answer with the new id. */
  searchId: number
  options: { query: string; maxWordDistance?: number; requireOrdered?: boolean; contextWords?: number }
  folders: string[]
}

/** Asks the service for the snippets of hits (their place in their search's order and their line ids); the answer is one wire chunk
 *  with the hits in the order asked, and the id the service now knows the search by. */
export type FolderSnippetLoader = (source: FolderSnippetSource, hitIndexes: number[], lineIdHighs: number[], lineIdLows: number[])
  => Promise<{ searchId: number; chunk: FolderSearchWireChunk }>

/** A chunk as the page stores it: typed arrays (IndexedDB copies them as raw bytes). Same shape as Core UserSpaceFolderTextSearchChunk. */
export interface FolderSearchChunk {
  count: number
  /** The files of the chunk's hits, each once. */
  paths: string[]
  /** Per hit: the index in `paths` of its file. */
  pathOfHit: Int32Array
  /** Per hit: the block the document opens at (a note's: the block that refers to it). */
  blocks: Int32Array
  /** Per hit: bit 0 = footnote / endnote, bit 1 = endnote, bit 2 = a PDF page (indexed search; `blocks` holds the 1-based page). */
  flags: Uint8Array
  /** Per hit: where its region ends in the decoded text (UTF-16 units); a region is the note label, U+0001, then the text. */
  textEnds: Int32Array
  /** Per hit: where its marks end in `marks` - (start, length) pairs into the hit's text. */
  markEnds: Int32Array
  marks: Int32Array
  /** The regions, UTF-8, concatenated. */
  text: Uint8Array
  /** Per hit: the engine's relevance (indexed search; bigger = better, NaN = none). Absent / empty in the no-index search's
   *  chunks and in caches stored before it existed. */
  relevances?: Float32Array
  /** Indexed search: per hit its line id halves (its snippet is asked for with them while pending, `FLAG_PENDING`). */
  lineIdHighs?: Int32Array
  lineIdLows?: Int32Array
  /** Indexed search: the search the chunk's hits came from, and the place of its first hit in that search's order. */
  snippetSource?: FolderSnippetSource
  hitBase?: number
  /** Per hit its place in that order, when the chunk's hits do not follow each other in it (instead of `hitBase`). */
  hitIndexes?: Int32Array
  /** A catalog folder's hits (`FLAG_BOOK`): per hit its line and book ids, as the library search gives them (a note's are virtual). */
  lineIds?: Float64Array
  bookIds?: Float64Array
  /** The place of the chunk's folder in the search: "best match" sorts inside a folder, the folders keep their order. */
  group?: number
}

/** The rows' order: as the hits arrived (the default), or best match first inside each folder (by `relevances`; hits without one after, as they arrived). */
export type FolderSearchOrder = 'arrival' | 'relevance'

export const FLAG_NOTE = 1
export const FLAG_ENDNOTE = 2
export const FLAG_PDF_PAGE = 4
/** An indexed-search hit sent with its file and relevance only: its text, place and note come when its row is shown (`loadSnippets`). */
export const FLAG_PENDING = 8
/** An indexed-search hit whose file changed (or was deleted) since the search: it has no text, its row says so. */
export const FLAG_FILE_CHANGED = 16
/** A line of a catalog book (`lineIds`, `bookIds`): its row is the library search's (`bookHitOf`). */
export const FLAG_BOOK = 32
const LABEL_SEPARATOR = '\u0001'

export function chunkFromWire(wire: FolderSearchWireChunk): FolderSearchChunk {
  if (wire.allPending) {
    // an indexed search's lean chunk: no text yet, every hit pending (its block, note and text come with its snippet)
    const count = wire.count
    return {
      count,
      paths: wire.paths,
      pathOfHit: Int32Array.from(wire.pathOfHit),
      blocks: new Int32Array(count).fill(-1),
      flags: new Uint8Array(count).fill(FLAG_PENDING),
      textEnds: new Int32Array(count),
      markEnds: new Int32Array(count),
      marks: new Int32Array(0),
      text: new Uint8Array(0),
      relevances: Float32Array.from(wire.relevances ?? []),
      lineIdHighs: Int32Array.from(wire.lineIdHighs ?? []),
      lineIdLows: Int32Array.from(wire.lineIdLows ?? []),
    }
  }
  return {
    count: wire.count,
    paths: wire.paths,
    pathOfHit: Int32Array.from(wire.pathOfHit),
    blocks: Int32Array.from(wire.blocks),
    flags: Uint8Array.from(wire.flags),
    textEnds: Int32Array.from(wire.textEnds),
    markEnds: Int32Array.from(wire.markEnds),
    marks: Int32Array.from(wire.marks),
    // a copy: the decoder hands out a view into the whole reply, which the cache (structured clone) and memory would keep alive
    text: wire.text.slice(),
    ...(wire.relevances?.length ? { relevances: Float32Array.from(wire.relevances) } : {}),
    ...(wire.lineIdHighs?.length ? { lineIdHighs: Int32Array.from(wire.lineIdHighs), lineIdLows: Int32Array.from(wire.lineIdLows ?? []) } : {}),
  }
}

/** Snippets as the service answered them: hit k of `chunk` is the global row `rows[k]` (-1 = left out). The cache keeps the shown rows' so. */
export interface FolderSnippetAnswer {
  rows: Int32Array
  chunk: FolderSearchChunk
  /** Per hit: see FolderSearchWireChunk.pdfCenters (empty = none). */
  pdfCenters: Float32Array
}

/** A pending hit's snippet once read: what its chunk would have held. */
interface LoadedHit {
  label: string
  text: string
  marks: Int32Array
  block: number
  flags: number
  /** A PDF hit's place on its page (fraction of the page's text); NaN = none. */
  pdfCenter: number
}

const utf8 = new TextDecoder()

/** Chunks whose text is held as strings at once (about the window and the chunks warmed beside it). */
const DECODED_CHUNKS = 24

/**
 * The hits in found order. Rows are addressed by their VISIBLE index: with a scope (the filter panel's checked files)
 * only the hits of files inside it are rows; `globalRow` maps a visible row to its place in the chunks.
 */
export class FolderSearchResults {
  readonly chunks: FolderSearchChunk[] = []
  /** `starts[i]` = the global row of chunk i's first hit; one more entry than chunks (the total). */
  private starts: number[] = [0]
  /** Decoded chunk texts by chunk index, oldest first. */
  private decoded = new Map<number, string>()

  private inScope: ((path: string) => boolean) | null = null
  private scopeOfPath = new Map<string, boolean>()
  /**
   * A file read again (it changed, or a stopped search continued over it) has its OLD hits left where they are in the chunks:
   * `supersededFrom` says from which chunk on a file's hits are current. Older chunks' hits of it are not rows.
   */
  private supersededFrom = new Map<string, number>()
  /** The files seen so far in the running pass (see `beginPass`); null outside one. */
  private freshPaths: Set<string> | null = null
  /** Rows are out of date until `flush()` (a chunk superseded older hits). */
  private dirty = false
  /** The chunks do not stand in the order of their folders (`group`): the rows do. */
  private isOutOfOrder = false
  /** Visible row -> global row; null while every hit is a row (no scope, nothing superseded). */
  private rowMap: number[] | null = null

  /** Every file with live hits, and the hits of each. */
  private hitsOfFile = new Map<string, number>()
  /** 'relevance': `rowMap` is sorted best match first when rebuilt (`applyOrder`); hits arriving after it are appended below. */
  private order: FolderSearchOrder = 'arrival'
  /** Rows were appended since the last sort (a stream adds below the sorted rows; `applyOrder` sorts them in). */
  private unsorted = false
  private shownFilePaths = new Set<string>()
  private shownHits = 0
  /** Pending hits whose snippets came, by global row. */
  private loaded = new Map<number, LoadedHit>()
  /** Pending PDF hits' pages (global row -> 1-based page), read without their text for the page strips (`loadPdfPlaces`). */
  private pdfPages = new Map<number, number>()
  /** Their matched word positions (the index's word numbering of the page's text): the strip boxes those exact words. */
  private pdfPositions = new Map<number, number[]>()
  private pdfPagesLoading = new Set<number>()
  /** Pending hits asked for and not answered yet, by global row. */
  private loading = new Map<number, Promise<void>>()
  /** The catalog hits shown so far, as the library search's rows take them, by global row. */
  private bookHits = new Map<number, FullTextSearchResult>()
  /** Hears each of them when it is made (set by the page: it ties them to the search their rows are marked with). */
  onBookHit: ((hit: FullTextSearchResult) => void) | null = null
  /** Reads pending hits' snippets (set by the page; none = pending rows stay without text). */
  snippetLoader: FolderSnippetLoader | null = null
  /** Hears every answer (set by the page: it keeps them with the stored search). */
  onSnippets: ((answer: FolderSnippetAnswer) => void) | null = null

  /** Tells a DT search hit's page and word positions (its search does not know them): set by the page. */
  pageLoader: ((path: string, signal: AbortSignal) => Promise<{ page: number; positions: number[] }>) | null = null
  /** The rows (global) whose pages are asked for, one at a time as hbsearch answers: the clicked ones first, then those on screen. */
  private pagesAsked: { global: number; done: (isStillThere: boolean) => void }[] = []
  private pagesWanted: number[] = []
  /** The last ask of these failed: shown without a page until they are asked for again. */
  private pagesFailed = new Set<number>()
  private askingPages = false
  private pageAbort: AbortController | null = null
  private onPage: ((global: number) => void) | null = null

  /** Hits held, scope or not. */
  get totalHits(): number { return this.starts[this.starts.length - 1]! }
  /** Rows shown: the live hits inside the scope. */
  get rowCount(): number { return this.rowMap ? this.rowMap.length : this.totalHits }
  /** Every file with live hits and how many, scope or not. */
  get hitsPerFile(): ReadonlyMap<string, number> { return this.hitsOfFile }
  allPaths(): string[] { return [...this.hitsOfFile.keys()] }
  /** The files inside the scope that have hits. */
  get shownFiles(): Set<string> { return this.shownFilePaths }
  get shownHitCount(): number { return this.shownHits }

  clear() {
    this.chunks.length = 0
    this.starts = [0]
    this.decoded.clear()
    this.loaded.clear()
    this.bookHits.clear()
    this.loading.clear()
    this.pdfPages.clear()
    this.pdfPositions.clear()
    this.pdfPagesLoading.clear()
    this.stopPages()
    this.pagesFailed.clear()
    this.sources.clear()
    this.snippetGeneration++
    this.scopeOfPath.clear()
    this.supersededFrom.clear()
    this.freshPaths = null
    this.dirty = false
    this.isOutOfOrder = false
    this.rowMap = this.inScope || this.order === 'relevance' ? [] : null
    this.unsorted = false
    this.hitsOfFile.clear()
    this.shownFilePaths.clear()
    this.shownHits = 0
  }

  /** A chunk of the stream (or of a restored cache) joins the hits. Call `flush()` after a batch of them. */
  append(chunk: FolderSearchChunk) {
    if (chunk.snippetSource) chunk.snippetSource = this.sharedSource(chunk.snippetSource)
    const index = this.chunks.length
    // a file met for the first time in a pass: what the earlier chunks hold of it is replaced by what this pass finds
    if (this.freshPaths) {
      for (const path of chunk.paths) {
        if (this.freshPaths.has(path)) continue
        this.freshPaths.add(path)
        if (this.hitsOfFile.has(path)) this.markSuperseded(path, index)
      }
    }
    // a folder's hits after those of a folder below it (its changed files read again): the rows are put in the folders' order
    if ((chunk.group ?? 0) < (this.chunks.at(-1)?.group ?? 0)) this.dirty = this.isOutOfOrder = true
    const first = this.totalHits
    this.chunks.push(chunk)
    this.starts.push(first + chunk.count)
    if (this.dirty) return
    for (let k = 0; k < chunk.count; k++) {
      const path = chunk.paths[chunk.pathOfHit[k]!]!
      this.hitsOfFile.set(path, (this.hitsOfFile.get(path) ?? 0) + 1)
      if (this.inScopeAndLive(path, index)) {
        this.rowMap?.push(first + k)
        this.shownFilePaths.add(path)
        this.shownHits++
        if (this.order === 'relevance') this.unsorted = true
      }
    }
  }

  get rowOrder(): FolderSearchOrder { return this.order }

  /** Picks the rows' order; the rows are rebuilt in it now. */
  setOrder(order: FolderSearchOrder) {
    if (order === this.order) return
    this.order = order
    this.rebuildRows()
  }

  /** Sorts the rows appended since the last sort into place (best-match order; the stream ended). False when nothing moved. */
  applyOrder(): boolean {
    if (this.order !== 'relevance' || (!this.unsorted && !this.dirty)) return false
    this.rebuildRows()
    return true
  }

  /** Starts a pass over files read again: the first chunk that brings a file replaces the hits held of it. */
  beginPass() {
    this.freshPaths = new Set()
  }

  /** The pass ended; of the files it was meant to read, those that brought no hit have none now (their old hits go). */
  endPass(expected: Iterable<string> = []) {
    const seen = this.freshPaths
    this.freshPaths = null
    if (!seen) return
    this.flush()
    for (const path of expected) if (!seen.has(path) && this.hitsOfFile.has(path)) this.markSuperseded(path, this.chunks.length)
  }

  /** The hits held of these files are out of date (the files changed or are gone): they stop being rows; hits that arrive later count. */
  supersede(paths: Iterable<string>) {
    this.flush()
    for (const path of paths) if (this.hitsOfFile.has(path)) this.markSuperseded(path, this.chunks.length)
  }

  private markSuperseded(path: string, fromChunk: number) {
    this.supersededFrom.set(path, fromChunk)
    this.revision++
    this.dirty = true
  }

  private revision = 0
  /** Changes whenever a file's hits are superseded (a tab attached to this search hears of it then). */
  get supersedeRevision(): number { return this.revision }

  /** The files read again and from which chunk their hits are current (stored with the results, restored with them). */
  supersededState(): { paths: string[]; from: number[] } {
    return { paths: [...this.supersededFrom.keys()], from: [...this.supersededFrom.values()] }
  }
  restoreSuperseded(state: { paths: string[]; from: number[] } | undefined) {
    this.supersededFrom.clear()
    if (state) state.paths.forEach((path, i) => this.supersededFrom.set(path, state.from[i]!))
    this.dirty = true
  }

  /** Brings the rows up to date after chunks superseded older hits. */
  flush() {
    if (this.dirty) this.rebuildRows()
  }

  /** The filter's scope changed: the rows are the hits of the files inside it (null = all). */
  setScope(inScope: ((path: string) => boolean) | null) {
    this.inScope = inScope
    this.scopeOfPath.clear()
    this.rebuildRows()
  }

  private rebuildRows() {
    this.dirty = false
    this.hitsOfFile.clear()
    this.shownFilePaths.clear()
    this.shownHits = 0
    const sorted = this.order === 'relevance'
    this.unsorted = false
    this.rowMap = this.inScope || this.supersededFrom.size > 0 || sorted || this.isOutOfOrder ? [] : null
    /** Per row pushed (sorted order only): its relevance, NaN = none, and its folder's place. */
    const relevance: number[] = []
    const groups: number[] = []
    const inOrder = [...this.chunks.keys()]
    if (this.isOutOfOrder) inOrder.sort((a, b) => (this.chunks[a]!.group ?? 0) - (this.chunks[b]!.group ?? 0) || a - b)
    for (const c of inOrder) {
      const chunk = this.chunks[c]!
      const first = this.starts[c]!
      for (let k = 0; k < chunk.count; k++) {
        const path = chunk.paths[chunk.pathOfHit[k]!]!
        if (!this.isLive(path, c)) continue
        this.hitsOfFile.set(path, (this.hitsOfFile.get(path) ?? 0) + 1)
        if (!this.visible(path)) continue
        this.rowMap?.push(first + k)
        if (sorted) {
          relevance.push(chunk.relevances?.length ? chunk.relevances[k]! : NaN)
          groups.push(chunk.group ?? 0)
        }
        this.shownFilePaths.add(path)
        this.shownHits++
      }
    }
    if (sorted && this.rowMap) this.rowMap = sortByRelevance(this.rowMap, relevance, groups)
  }

  private isLive(path: string, chunk: number): boolean {
    return chunk >= (this.supersededFrom.get(path) ?? 0)
  }

  private inScopeAndLive(path: string, chunk: number): boolean {
    return this.isLive(path, chunk) && this.visible(path)
  }

  private visible(path: string): boolean {
    if (!this.inScope) return true
    let inside = this.scopeOfPath.get(path)
    if (inside === undefined) {
      inside = this.inScope(path)
      this.scopeOfPath.set(path, inside)
    }
    return inside
  }

  globalRow(row: number): number { return this.rowMap ? this.rowMap[row]! : row }

  /** The chunk holding a global row, and the hit's index in it. */
  private locate(global: number): { chunk: number; hit: number } {
    let lo = 0
    let hi = this.chunks.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.starts[mid]! <= global) lo = mid
      else hi = mid - 1
    }
    return { chunk: lo, hit: global - this.starts[lo]! }
  }

  pathOf(row: number): string {
    const { chunk, hit } = this.locate(this.globalRow(row))
    const c = this.chunks[chunk]!
    return c.paths[c.pathOfHit[hit]!]!
  }
  blockOf(row: number): number {
    const global = this.globalRow(row)
    const { chunk, hit } = this.locate(global)
    return this.loaded.get(global)?.block ?? (this.pdfPages.get(global) || this.chunks[chunk]!.blocks[hit]!)
  }
  private flagsOf(global: number): number {
    const { chunk, hit } = this.locate(global)
    return this.loaded.get(global)?.flags ?? this.chunks[chunk]!.flags[hit]!
  }
  isNote(row: number): boolean { return (this.flagsOf(this.globalRow(row)) & FLAG_NOTE) !== 0 }
  /** A PDF page hit of the indexed search: `blockOf` is the 1-based page. */
  isPdfPage(row: number): boolean { return (this.flagsOf(this.globalRow(row)) & FLAG_PDF_PAGE) !== 0 }
  isEndnote(row: number): boolean { return (this.flagsOf(this.globalRow(row)) & FLAG_ENDNOTE) !== 0 }
  /** A catalog book's hit, as the library search's own rows take it; null for a file's hit. */
  bookHitOf(row: number): FullTextSearchResult | null {
    const global = this.globalRow(row)
    const known = this.bookHits.get(global)
    if (known) return known
    const { chunk, hit } = this.locate(global)
    const c = this.chunks[chunk]!
    if (!c.lineIds || !c.bookIds) return null
    // no snippet yet: its line is marked when the row is shown
    const made: FullTextSearchResult = {
      lineId: c.lineIds[hit]!, bookId: c.bookIds[hit]!, score: 0, wordDistance: 0, indexPosition: 0,
      snippetStart: 0, snippetEnd: 0, snippetMarks: [], snippetFlags: 0, snippetContext: -1,
    }
    this.bookHits.set(global, made)
    this.onBookHit?.(made)
    return made
  }
  /** An indexed-search hit whose snippet has not come yet (`loadSnippets`). */
  isPending(row: number): boolean { return (this.flagsOf(this.globalRow(row)) & FLAG_PENDING) !== 0 }
  /** An indexed-search hit whose file changed since the search (known once its snippet was asked for): there is no text to show. */
  isFileChanged(row: number): boolean { return (this.flagsOf(this.globalRow(row)) & FLAG_FILE_CHANGED) !== 0 }

  /** The note's mark ("3", "*"), and the hit's text: decoded from its chunk when asked, kept while the chunk is among the latest few. */
  labelOf(row: number): string { return this.regionOf(row).label }
  textOf(row: number): string { return this.regionOf(row).text }
  /** The words a query language matched, as (start, length) pairs into `textOf(row)`; empty for a plain word. */
  marksOf(row: number): Int32Array {
    const global = this.globalRow(row)
    const done = this.loaded.get(global)
    if (done) return done.marks
    const { chunk, hit } = this.locate(global)
    const c = this.chunks[chunk]!
    return c.marks.subarray(hit > 0 ? c.markEnds[hit - 1]! : 0, c.markEnds[hit]!)
  }

  /** A hit of the indexed search (its file's TOC and blocks are served by the folder index); false = the no-index scan's. */
  isIndexed(row: number): boolean { return !!this.chunks[this.locate(this.globalRow(row)).chunk]!.snippetSource }
  /** A PDF hit's matched word positions (empty = none known: its strip finds the query's words). */
  pdfPositionsOf(row: number): number[] { return this.pdfPositions.get(this.globalRow(row)) ?? NO_POSITIONS }
  /** A pending PDF hit whose place the index could not give (its line is gone): it needs its snippet to show anything. */
  pdfPlaceMissing(row: number): boolean { return this.pdfPages.get(this.globalRow(row)) === 0 || this.pagesFailed.has(this.globalRow(row)) }
  /** A PDF hit's rough place on its page (a fraction of the page's text), once its snippet came; NaN = none. */
  pdfCenterOf(row: number): number { return this.loaded.get(this.globalRow(row))?.pdfCenter ?? NaN }
  /** The hit's marked words (its text at `marksOf`). */
  markedWordsOf(row: number): string[] {
    const text = this.textOf(row)
    const marks = this.marksOf(row)
    const words: string[] = []
    for (let i = 0; i + 1 < marks.length; i += 2) words.push(text.substr(marks[i]!, marks[i + 1]!))
    return words
  }

  private regionOf(row: number): { label: string; text: string } {
    const global = this.globalRow(row)
    const done = this.loaded.get(global)
    if (done) return done
    const { chunk, hit } = this.locate(global)
    const c = this.chunks[chunk]!
    const all = this.decode(chunk)
    const region = all.slice(hit > 0 ? c.textEnds[hit - 1]! : 0, c.textEnds[hit]!)
    const at = region.indexOf(LABEL_SEPARATOR)
    return at < 0 ? { label: '', text: region } : { label: region.slice(0, at), text: region.slice(at + 1) }
  }

  private decode(chunkIndex: number): string {
    let text = this.decoded.get(chunkIndex)
    if (text !== undefined) {
      // most recently used last
      this.decoded.delete(chunkIndex)
      this.decoded.set(chunkIndex, text)
      return text
    }
    text = utf8.decode(this.chunks[chunkIndex]!.text)
    this.decoded.set(chunkIndex, text)
    while (this.decoded.size > DECODED_CHUNKS) this.decoded.delete(this.decoded.keys().next().value as number)
    return text
  }

  /** A DT search's hit: its page is asked for apart (`wantPages`), and it has no text of its own. */
  isPageAskedApart(row: number): boolean {
    const { chunk, hit } = this.locate(this.globalRow(row))
    const c = this.chunks[chunk]!
    return (c.flags[hit]! & FLAG_PDF_PAGE) !== 0 && c.blocks[hit] === 0
  }

  /** Asks for the pages of the DT hits among `[start, end)` (the rows on screen), in place of the rows asked for before; `onPage` hears each. */
  wantPages(start: number, end: number, onPage: (global: number) => void) {
    this.onPage = onPage
    this.pagesWanted = []
    for (let row = start; row < Math.min(end, this.rowCount); row++) {
      const global = this.globalRow(row)
      if (!this.isPageAskedApart(row) || this.pdfPages.has(global)) continue
      this.pagesFailed.delete(global)
      this.pagesWanted.push(global)
    }
    void this.askPages()
  }

  /** The page of one DT hit (the row clicked), asked for before all others: 0 = it could not be read, null = the results are others now. */
  async loadPage(row: number): Promise<number | null> {
    const global = this.globalRow(row)
    if (!this.pdfPages.has(global)) {
      const isStillThere = await new Promise<boolean>((done) => {
        this.pagesAsked.push({ global, done })
        void this.askPages()
      })
      if (!isStillThere) return null
    }
    return this.pdfPages.get(global) ?? 0
  }

  /** Nothing waits for pages any more (other results, or the tab left): what is asked is withdrawn. */
  stopPages() {
    this.pagesWanted = []
    for (const ask of this.pagesAsked.splice(0)) ask.done(false)
    this.pageAbort?.abort()
  }

  private async askPages() {
    if (this.askingPages || !this.pageLoader) return
    this.askingPages = true
    try {
      while (true) {
        const clicked = this.pagesAsked.shift()
        const global = clicked?.global ?? this.pagesWanted.shift()
        if (global === undefined) return
        const generation = this.snippetGeneration
        const abort = (this.pageAbort = new AbortController())
        try {
          if (this.pdfPages.has(global)) continue
          const { chunk, hit } = this.locate(global)
          const c = this.chunks[chunk]!
          const { page, positions } = await this.pageLoader(c.paths[c.pathOfHit[hit]!]!, abort.signal)
          if (generation !== this.snippetGeneration || abort.signal.aborted) continue
          this.pdfPages.set(global, page)
          this.pagesFailed.delete(global)
          if (positions.length) this.pdfPositions.set(global, positions)
          this.onPage?.(global)
        } catch (e) {
          if (abort.signal.aborted) continue
          // shown without its page; asked again when the row is shown again or clicked
          logError('folder search: the page of a DT search hit', e)
          this.pagesFailed.add(global)
          this.onPage?.(global)
        } finally {
          clicked?.done(generation === this.snippetGeneration && !abort.signal.aborted)
        }
      }
    } finally {
      this.askingPages = false
    }
  }

  /**
   * Reads the places of the pending PDF hits among `[start, end)` that `pick` names (rows shown as page strips): each one's page
   * and matched word positions, FAST - the index's line sources and the asked lines' postings, no text (the strip boxes the words
   * at those positions as it is drawn). A hit the index has no place for is kept as page 0 (`pdfPlaceMissing`). False when
   * nothing was missing.
   */
  async loadPdfPlaces(start: number, end: number, pick: (row: number) => boolean): Promise<boolean> {
    end = Math.min(end, this.rowCount)
    const rows: number[] = []
    let source: FolderSnippetSource | undefined
    /** Rows of another folder's search are asked for after these. */
    let hasOthers = false
    const highs: number[] = []
    const lows: number[] = []
    for (let row = start; row < end; row++) {
      if (!pick(row)) continue
      const global = this.globalRow(row)
      if (this.loaded.has(global) || this.pdfPages.has(global) || this.pdfPagesLoading.has(global)) continue
      if (!(this.flagsOf(global) & FLAG_PENDING)) continue
      const { chunk, hit } = this.locate(global)
      const c = this.chunks[chunk]!
      source ??= c.snippetSource
      if (c.snippetSource !== source) { hasOthers = true; continue }
      rows.push(global)
      highs.push(c.lineIdHighs?.[hit] ?? 0)
      lows.push(c.lineIdLows?.[hit] ?? 0)
    }
    if (!rows.length) return false
    const generation = this.snippetGeneration
    for (const global of rows) this.pdfPagesLoading.add(global)
    try {
      const asked = performance.now()
      const { pages, positionEnds, positions } = await folderIndexHitPlaces({ searchId: source?.searchId ?? 0, lineIdHighs: highs, lineIdLows: lows })
      if (import.meta.env.DEV) console.debug(`[folder search] places of ${rows.length} PDF hits: ${Math.round(performance.now() - asked)} ms, ${positionEnds.filter((e, k) => e > (k > 0 ? positionEnds[k - 1]! : 0)).length} with positions`)
      if (generation !== this.snippetGeneration) return false
      rows.forEach((global, k) => {
        if ((pages[k] ?? -1) <= 0) { this.pdfPages.set(global, 0); return }
        this.pdfPages.set(global, pages[k]!)
        const run = positions.slice(k > 0 ? positionEnds[k - 1]! : 0, positionEnds[k]!)
        if (run.length) this.pdfPositions.set(global, run)
      })
      if (hasOthers) await this.loadPdfPlaces(start, end, pick)
      return true
    } finally {
      if (generation === this.snippetGeneration) for (const global of rows) this.pdfPagesLoading.delete(global)
    }
  }

  /**
   * Reads the snippets of the pending rows among `[start, end)` (the rows on screen, and a few ahead), one request per search they
   * came from; resolves when they are in. Rows already asked for are not asked again, nor rows `skip` names (rows shown as page
   * strips, which need no text). False when nothing was missing.
   */
  async loadSnippets(start: number, end: number, skip?: (row: number) => boolean): Promise<boolean> {
    const loader = this.snippetLoader
    end = Math.min(end, this.rowCount)
    if (!loader || end <= start) return false
    const waits: Promise<void>[] = []
    const asks = new Map<FolderSnippetSource, number[]>()
    for (let row = start; row < end; row++) {
      if (skip?.(row)) continue
      const global = this.globalRow(row)
      if (this.loaded.has(global)) continue
      const busy = this.loading.get(global)
      if (busy) { waits.push(busy); continue }
      const c = this.chunks[this.locate(global).chunk]!
      if (!c.snippetSource || !(this.flagsOf(global) & FLAG_PENDING)) continue
      let rows = asks.get(c.snippetSource)
      if (!rows) asks.set(c.snippetSource, (rows = []))
      rows.push(global)
    }
    for (const [source, rows] of asks) {
      const job = this.ask(loader, source, rows)
      for (const global of rows) this.loading.set(global, job)
      waits.push(job)
    }
    if (!waits.length) return false
    await Promise.all(waits)
    return true
  }

  /** One source object per search (a restored cache holds a copy per chunk): a new id the service answers serves them all. */
  private sources = new Map<string, FolderSnippetSource>()
  /** Bumped by `clear`: an answer asked for before it belongs to rows that are gone. */
  private snippetGeneration = 0
  private sharedSource(source: FolderSnippetSource): FolderSnippetSource {
    const key = JSON.stringify([source.options, source.folders])
    const known = this.sources.get(key)
    if (known) return known
    this.sources.set(key, source)
    return source
  }

  private async ask(loader: FolderSnippetLoader, source: FolderSnippetSource, rows: number[]): Promise<void> {
    const hitIndexes: number[] = []
    const highs: number[] = []
    const lows: number[] = []
    for (const global of rows) {
      const { chunk, hit } = this.locate(global)
      const c = this.chunks[chunk]!
      hitIndexes.push(c.hitIndexes?.[hit] ?? (c.hitBase ?? 0) + hit)
      highs.push(c.lineIdHighs?.[hit] ?? 0)
      lows.push(c.lineIdLows?.[hit] ?? 0)
    }
    const generation = this.snippetGeneration
    try {
      const asked = performance.now()
      const answer = await loader(source, hitIndexes, highs, lows)
      if (import.meta.env.DEV) console.debug(`[folder search] snippets of ${rows.length} hits: ${Math.round(performance.now() - asked)} ms`)
      if (generation !== this.snippetGeneration) return
      // every chunk of the search shares the source: the id the service now knows (a restored search) serves the next rows
      source.searchId = answer.searchId
      const got = chunkFromWire(answer.chunk)
      // no answer for them (the service could not read them now): they stay pending and are asked again when shown
      if (got.count < rows.length) return
      const answered: FolderSnippetAnswer = { rows: Int32Array.from(rows), chunk: got, pdfCenters: Float32Array.from(answer.chunk.pdfCenters ?? []) }
      this.addSnippets(answered)
      // a row without its text (its file changed, or could not be read just now) is not kept: a restored tab asks for it again
      this.onSnippets?.({ ...answered, rows: answered.rows.map((global) => (this.loaded.get(global)!.text ? global : -1)) })
    } finally {
      if (generation === this.snippetGeneration) for (const global of rows) this.loading.delete(global)
    }
  }

  /** The snippets of rows, just answered or kept with a stored search: the rows have their text, no one is asked for it. */
  addSnippets({ rows, chunk, pdfCenters }: FolderSnippetAnswer) {
    const text = utf8.decode(chunk.text)
    for (let k = 0; k < rows.length; k++) {
      if (rows[k]! < 0) continue
      const region = text.slice(k > 0 ? chunk.textEnds[k - 1]! : 0, chunk.textEnds[k]!)
      const at = region.indexOf(LABEL_SEPARATOR)
      this.loaded.set(rows[k]!, {
        pdfCenter: pdfCenters[k] ?? NaN,
        label: at < 0 ? '' : region.slice(0, at),
        text: at < 0 ? region : region.slice(at + 1),
        marks: chunk.marks.slice(k > 0 ? chunk.markEnds[k - 1]! : 0, chunk.markEnds[k]!),
        block: chunk.blocks[k]!,
        flags: chunk.flags[k]!,
      })
    }
  }

  /**
   * Decodes the chunks the rows `[start, end)` touch, now - so the rows mount with their text - and, in the direction the
   * reader scrolls, the chunks after them, so the next window finds them ready (`ahead` chunks; 0 = none).
   */
  prepare(start: number, end: number, ahead = 0, direction: 1 | -1 = 1) {
    if (this.chunks.length === 0 || end <= start) return
    end = Math.min(end, this.rowCount)
    if (end <= start) return
    if (this.order === 'relevance') {
      // sorted rows come from any chunks: decode just those of the window's rows (no read-ahead - the next rows' chunks are unknown)
      for (let row = start; row < end; row++) this.decode(this.locate(this.globalRow(row)).chunk)
      return
    }
    const first = this.locate(this.globalRow(start)).chunk
    const last = this.locate(this.globalRow(end - 1)).chunk
    for (let c = first; c <= last; c++) this.decode(c)
    for (let i = 1; i <= ahead; i++) {
      const next = direction > 0 ? last + i : first - i
      if (next >= 0 && next < this.chunks.length) this.decode(next)
    }
  }
}

/** The rows best match first (highest relevance) inside each folder (`groups`); rows without one (NaN) after, in their order. Sorts an index array only. */
function sortByRelevance(rows: number[], relevance: number[], groups: number[]): number[] {
  const order = new Int32Array(rows.length)
  for (let i = 0; i < order.length; i++) order[i] = i
  const key = Float32Array.from(relevance, (r) => (Number.isNaN(r) ? -Infinity : r))
  order.sort((a, b) => (groups[a]! - groups[b]!) || (key[b]! - key[a]!) || (a - b))
  const sorted = new Array<number>(rows.length)
  for (let i = 0; i < order.length; i++) sorted[i] = rows[order[i]!]!
  return sorted
}
