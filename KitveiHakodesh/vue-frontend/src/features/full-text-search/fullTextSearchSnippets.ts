/**
 * Full-text-search snippets, built ON DEMAND in the page.
 *
 * Every hit carries its snippet DESCRIPTOR — the raw window and highlight ranges over the
 * MATCHED LINE's text (see FtsHit in SeforimDbFtsModels.cs): located by the search, or, for a
 * row that has none yet or was made with another context size, read off the line's text with the
 * search's saved matcher when the row is shown (ftsMarkLines: no search, no index). Only the rows the results list mounts fetch their texts
 * (ftsResultRows, one batched request that also brings each row's TOC path and book) and
 * have their HTML built here; both are kept in small LRUs. A hit flagged SNIPPET_FLAG_SHORT is fetched with its neighbour lines too, and
 * gets them as plain context around the highlighted window — never part of the descriptor,
 * so nothing is re-located and no offset shifts.
 *
 * buildSnippetHtml is a PORT of FtsLib's SnippetBuilder.RenderFromRaw + AppendRawStripped
 * and must produce the very same string for the window — keep the two in step.
 */
import { shallowRef } from 'vue'
import { ftsResultRows, ftsMarkLines, type BookSummary, type FtsSnippetText } from '@/webview-host/seforimApi'
import { seedBookSummaries } from '@/stores/bookSummaries'
import { logged } from '@/utils/errorLog'
import {
  SNIPPET_FLAG_LEADING_ELLIPSIS, SNIPPET_FLAG_SHORT, SNIPPET_FLAG_TRAILING_ELLIPSIS, SNIPPET_MARK_STRIDE,
} from './fullTextSearchTypes'
import type { FullTextSearchResult } from './fullTextSearchTypes'

/**
 * source[from..to) with tags and {X} paragraph markers (X a Hebrew letter) stripped;
 * entities pass through as-is. A `from` that lands mid-tag is detected by scanning
 * backwards, exactly as the C# AppendRawStripped does.
 */
function stripRaw(source: string, from: number, to: number): string {
  let out = ''
  let inTag = false
  for (let k = from - 1; k >= 0; k--) {
    const ch = source[k]
    if (ch === '>') break
    if (ch === '<') { inTag = true; break }
  }
  for (let i = from; i < to; i++) {
    const c = source[i]!
    if (inTag) { if (c === '>') inTag = false; continue }
    if (c === '<') { inTag = true; continue }
    if (c === '{' && i + 2 < to && source[i + 2] === '}') {
      const inner = source.charCodeAt(i + 1)
      if (inner >= 0x05d0 && inner <= 0x05ea) { i += 2; continue }
    }
    out += c
  }
  return out
}

/** A whole raw line's plain text (tags and {X} markers stripped) - also the readers' side bar
 *  search tab's neighbour context (useBookViewSearchResults). */
export function plainTextOfRaw(source: string): string {
  return stripRaw(source, 0, source.length)
}

/** Rebuilds the snippet window's HTML from its descriptor and the matched line's text. */
export function buildSnippetHtml(source: string, hit: FullTextSearchResult): string {
  const snapStart = hit.snippetStart
  const snapEnd = Math.min(hit.snippetEnd, source.length)
  const marks = hit.snippetMarks ?? []
  const flags = hit.snippetFlags ?? 0
  let out = flags & SNIPPET_FLAG_LEADING_ELLIPSIS ? '…' : ''
  const append = (from: number, to: number) => { out += stripRaw(source, from, Math.min(to, snapEnd)) }

  // Marks are (start, length, termId) triples; the term id is not rendered.
  let pos = snapStart
  for (let m = 0; m + 1 < marks.length; m += SNIPPET_MARK_STRIDE) {
    const start = marks[m]!
    const end = start + marks[m + 1]!
    append(pos, start)
    out += '<mark>'
    append(start, end)
    out += '</mark>'
    pos = end
  }
  append(pos, snapEnd)
  if (flags & SNIPPET_FLAG_TRAILING_ELLIPSIS) out += '…'
  return out
}

