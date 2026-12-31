import type { BookCategoryChain, BookSelectionRule } from '@/webview-host/seforimApi'
import { serviceStream } from '@/webview-host/serviceClient'
import { createBookFlagStamper } from '@/features/full-text-search/fullTextSearchBookFlags'
import { relevanceKeyOf, sortBitsFactory, typedWordsOf } from '@/features/full-text-search/fullTextSearchRelevance'
import type { FullTextSearchResult } from '@/features/full-text-search/fullTextSearchTypes'
import { sourceBookOf } from '@/features/full-text-search/noteIds'
import { bookIdOfPath, catalogBookPath, catalogFolderPath, categoryIdOfPath } from './catalogPaths'
import { FLAG_BOOK, type FolderSearchChunk } from './folderSearchResults'
import { isSameOrUnder, scopeIncludes } from './folderSearchScope'

/**
 * A catalog folder of UserSpace searched by its text: the library's own full-text index (`ftsSearchStream`), looking only in the
 * folder's books. The hits become chunks of the folder search's results, in the index's book order; a hit is its line and book ids,
 * and its row's text is read and marked when it is shown (fullTextSearchSnippets, with the search's saved matcher).
 */

interface StreamFrame {
  ready: boolean
  results?: FullTextSearchResult[]
  newTerms?: string[]
  indexStamp?: string | null
  matcher?: Uint8Array | null
  restarted?: boolean
  stopped?: boolean
  superseded?: boolean
  bookFlags?: number[]
  bookChains?: BookCategoryChain[] | null
  unreadableRowCount?: number
  done: boolean
  error?: string
}

export interface CatalogSearchAsk {
  /** One catalog folder, or any number of catalog books. */
  paths: string[]
  /** Catalog paths left out. */
  skipped: string[]
  query: string
  maxWordDistance: number
  requireOrdered: boolean
  contextWords: number
  /** Nobody asked for it now: it waits for a running library search instead of ending it. */
  byItself: boolean
}

export interface CatalogSearchEnd {
  /** 'notReady': the library's index is not built; 'restarted': it was replaced meanwhile, the hits given are of the old one. */
  state: 'done' | 'notReady' | 'restarted'
  /** What the index was (`ftsIndexStamp`). */
  stamp: string
  unreadable: number
}

/** The books to search, as the library search's filter says it. */
export function catalogSelection(paths: readonly string[], skipped: readonly string[]): { selection?: BookSelectionRule[]; atBookIds?: number[] } {
  const books = paths.flatMap((path) => bookIdOfPath(path) ?? [])
  if (books.length) {
    return { atBookIds: paths.filter((path) => scopeIncludes({ folders: [path], skipped: [...skipped] }, path)).flatMap((path) => bookIdOfPath(path) ?? []) }
  }
  const folder = paths[0]!
  const category = categoryIdOfPath(folder)
  const rules: BookSelectionRule[] = category === null ? [] : [{ categoryId: -1, checked: false }, { categoryId: category, checked: true }]
  for (const path of skipped) {
    if (!isSameOrUnder(path, folder)) continue
    const bookId = bookIdOfPath(path)
    rules.push(bookId === null ? { categoryId: categoryIdOfPath(path), checked: false } : { bookId, checked: false })
  }
  return rules.length ? { selection: rules } : {}
}

