/**
 * The computer-folder search's results as the page holds them - the library search's model: the page keeps the
 * hits as PACKED CHUNKS (columns of numbers, and the texts of the chunk as one UTF-8 byte block; MessagePack on the wire)
 * exactly as the service streamed them, and only the chunks the rows on screen (and the next ones) touch are turned into
 * strings. A hit costs a few numbers and its text bytes until its rows are shown; the same chunks are stored in the IndexedDB
 * result cache (folderSearchCacheStore) and restored with the tab.
 */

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
}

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
}

/** The rows' order: as the hits arrived (the default), or best match first (by `relevances`; hits without one after, as they arrived). */
export type FolderSearchOrder = 'arrival' | 'relevance'

export const FLAG_NOTE = 1
export const FLAG_ENDNOTE = 2
export const FLAG_PDF_PAGE = 4
const LABEL_SEPARATOR = '\u0001'

export function chunkFromWire(wire: FolderSearchWireChunk): FolderSearchChunk {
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
  }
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

  /** Hits held, scope or not. */
  get totalHits(): number { return this.starts[this.starts.length - 1]! }
  /** Rows shown: the live hits inside the scope. */
  get rowCount(): number { return this.rowMap ? this.rowMap.length : this.totalHits }
  /** Files with live hits, scope or not. */
  get fileCount(): number { return this.hitsOfFile.size }
  allPaths(): string[] { return [...this.hitsOfFile.keys()] }
  /** The files inside the scope that have hits. */
  get shownFiles(): Set<string> { return this.shownFilePaths }
  get shownHitCount(): number { return this.shownHits }

  clear() {
    this.chunks.length = 0
    this.starts = [0]
    this.decoded.clear()
    this.scopeOfPath.clear()
    this.supersededFrom.clear()
    this.freshPaths = null
    this.dirty = false
    this.rowMap = this.inScope || this.order === 'relevance' ? [] : null
    this.unsorted = false
    this.hitsOfFile.clear()
    this.shownFilePaths.clear()
    this.shownHits = 0
  }

  /** A chunk of the stream (or of a restored cache) joins the hits. Call `flush()` after a batch of them. */
  append(chunk: FolderSearchChunk) {
    const index = this.chunks.length
    // a file met for the first time in a pass: what the earlier chunks hold of it is replaced by what this pass finds
    if (this.freshPaths) {
      for (const path of chunk.paths) {
        if (this.freshPaths.has(path)) continue
        this.freshPaths.add(path)
        if (this.hitsOfFile.has(path)) this.markSuperseded(path, index)
      }
    }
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
    this.rowMap = this.inScope || this.supersededFrom.size > 0 || sorted ? [] : null
    /** Per row pushed (sorted order only): its relevance, NaN = none. */
    const relevance: number[] = []
    for (let c = 0; c < this.chunks.length; c++) {
      const chunk = this.chunks[c]!
      const first = this.starts[c]!
      for (let k = 0; k < chunk.count; k++) {
        const path = chunk.paths[chunk.pathOfHit[k]!]!
        if (!this.isLive(path, c)) continue
        this.hitsOfFile.set(path, (this.hitsOfFile.get(path) ?? 0) + 1)
        if (!this.visible(path)) continue
        this.rowMap?.push(first + k)
        if (sorted) relevance.push(chunk.relevances?.length ? chunk.relevances[k]! : NaN)
        this.shownFilePaths.add(path)
        this.shownHits++
      }
    }
    if (sorted && this.rowMap) this.rowMap = sortByRelevance(this.rowMap, relevance)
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
    const { chunk, hit } = this.locate(this.globalRow(row))
    return this.chunks[chunk]!.blocks[hit]!
  }
  isNote(row: number): boolean {
    const { chunk, hit } = this.locate(this.globalRow(row))
    return (this.chunks[chunk]!.flags[hit]! & FLAG_NOTE) !== 0
  }
  /** A PDF page hit of the indexed search: `blockOf` is the 1-based page. */
  isPdfPage(row: number): boolean {
    const { chunk, hit } = this.locate(this.globalRow(row))
    return (this.chunks[chunk]!.flags[hit]! & FLAG_PDF_PAGE) !== 0
  }
  isEndnote(row: number): boolean {
    const { chunk, hit } = this.locate(this.globalRow(row))
    return (this.chunks[chunk]!.flags[hit]! & FLAG_ENDNOTE) !== 0
  }

  /** The note's mark ("3", "*"), and the hit's text: decoded from its chunk when asked, kept while the chunk is among the latest few. */
  labelOf(row: number): string { return this.regionOf(row).label }
  textOf(row: number): string { return this.regionOf(row).text }
  /** The words a query language matched, as (start, length) pairs into `textOf(row)`; empty for a plain word. */
  marksOf(row: number): Int32Array {
    const { chunk, hit } = this.locate(this.globalRow(row))
    const c = this.chunks[chunk]!
    return c.marks.subarray(hit > 0 ? c.markEnds[hit - 1]! : 0, c.markEnds[hit]!)
  }

  private regionOf(row: number): { label: string; text: string } {
    const { chunk, hit } = this.locate(this.globalRow(row))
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

/** The rows best match first (highest relevance); rows without one (NaN) after, in their order. Sorts an index array only. */
function sortByRelevance(rows: number[], relevance: number[]): number[] {
  const order = new Int32Array(rows.length)
  for (let i = 0; i < order.length; i++) order[i] = i
  const key = Float32Array.from(relevance, (r) => (Number.isNaN(r) ? -Infinity : r))
  order.sort((a, b) => (key[b]! - key[a]!) || (a - b))
  const sorted = new Array<number>(rows.length)
  for (let i = 0; i < order.length; i++) sorted[i] = rows[order[i]!]!
  return sorted
}