/**
 * Plain context for a short window: the last `words` words of `before` and the first
 * `words` of `after`, stripped like the window, with "…" where the context is cut. A side
 * the window itself already cut (its own "…") gets no context.
 */
function withContext(windowHtml: string, text: FtsSnippetText, hit: FullTextSearchResult, words: number): string {
  const flags = hit.snippetFlags ?? 0
  let html = windowHtml
  if (text.before && !(flags & SNIPPET_FLAG_LEADING_ELLIPSIS)) {
    const all = stripRaw(text.before, 0, text.before.length).split(/\s+/).filter(Boolean)
    const kept = all.slice(-words)
    if (kept.length) html = (kept.length < all.length ? '…' : '') + kept.join(' ') + ' ' + html
  }
  if (text.after && !(flags & SNIPPET_FLAG_TRAILING_ELLIPSIS)) {
    const all = stripRaw(text.after, 0, text.after.length).split(/\s+/).filter(Boolean)
    const kept = all.slice(0, words)
    if (kept.length) html = html + ' ' + kept.join(' ') + (kept.length < all.length ? '…' : '')
  }
  return html
}

// ── The search the snippets belong to ─────────────────────────────────────────────────

/** Words of context per side — the search's setting. Set by useFullTextSearch per search. */
let contextWords = 8

/** What a search's rows are marked with - one object per search page, updated in place. Per search, never global:
 *  every window draws from this one page, and two search tabs on screen must not mark each other's rows. */
export interface SnippetSearch {
  /** Words of context per side, as the setting is now: a hit whose snippet was made with another number is marked
   *  again before its row shows. */
  contextWords: number
  /** The search's saved matcher (the stream's `matcher`), kept with the held results; null until it comes. */
  matcher: Uint8Array | null
  /** Maps a reply's term table onto the search's (entry i = local id of its term i). */
  mapTerms: (terms: readonly string[]) => number[]
  /** The service does not take the matcher (damaged, or of another engine version): only a new search brings one. */
  matcherRefused: () => void
}
/** Each hit's search (registered as the hits arrive or are restored). */
const owners = new WeakMap<FullTextSearchResult, SnippetSearch>()

/** Ties hits to their search, whose current settings their rows show under. */
export function registerSnippetHits(hits: readonly FullTextSearchResult[], owner: SnippetSearch): void {
  for (const hit of hits) owners.set(hit, owner)
}

/** A search's matcher came or its context size changed (its object was updated in place): its rows re-render, and
 *  those not marked yet, or marked with another context, are marked. */
export function snippetSearchChanged(): void {
  snippetsVersion.value++
}

/** The hit has no snippet yet, or one made with another context size than its search's now. */
function needsMarks(hit: FullTextSearchResult): boolean {
  const owner = owners.get(hit)
  return !!owner && hit.snippetContext !== owner.contextWords
}
const canMark = (hit: FullTextSearchResult) => needsMarks(hit) && !!owners.get(hit)?.matcher

/** Marks the given hits' lines with their search's matcher, in place; the texts read for it are kept for their rows. */
async function markLines(hits: readonly FullTextSearchResult[]): Promise<void> {
  const bySearch = new Map<SnippetSearch, FullTextSearchResult[]>()
  for (const hit of hits) {
    const owner = owners.get(hit)
    if (!owner) continue
    const list = bySearch.get(owner)
    if (list) list.push(hit)
    else bySearch.set(owner, [hit])
  }
  for (const [owner, ownHits] of bySearch) await markLinesOf(owner, ownHits)
  snippetsVersion.value++
}