export async function searchCatalogFolder(
  ask: CatalogSearchAsk,
  signal: AbortSignal,
  on: { matcher: (matcher: Uint8Array) => void; chunk: (chunk: FolderSearchChunk) => Promise<void> },
): Promise<CatalogSearchEnd> {
  const selection = catalogSelection(ask.paths, ask.skipped)
  const pathOfBook = new Map<number, string>()
  for (const path of ask.paths) {
    const bookId = bookIdOfPath(path)
    if (bookId !== null) pathOfBook.set(bookId, path)
  }
  /** Where a book whose place is not known (Core could not read it) is listed: in the searched folder itself. */
  const pathOf = (bookId: number): string => pathOfBook.get(bookId) ?? catalogBookPath(ask.paths[0]!, bookId)
  let stamp = ''
  /** The index position of the last hit given: a search that was ended by another one goes on after it. */
  let after = 0
  let byItself = ask.byItself
  for (;;) {
    const terms: string[] = []
    const sortBitsOf = sortBitsFactory(typedWordsOf(ask.query), (id) => terms[id])
    const flags = createBookFlagStamper()
    /** Hits whose books' flags and places have not come yet (a follow-up frame brings them). */
    const waiting: FullTextSearchResult[][] = []
    const give = async (all: boolean) => {
      while (waiting.length && (all || flags.settled(waiting[0]!))) {
        const hits = waiting.shift()!
        await on.chunk(chunkOf(hits, pathOf))
        after = hits[hits.length - 1]!.indexPosition
      }
    }
    let isCutShort = false
    for await (const frame of serviceStream<StreamFrame>('ftsSearchStream', {
      query: ask.query.trim().toLowerCase(),
      maxWordDistance: ask.maxWordDistance,
      requireOrdered: ask.requireOrdered,
      contextWords: ask.contextWords,
      ...(after ? { resumeAfterPosition: after, indexStamp: stamp } : {}),
      ...(byItself ? { afterOthers: true } : {}),
      ...selection,
    }, signal)) {
      if (frame.ready === false) return { state: 'notReady', stamp: '', unreadable: 0 }
      if (frame.restarted) return { state: 'restarted', stamp: '', unreadable: 0 }
      if (frame.indexStamp) stamp = frame.indexStamp
      if (frame.matcher) on.matcher(frame.matcher.slice())   // a copy: the frame's bytes are a view into all of it
      if (frame.newTerms) terms.push(...frame.newTerms)
      if (frame.bookFlags?.length) flags.apply(frame.bookFlags)
      for (const { bookId, categoryIds } of frame.bookChains ?? []) {
        const path = categoryIds.length ? catalogBookPath(catalogFolderPath(categoryIds), bookId) : ''
        if (path && !pathOfBook.has(bookId) && isSameOrUnder(path, ask.paths[0]!)) pathOfBook.set(bookId, path)
      }
      if (frame.results?.length) {
        for (const hit of frame.results) hit.sortBits = sortBitsOf(hit.sortTerms ?? [])
        flags.hits(frame.results)
        waiting.push(frame.results)
      }
      await give(frame.done && !frame.stopped && !frame.superseded)
      if (frame.error) throw new Error(frame.error)
      if (frame.stopped || frame.superseded) { isCutShort = true; break }
      if (frame.done) return { state: 'done', stamp, unreadable: frame.unreadableRowCount ?? 0 }
    }
    if (!isCutShort) throw new Error('the library search ended without saying it was done')
    byItself = true
  }
}

function chunkOf(hits: readonly FullTextSearchResult[], pathOf: (bookId: number) => string): FolderSearchChunk {
  const paths: string[] = []
  const indexOfBook = new Map<number, number>()
  const pathOfHit = Int32Array.from(hits, (hit) => {
    const bookId = sourceBookOf(hit.bookId)
    let index = indexOfBook.get(bookId)
    if (index === undefined) {
      indexOfBook.set(bookId, (index = paths.length))
      paths.push(pathOf(bookId))
    }
    return index
  })
  const count = hits.length
  return {
    count, paths, pathOfHit,
    blocks: new Int32Array(count),
    flags: new Uint8Array(count).fill(FLAG_BOOK),
    textEnds: new Int32Array(count),
    markEnds: new Int32Array(count),
    marks: new Int32Array(0),
    text: new Uint8Array(0),
    relevances: Float32Array.from(hits, (hit) => -relevanceKeyOf(hit)),   // bigger = better
    lineIds: Float64Array.from(hits, (hit) => hit.lineId),
    bookIds: Float64Array.from(hits, (hit) => hit.bookId),
  }
}