async function markLinesOf(owner: SnippetSearch, hits: readonly FullTextSearchResult[]): Promise<void> {
  for (let i = 0; i < hits.length; i += FETCH_BATCH) {
    const batch = hits.slice(i, i + FETCH_BATCH)
    const { matcher, contextWords } = owner
    if (!matcher) return
    const marked = await ftsMarkLines({ matcher, lineIds: batch.map((h) => h.lineId), contextWords })
    // Searched again or another context size meanwhile: the rows still shown are marked in the next pass.
    if (owner.matcher !== matcher || owner.contextWords !== contextWords) return
    if (marked.refused) {
      owner.matcher = null
      owner.matcherRefused()
      return
    }
    seedSnippetTexts(marked.snippetTexts)
    const toLocal = owner.mapTerms(marked.terms)
    const byLine = new Map(marked.hits.map((h) => [h.lineId, h]))
    for (const hit of batch) {
      // A line that is gone or does not match keeps what it had, and is not asked for again.
      const fresh = byLine.get(hit.lineId)
      if (fresh) {
        const marks = Array.from(fresh.snippetMarks ?? [])
        for (let m = SNIPPET_MARK_STRIDE - 1; m < marks.length; m += SNIPPET_MARK_STRIDE) marks[m] = toLocal[marks[m]!] ?? marks[m]!
        hit.snippetStart = fresh.snippetStart
        hit.snippetEnd = fresh.snippetEnd
        hit.snippetFlags = fresh.snippetFlags
        hit.snippetMarks = marks
        hit.score = fresh.score
      }
      hit.snippetContext = contextWords
      snippetHtml.delete(hit)
    }
  }
}

/** Rows already on screen that need marks: marked, then shown. */
const markQueue = new Set<FullTextSearchResult>()
let markScheduled = false
function queueMarks(hit: FullTextSearchResult): void {
  markQueue.add(hit)
  if (markScheduled) return
  markScheduled = true
  queueMicrotask(() => {
    markScheduled = false
    const hits = [...markQueue]
    markQueue.clear()
    void markLines(hits).then(() => ensureSnippets(hits)).catch(logged('fullTextSearchSnippets: mark lines'))
  })
}

function isShort(hit: FullTextSearchResult): boolean {
  return ((hit.snippetFlags ?? 0) & SNIPPET_FLAG_SHORT) !== 0
}

/** The cached text this hit can render from, or undefined when it must be fetched. */
function cachedTextFor(hit: FullTextSearchResult): CachedText | undefined {
  const text = snippetTexts.get(hit.lineId)
  return text && (text.withContext || !isShort(hit)) ? text : undefined
}

// ── On-demand cache ──────────────────────────────────────────────────────────────────

/** Snippet texts by line id. Small: a screenful of rows is at most a few hundred lines. */
const TEXT_CAP = 1500
/** Built snippet HTML by hit. */
const SNIPPET_HTML_CAP = 1500
/** Row headers' TOC paths held, by line id. A screenful of rows plus lookahead is far below this. */
const TOC_PATH_CAP = 3000
/** One request's ids; the service binds one parameter per id, well under SQLite's limit. */
const FETCH_BATCH = 200

/** A cached text, and whether it holds neighbour context — a line cached as plain (by an
 *  earlier search, or under another context setting) is a miss for a hit flagged short. */
type CachedText = FtsSnippetText & { withContext: boolean }

const snippetTexts = new Map<number, CachedText>()
/** Row headers' TOC paths ('' = none), by line id - the header fills in when its path lands;
 *  the text never waits for it. */
const tocPaths = new Map<number, string>()
const snippetHtml = new Map<FullTextSearchResult, string>()
/** The fetch each in-flight line id's TEXT rides on, so a second caller awaits it instead of asking again. */
const inFlight = new Map<number, Promise<void>>()
/** Lines whose header is asked for (queued or sent), so it is asked once. */
const headerAsked = new Set<number>()

/** Bumped whenever fetched texts or headers land — the reactive dependency of the readers. */
const snippetsVersion = shallowRef(0)

function touch<K, V>(map: Map<K, V>, key: K, value: V, cap: number) {
  map.delete(key)
  map.set(key, value)
  if (map.size > cap) map.delete(map.keys().next().value as K)
}

/** Remembers a fetched, seeded or follow-up row: its text (unless only the header came), its
 *  TOC path when read, its book's summary (collected into `books` for the summaries store). */
function remember(row: FtsSnippetText, withContext: boolean, books: BookSummary[]): void {
  if (row.book) books.push(row.book)
  if (row.tocPath != null) touch(tocPaths, row.lineId, row.tocPath, TOC_PATH_CAP)
  if (!row.headerOnly) touch(snippetTexts, row.lineId, { ...row, book: null, withContext }, TEXT_CAP)
}

/**
 * The hit's snippet HTML, or undefined while its text is not loaded (the row shows a
 * placeholder). Reactive: re-evaluates when requested texts arrive.
 */
export function snippetHtmlOf(hit: FullTextSearchResult): string | undefined {
  void snippetsVersion.value
  if (needsMarks(hit)) {
    if (canMark(hit)) queueMarks(hit)
    return undefined
  }
  const cached = snippetHtml.get(hit)
  if (cached !== undefined) {
    touch(snippetHtml, hit, cached, SNIPPET_HTML_CAP)
    return cached
  }
  const text = cachedTextFor(hit)
  if (text === undefined) return undefined
  touch(snippetTexts, hit.lineId, text, TEXT_CAP)
  let html = buildSnippetHtml(text.text, hit)
  if (isShort(hit)) html = withContext(html, text, hit, owners.get(hit)?.contextWords ?? contextWords)
  touch(snippetHtml, hit, html, SNIPPET_HTML_CAP)
  return html
}

/**
 * Seeds the text cache from texts that rode on a stream frame / result set
 * (FtsStreamChunk.SnippetTexts — the first hits', so the first screen renders without a
 * fetch). Call BEFORE the hits are handed to the list, so its first render already finds
 * them. No version bump: nothing could have observed them missing yet.
 */
export function seedSnippetTexts(texts: readonly FtsSnippetText[] | undefined | null): void {
  if (!texts) return
  // A seeded text with neighbours was read as short; one without may be either, and a short
  // hit then asks once more (a line with no neighbours at all — rare and cheap).
  const books: BookSummary[] = []
  for (const text of texts) remember(text, !!(text.before || text.after), books)
  seedBookSummaries(books)
}

/** The hit's TOC path, '' when it has none, or undefined while it is not fetched yet.
 *  Reactive: re-evaluates when headers land. */
export function snippetTocPathOf(hit: FullTextSearchResult): string | undefined {
  void snippetsVersion.value
  const path = tocPaths.get(hit.lineId)
  if (path !== undefined) touch(tocPaths, hit.lineId, path, TOC_PATH_CAP)
  return path
}

// ── Headers a stream frame promised ─────────────────────────────────────────────────

/** Seeded lines whose header (title + TOC path) a follow-up frame of their stream will bring
 *  (FtsStreamChunk.SeedReferences), by the stream that owes it: no row fetch asks for those. */
const promisedHeaders = new Map<number, object>()

/**
 * One search stream's seeded rows. `texts` seeds a frame's snippet texts (they paint at once)
 * and marks their headers as owed by this stream; `references` merges the follow-up frame;
 * `end` (Done, error, cancel) gives up what this stream still owes. A header that did not come
 * is asked for (header only) in the next row request.
 */
export function seedStreamReferences() {
  const owner = {}
  /** Owed headers: line id -> its hit's book id (a header asked for later names the book). */
  const owed = new Map<number, number>()
  const giveUp = (lineIds: Iterable<number>) => {
    const asks: RowAsk[] = []
    for (const lineId of lineIds) {
      if (promisedHeaders.get(lineId) !== owner) continue
      promisedHeaders.delete(lineId)
      if (!tocPaths.has(lineId)) asks.push({ lineId, bookId: owed.get(lineId) ?? 0, short: false, headerOnly: true, shown: true })
    }
    if (asks.length) void queueAsks(asks, true).catch(logged('fullTextSearchSnippets: header fetch'))
  }
  return {
    /** A frame's seed texts and the hits they belong to (for the hits' book ids). */
    texts(texts: readonly FtsSnippetText[] | undefined | null, hits: readonly FullTextSearchResult[] | undefined | null): void {
      seedSnippetTexts(texts)
      if (!texts?.length) return
      const bookOf = new Map((hits ?? []).map((hit) => [hit.lineId, hit.bookId]))
      for (const text of texts) {
        if (tocPaths.has(text.lineId)) continue
        owed.set(text.lineId, bookOf.get(text.lineId) ?? 0)
        promisedHeaders.set(text.lineId, owner)
      }
    },
    references(rows: readonly FtsSnippetText[] | undefined | null): void {
      if (!rows?.length) return
      const books: BookSummary[] = []
      for (const row of rows) {
        if (row.book) books.push(row.book)
        if (row.tocPath != null) touch(tocPaths, row.lineId, row.tocPath, TOC_PATH_CAP)
      }
      seedBookSummaries(books)
      snippetsVersion.value++
      giveUp(rows.map((row) => row.lineId))   // releases them; asks for any that could not be read
      for (const row of rows) owed.delete(row.lineId)
    },
    end(): void {
      giveUp(owed.keys())
      owed.clear()
    },
  }
}

// ── Row requests: one in flight ─────────────────────────────────────────────────────

/** One row a request asks for: its text (and header), or only its header; `shown` = a row on
 *  screen (or about to be) asked for it, not only a lookahead. */
interface RowAsk { lineId: number; bookId: number; short: boolean; headerOnly: boolean; shown: boolean }

/** Asks waiting for the next request, by line. */
const queuedAsks = new Map<number, RowAsk>()
let nextRequest: { promise: Promise<void>; resolve: () => void; reject: (err: unknown) => void } | null = null
/** A shown row is among the queued asks: the next request goes out as soon as the slot is free.
 *  Lookahead asks alone never take the slot - they ride on the next shown rows' request. */
let sendWanted = false
let requesting = false

/** Queues asks for the next ftsResultRows request; resolves when that request has landed. */
function queueAsks(asks: readonly RowAsk[], shown: boolean): Promise<void> {
  if (!nextRequest) {
    let resolve!: () => void
    let reject!: (err: unknown) => void
    const promise = new Promise<void>((res, rej) => { resolve = res; reject = rej })
    nextRequest = { promise, resolve, reject }
  }
  for (const ask of asks) {
    const held = queuedAsks.get(ask.lineId)
    if (!held) queuedAsks.set(ask.lineId, { ...ask })
    else {
      // One ask per line, upgraded to cover both: text over header-only, short over plain.
      if (held.headerOnly && !ask.headerOnly) { held.headerOnly = false; held.short = ask.short }
      else if (!ask.headerOnly && ask.short) held.short = true
      if (ask.shown) held.shown = true
      if (!held.bookId) held.bookId = ask.bookId
    }
    if (ask.headerOnly) headerAsked.add(ask.lineId)
    else inFlight.set(ask.lineId, nextRequest.promise)
  }
  if (shown) sendWanted = true
  const promise = nextRequest.promise
  if (sendWanted && !requesting) void sendQueued()
  return promise
}

/** Sends the queued asks, one request at a time, while shown rows are waiting. */
async function sendQueued(): Promise<void> {
  requesting = true
  while (nextRequest && sendWanted) {
    const request = nextRequest
    nextRequest = null
    sendWanted = false
    const batch = [...queuedAsks.values()]
    queuedAsks.clear()
    try {
      try {
        for (let i = 0; i < batch.length; i += FETCH_BATCH) await fetchRows(batch.slice(i, i + FETCH_BATCH))
      } catch (err) {
        // A request that also carried lookahead rows failed: the shown rows are asked once more
        // alone, so a lookahead never takes them down.
        const shownAsks = batch.filter((ask) => ask.shown)
        if (shownAsks.length === batch.length || shownAsks.length === 0) throw err
        console.error('[fullTextSearchSnippets] row request failed, asking the shown rows again:', err)
        for (let i = 0; i < shownAsks.length; i += FETCH_BATCH) await fetchRows(shownAsks.slice(i, i + FETCH_BATCH))
      }
      request.resolve()
    } catch (err) {
      request.reject(err)
    } finally {
      for (const ask of batch) {
        headerAsked.delete(ask.lineId)
        if (inFlight.get(ask.lineId) === request.promise) inFlight.delete(ask.lineId)
      }
      snippetsVersion.value++
    }
  }
  requesting = false
}

async function fetchRows(batch: readonly RowAsk[]): Promise<void> {
  const rows = await ftsResultRows(batch.map(({ lineId, bookId, short, headerOnly }) => ({ lineId, bookId, short, headerOnly })))
  const asShort = new Set(batch.filter((ask) => ask.short).map((ask) => ask.lineId))
  const books: BookSummary[] = []
  for (const row of rows) remember({ ...row, tocPath: row.tocPath ?? '' }, asShort.has(row.lineId), books)
  seedBookSummaries(books)
  // An id the service did not return has no line (any more): remember it as empty so
  // the row renders what it can instead of asking forever.
  for (const ask of batch) {
    if (!tocPaths.has(ask.lineId)) touch(tocPaths, ask.lineId, '', TOC_PATH_CAP)
    const held = snippetTexts.get(ask.lineId)
    if (!ask.headerOnly && (!held || (ask.short && !held.withContext))) touch(snippetTexts, ask.lineId, { lineId: ask.lineId, text: '', before: '', after: '', withContext: true }, TEXT_CAP)
  }
}

/**
 * Resolves once every given hit's snippet can be built — asking for the missing texts in the
 * next ftsResultRows request (one request in flight; rows asked meanwhile ride on the next),
 * and awaiting those already asked. A missing header (title + TOC path) is asked for in the
 * same request but never awaited: the row paints with its text and the header fills in. A
 * header a stream's follow-up frame will bring is not asked for at all. The windowed results
 * list calls this BEFORE it mounts a range of rows, so a row is never on screen without its
 * snippet; `lookahead` rows only ride on the next shown rows' request. Rejects when a fetch
 * fails, so the list mounts nothing rather than empty rows.
 */
export async function ensureSnippets(hits: readonly FullTextSearchResult[], options: { lookahead?: boolean } = {}): Promise<void> {
  // The marks first (their flags decide whether the text needs neighbour context).
  const unmarked = hits.filter(canMark)
  if (unmarked.length) await markLines(unmarked)
  const shown = !options.lookahead
  // A row still without its text after the waits (its line was asked as plain while it needs
  // context, or by a request that landed before it) is asked again; a line the service does
  // not return is remembered as empty, so the second round always settles it.
  for (let round = 0; round < 3; round++) {
    const waits = askMissing(hits, shown)
    if (!waits.size) return
    await Promise.all(waits)
    if (!shown || hits.every((hit) => cachedTextFor(hit))) return
  }
}

/** Queues the asks these hits need; answers the waits their texts ride on. */
function askMissing(hits: readonly FullTextSearchResult[], shown: boolean): Set<Promise<void>> {
  const asks = new Map<number, RowAsk>()
  const waits = new Set<Promise<void>>()
  let waitsOnQueued = false
  for (const hit of hits) {
    const lineId = hit.lineId
    if (!cachedTextFor(hit)) {
      const queued = queuedAsks.get(lineId)
      const pending = inFlight.get(lineId)
      // A pending ask that is still queued is upgraded below (short, shown); one already sent
      // that cannot answer a short hit is waited for and asked again in the next round.
      if (pending && !queued) { waits.add(pending); continue }
      if (pending) waitsOnQueued = true
      asks.set(lineId, { lineId, bookId: hit.bookId, short: isShort(hit), headerOnly: false, shown })
      continue
    }
    if (!tocPaths.has(lineId) && !headerAsked.has(lineId) && !promisedHeaders.has(lineId))
      asks.set(lineId, { lineId, bookId: hit.bookId, short: false, headerOnly: true, shown })
  }
  if (asks.size) {
    const landed = queueAsks([...asks.values()], shown)
    if ([...asks.values()].some((ask) => !ask.headerOnly)) waits.add(landed)
    // A header-only ask is not awaited: its failure is only logged.
    else void landed.catch(logged('fullTextSearchSnippets: header fetch'))
  } else if (shown && waitsOnQueued) {
    sendWanted = true
    if (!requesting) void sendQueued()
  }
  return waits
}
