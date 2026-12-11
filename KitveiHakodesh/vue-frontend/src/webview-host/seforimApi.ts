// Semantic seforim-DB access layer.
//
// Every capability names an operation and the KitveiHakodesh service runs it — in dev over
// its loopback HTTP host, in the hosted app over its named pipe through the C# relay. Same
// client (serviceClient.ts), same op names, same shapes, so a capability cannot behave
// differently depending on which app is running it. Nothing here sends SQL text.
//
// The SQL in queries.sql.ts is what this replaced. Anything still importing it is
// a caller that has not been moved over yet.

import { ref } from 'vue'
import { serviceCall } from './serviceClient'
import type {
  BookInfo, BookMetadataRow, TocEntry, AltTocStructure,
  LineRow, BookVersionRow, HebrewBooksEdition, HebrewBooksEditionsResult, UserEdition, BookLineRange, WordLinkAnchor, WordLinkTargetRow, LineNote,
  RelatedBook, RelatedBooksList, CommentaryFilterGroup, CommentaryListGroup,
} from './queries.types'

/** Runs a named seforim operation on the service. One call per capability, no branch. */
function seforimOp<T>(op: string, args: object = {}): Promise<T> {
  return serviceCall<T>(op, args)
}

// ── Catalog ─────────────────────────────────────────────────────────────────



// ── Book + lines ──────────────────────────────────────────────────────────────

export async function getBookById(id: number): Promise<BookInfo | undefined> {
  return (await seforimOp<{ book: BookInfo | null }>('getBookById', { id })).book ?? undefined
}

/** Credits, provenance and licence for the book view's info popover. undefined = no such book. */
export async function getBookMetadata(bookId: number): Promise<BookMetadataRow | undefined> {
  return (await seforimOp<{ metadata: BookMetadataRow | null }>('getBookMetadata', { bookId })).metadata ?? undefined
}

/**
 * Up to `limit` lines from lineIndex `fromLineIndex` on (a lineIndex range, not a row
 * offset). `versionId` reads the page through an alternate version's overlay;
 * omit it (or pass 0) for the book's merged text.
 */
export async function getLinesPaged(
  bookId: number, limit: number, fromLineIndex: number, versionId = 0,
): Promise<LineRow[]> {
  return (await seforimOp<{ rows: LineRow[] }>('getLinesPaged', { bookId, limit, offset: fromLineIndex, versionId })).rows
}

/** These line indexes of one book (no particular order); `versionId` reads through a version's overlay. */
export async function getLinesByIndexes(bookId: number, lineIndexes: number[], versionId = 0): Promise<LineRow[]> {
  if (!lineIndexes.length) return []
  return (await seforimOp<{ rows: LineRow[] }>('getLinesByIndexes', { bookId, lineIndexes, versionId })).rows
}

/**
 * The in-book and commentary-panel search, whole, run by the service: every line inside the
 * (book, first lineIndex, last lineIndex) ranges that holds `query` as a substring — the
 * same normalization as stripHtmlForSearch/removeDiacriticsForSearch — and how many times,
 * as parallel arrays by book then reading order. The service narrows with the full-text
 * index when it can and confirms or scans the text natively; `versionId` reads through an
 * alternate version's overlay (0 = the merged text). Numbers only; nothing is kept.
 */
type LineRanges = { bookId: number; firstLineIndex: number; lastLineIndex: number }[]

/** Ranges as flat (bookId, first, last) triples: a panel's thousands of ranges stay small on the wire. */
function rangeTriplesOf(ranges: LineRanges): number[] {
  const rangeTriples = new Array<number>(ranges.length * 3)
  for (let i = 0; i < ranges.length; i++) {
    rangeTriples[i * 3] = ranges[i]!.bookId
    rangeTriples[i * 3 + 1] = ranges[i]!.firstLineIndex
    rangeTriples[i * 3 + 2] = ranges[i]!.lastLineIndex
  }
  return rangeTriples
}

export async function linesSubstringSearch(
  query: string,
  ranges: LineRanges,
  versionId = 0,
  /** Tags the search so `cancelLinesSubstringSearch(searchId)` can stop it at the service. */
  searchId?: string,
): Promise<{ bookIds: number[]; lineIndexes: number[]; counts: number[]; cancelled?: boolean }> {
  return serviceCall('linesSubstringSearch', { query, rangeTriples: rangeTriplesOf(ranges), versionId, searchId })
}

/** Stops a running `linesSubstringSearch` tagged with `searchId`; it then answers `cancelled: true` with no lines. */
export async function cancelLinesSubstringSearch(searchId: string): Promise<void> {
  await serviceCall('linesSubstringSearchCancel', { searchId })
}

/** The library search's word distance / order options for an in-book language search. */
export interface LinesSearchLanguageOptions {
  /** Null / undefined = no limit. */
  maxWordDistance?: number | null
  requireOrdered?: boolean
}

/**
 * The in-book search in the library search's query language (wildcards, %, ~, ^, +, =,
 * several words within a distance / in order) over line ranges (a book, or a commentary panel's
 * lines across books): the matching lines (book + index, range order), the
 * matched-word count of each, and the words that matched (the page marks those).
 * `language` false = the query needs no language (one plain word); use linesSubstringSearch.
 */
export async function linesLanguageSearch(
  query: string,
  ranges: LineRanges,
  versionId = 0,
  options: LinesSearchLanguageOptions = {},
): Promise<{ language: boolean; bookIds: number[]; lineIndexes: number[]; counts: number[]; words: string[] }> {
  return serviceCall('linesLanguageSearch', {
    query, rangeTriples: rangeTriplesOf(ranges), versionId,
    maxWordDistance: options.maxWordDistance ?? null,
    requireOrdered: options.requireOrdered ?? false,
  })
}

/**
 * The ids of a book's lines in [fromIndex, toIndex), by lineIndex, with no text (0
 * where a lineIndex has no row). A TOC section's commentary and a shift-click range
 * need ids only; this is what lets them skip downloading the section's text.
 */
export async function getLineIds(bookId: number, fromIndex: number, toIndex: number): Promise<number[]> {
  return (await seforimOp<{ ids: number[] }>('getLineIds', { bookId, fromIndex, toIndex })).ids
}

/** A snippet's text (mirror of FtsSnippetText in SeforimDbFtsModels.cs): the matched line's
 *  own text, and for a short window the same book's neighbour lines before / after it. */
export interface FtsSnippetText {
  lineId: number
  text: string
  before: string
  after: string
}

/**
 * Snippet texts for rows the search page shows — the hits already carry their snippet
 * descriptors, so this is a plain text read: each line's text, and for `shortLineIds` also
 * their neighbour context, in one statement. A line with no text is absent.
 */
export async function ftsSnippetTexts(lineIds: number[], shortLineIds: number[]): Promise<FtsSnippetText[]> {
  return serviceCall('ftsSnippetTexts', { lineIds, shortLineIds })
}

/**
 * Every line's character count, by lineIndex, with no text — the reader's scrollbar
 * estimates row heights from them. null when the library has no `line.charCount`
 * column (older schemas), in which case the bar falls back to measured averages.
 */
export async function getLineCharCounts(bookId: number): Promise<Uint16Array | null> {
  // Packed little-endian uint16 (2 bytes a line). Copied out: the decoder's bytes may be an
  // unaligned view into the whole reply.
  const packed = (await seforimOp<{ packed: Uint8Array | null }>('getLineCharCounts', { bookId })).packed
  if (!packed || packed.byteLength < 2) return null
  const counts = new Uint16Array(packed.byteLength >> 1)
  const view = new DataView(packed.buffer, packed.byteOffset, packed.byteLength)
  for (let i = 0; i < counts.length; i++) counts[i] = view.getUint16(2 * i, true)
  return counts
}

// ── Versions (book_version / version_line, later schemas only) ────────────────

// No "does this DB have versions" flag here any more. C# probes for the version tables ONCE
// per database and caches the answer, so a library that predates them costs a cheap cached
// check rather than a query — the page latching it as well saved nothing and could only go
// stale when the user swapped databases.

/**
 * A book's alternate versions that carry text, best edition first.
 *
 * A version is an overlay over the same line ids, not a separate book — so switching
 * to one keeps the TOC, links, highlights and scroll position valid.
 *
 * [] means "none to offer", including on DBs that predate the feature; the toolbar
 * shows no version control at all in that case.
 */
export async function getBookVersions(bookId: number): Promise<BookVersionRow[]> {
  if (bookId <= 0) return []
  try {
    return (await seforimOp<{ rows: BookVersionRow[] }>('getBookVersions', { bookId })).rows
  } catch {
    // DB not ready, or swapped under us. [] means "no versions to offer", which is also what
    // a library without the version tables answers — the toolbar shows no version control.
    return []
  }
}

// ── HebrewBooks editions ─────────────────────────────────────────────────────

/**
 * The book's scanned editions on HebrewBooks, best first.
 *
 * [] means "none to offer" - the book has none, or the library carries no editions map
 * (Zayit, or a map file that is missing). The toolbar then shows no editions control.
 */
export async function getHebrewBooksEditions(
  bookId: number,
  localFolder?: string | null,
): Promise<HebrewBooksEditionsResult> {
  const none: HebrewBooksEditionsResult = { editions: [], talmudPdfPath: null, talmudPdfDownloadable: false }
  if (bookId <= 0) return none
  try {
    const r = await seforimOp<Partial<HebrewBooksEditionsResult>>('getHebrewBooksEditions', {
      bookId,
      localFolder: localFolder ?? null,
    })
    return { editions: r.editions ?? [], talmudPdfPath: r.talmudPdfPath ?? null, talmudPdfDownloadable: !!r.talmudPdfDownloadable }
  } catch {
    // Service not ready, or the DB swapped under us - same answer as "no editions".
    return none
  }
}

/** The user's own scanned editions of a book, newest first; [] on any failure. */
export async function listUserEditions(bookId: number, localFolder?: string | null): Promise<UserEdition[]> {
  if (bookId <= 0) return []
  try {
    return (
      (await seforimOp<{ editions: UserEdition[] }>('listUserEditions', { bookId, localFolder: localFolder ?? null }))
        .editions ?? []
    )
  } catch {
    return []
  }
}

/** Attaches an edition to a book; returns the row (an existing one for a duplicate), or null. */
export async function addUserEdition(edition: {
  bookId: number
  kind: 'file' | 'hb'
  filePath?: string | null
  hbId?: string | null
  title: string
}): Promise<UserEdition | null> {
  try {
    return (
      (
        await seforimOp<{ edition: UserEdition | null }>('addUserEdition', {
          bookId: edition.bookId,
          kind: edition.kind,
          filePath: edition.filePath ?? null,
          hbId: edition.hbId ?? null,
          title: edition.title,
        })
      ).edition ?? null
    )
  } catch {
    return null
  }
}

/** Removes a user edition; true when it was there. */
export async function removeUserEdition(id: number): Promise<boolean> {
  try {
    return (await seforimOp<{ ok: boolean }>('removeUserEdition', { id })).ok === true
  } catch {
    return false
  }
}

// ── TOC ─────────────────────────────────────────────────────────────────────

/**
 * A TOC as the service sends it: columns, entry i being the i-th value of each, and every
 * distinct text once (see TocEntriesResult in the service's SeforimModels.cs). Absent
 * values: parentIds/lineIds/altStructureIds 0, lineIndexes -1.
 */
interface TocColumns {
  ids: number[]
  parentIds: number[]
  levels: number[]
  lineIds: number[]
  lineIndexes: number[]
  hasChildren: Uint8Array | number[]
  texts: string[]
  textIndex: number[]
  altStructureIds?: number[] | null
}

/** Back to entry rows. Entries with the same text share one string. */
function tocEntriesFromColumns(c: TocColumns): TocEntry[] {
  const entries = new Array<TocEntry>(c.ids.length)
  const alt = c.altStructureIds
  for (let i = 0; i < entries.length; i++) {
    const entry: TocEntry = {
      id: c.ids[i]!,
      parentId: c.parentIds[i] || null,
      level: c.levels[i]!,
      lineId: c.lineIds[i] || null,
      hasChildren: c.hasChildren[i]!,
      text: c.texts[c.textIndex[i]!]!,
      lineIndex: c.lineIndexes[i]! < 0 ? null : c.lineIndexes[i]!,
    }
    if (alt) entry.altStructureId = alt[i] || null
    entries[i] = entry
  }
  return entries
}

export async function getAllTocEntries(bookId: number): Promise<TocEntry[]> {
  return tocEntriesFromColumns(await seforimOp<TocColumns>('getAllTocEntries', { bookId }))
}

// ── TOC by window (the book view) ───────────────────────────────────────────
// The book's TOC lives in the service; the page asks for what it shows. Every call names
// the pane titles of the alt structures (our translated names), so the service's alt
// group rows - and the search over them - read as the page shows them.

/** A TOC row as the service sends it (Core BookTocNode). */
interface BookTocWireNode {
  id: number
  parentId: number | null
  level: number
  text: string
  lineId: number | null
  lineIndex: number | null
  hasChildren: boolean
  structureId: number | null
}

/** Which pane: the main TOC (0) or every alt structure in one tree (1). */
export type BookTocPane = 0 | 1

export interface BookTocTitles { ids: number[]; titles: string[] }

/** A wire row as a TocEntry. Main-pane rows merged in from an alt structure keep its id. */
function tocEntryFromWire(n: BookTocWireNode, pane: BookTocPane): TocEntry {
  const entry: TocEntry = {
    id: n.id, parentId: n.parentId ?? null, level: n.level, text: n.text,
    lineId: n.lineId ?? null, lineIndex: n.lineIndex ?? null, hasChildren: n.hasChildren,
  }
  if (pane === 0 && n.structureId != null) entry.altStructureId = n.structureId
  if (pane === 1) entry.structureId = n.structureId ?? null
  return entry
}

function titleArgs(titles: BookTocTitles | undefined) {
  return titles ? { structureIds: titles.ids, structureTitles: titles.titles } : {}
}

export interface BookTocOutline {
  mainCount: number
  altCount: number
  /** Added to every alt row's level when indenting: 1 under group rows. */
  altLevelOffset: number
  /** The alt structures, preferred first. */
  structures: AltTocStructure[]
}

/** The panes' sizes and the alt structures (no rows). */
export async function getBookTocOutline(bookId: number, titles?: BookTocTitles): Promise<BookTocOutline> {
  return seforimOp<BookTocOutline>('tocOutline', { bookId, ...titleArgs(titles) })
}

export interface BookTocRowsWindow {
  /** Every visible row's count for this expand state. */
  total: number
  /** Rows [from, to) with whether each is open. */
  rows: { entry: TocEntry; expanded: boolean }[]
  /** With `previousExpanded`: how the rows changed (TreeView's changedSpans). */
  spans: { at: number; removed: number; inserted: number }[] | null
}

/** The visible rows [from, to) of a pane for an expand state. */
export async function getBookTocRows(
  bookId: number, pane: BookTocPane, expanded: number[], from: number, to: number,
  titles?: BookTocTitles, previousExpanded?: number[],
): Promise<BookTocRowsWindow> {
  const r = await seforimOp<{ total: number; rows: { node: BookTocWireNode; expanded: boolean }[]; spans: BookTocRowsWindow['spans'] }>(
    'tocRows', { bookId, pane, expanded, from, to, previousExpanded: previousExpanded ?? null, ...titleArgs(titles) })
  return { total: r.total, rows: r.rows.map((x) => ({ entry: tocEntryFromWire(x.node, pane), expanded: x.expanded })), spans: r.spans ?? null }
}

/** Opens the ancestors of `id` and gives its row index (-1: no such row) and a window around it. */
export async function revealBookTocEntry(
  bookId: number, pane: BookTocPane, expanded: number[], id: number, windowSize: number, titles?: BookTocTitles,
): Promise<{ index: number; expanded: number[]; total: number; from: number; rows: { entry: TocEntry; expanded: boolean }[] }> {
  const r = await seforimOp<{ total: number; rows: { node: BookTocWireNode; expanded: boolean }[]; revealIndex: number; expanded: number[] }>(
    'tocReveal', { bookId, pane, expanded, revealId: id, from: 0, to: windowSize, ...titleArgs(titles) })
  const from = Math.max(0, r.revealIndex - Math.floor(windowSize / 2))
  return {
    index: r.revealIndex, expanded: r.expanded ?? expanded, total: r.total, from,
    rows: r.rows.map((x) => ({ entry: tocEntryFromWire(x.node, pane), expanded: x.expanded })),
  }
}

/** The ancestors (root first) of the row at `rowIndex`, each with its own row index. */
export async function getBookTocHeaderPath(
  bookId: number, pane: BookTocPane, expanded: number[], rowIndex: number, titles?: BookTocTitles,
): Promise<{ entry: TocEntry; index: number }[]> {
  const r = await seforimOp<{ path: { node: BookTocWireNode; index: number }[] }>(
    'tocHeaderPath', { bookId, pane, expanded, rowIndex, ...titleArgs(titles) })
  return r.path.map((x) => ({ entry: tocEntryFromWire(x.node, pane), index: x.index }))
}

export interface BookTocSearchHit { pane: BookTocPane; entry: TocEntry; path: string }

/** The book's TOC search: the catalog index searched in this book only (at most `limit` rows,
 *  the catalog's ranking), each hit mapped to its TOC row. `ready` false: the catalog index is
 *  still being built. Null: a newer search took over - discard. */
export async function searchBookToc(
  bookId: number, query: string, limit = 100, titles?: BookTocTitles,
): Promise<{ ready: boolean; hits: BookTocSearchHit[] } | null> {
  const r = await seforimOp<{ ready: boolean; superseded: boolean; hits: { pane: BookTocPane; node: BookTocWireNode; path: string }[] }>(
    'tocSearch', { bookId, query, limit, ...titleArgs(titles) })
  if (r.superseded) return null
  return { ready: r.ready, hits: r.hits.map((h) => ({ pane: h.pane, entry: tocEntryFromWire(h.node, h.pane), path: h.path })) }
}

export interface BookTocAtLine {
  /** The main TOC's entry for the line, and its chain root first. */
  main: TocEntry | null
  mainChain: TocEntry[]
  /** The preferred alt structure's entry for the line. */
  alt: TocEntry | null
  /** Every alt structure's path ("a · b · c") covering the line. */
  altPaths: string[]
}

export async function getBookTocAtLine(bookId: number, lineIndex: number, titles?: BookTocTitles): Promise<BookTocAtLine> {
  const r = await seforimOp<{ main: BookTocWireNode | null; mainChain: BookTocWireNode[]; alt: BookTocWireNode | null; altPaths: string[] }>(
    'tocAtLine', { bookId, lineIndex, ...titleArgs(titles) })
  return {
    main: r.main ? tocEntryFromWire(r.main, 0) : null,
    mainChain: r.mainChain.map((n) => tocEntryFromWire(n, 0)),
    alt: r.alt ? tocEntryFromWire(r.alt, 1) : null,
    altPaths: r.altPaths,
  }
}

/** Rows whose line is in [fromLine, toLine]: the main TOC's and each alt structure's (preferred first). */
export async function getBookTocInLineRange(
  bookId: number, fromLine: number, toLine: number, titles?: BookTocTitles,
): Promise<{ main: TocEntry[]; alt: TocEntry[][] }> {
  const r = await seforimOp<{ main: BookTocWireNode[]; alt: BookTocWireNode[][] }>('tocInLineRange', { bookId, fromLine, toLine, ...titleArgs(titles) })
  return { main: r.main.map((n) => tocEntryFromWire(n, 0)), alt: r.alt.map((rows) => rows.map((n) => tocEntryFromWire(n, 1))) }
}

/** The children (in row order) of a node, or the roots for `parentId` null. */
export async function getBookTocChildren(
  bookId: number, pane: BookTocPane, parentId: number | null, titles?: BookTocTitles,
): Promise<TocEntry[]> {
  const r = await seforimOp<{ rows: BookTocWireNode[] }>('tocChildren', { bookId, pane, parentId, ...titleArgs(titles) })
  return r.rows.map((n) => tocEntryFromWire(n, pane))
}

// The book view's whole-TOC questions, answered by the service (Core BookTocLookups).

function wireEntry(n: BookTocWireNode | null | undefined, pane: BookTocPane = 0): TocEntry | null {
  return n ? tocEntryFromWire(n, pane) : null
}

/**
 * The entry whose section holds `lineIndex` at the level a follower follows (the scroll
 * sync's sectionAt): anchored on the line `anchorLineId` (its level, or `followedLevel`
 * when the follower keeps one for that anchor), else the deepest entry at the line.
 */
export async function getBookTocSectionAt(
  bookId: number, lineIndex: number, anchorLineId: number | null, followedLevel: number | null, titles?: BookTocTitles,
): Promise<{ entry: TocEntry; level: number } | null> {
  const r = await seforimOp<{ entry: BookTocWireNode | null; level: number | null }>(
    'tocSectionAt', { bookId, lineIndex, anchorLineId, followedLevel, ...titleArgs(titles) })
  return r.entry && r.level != null ? { entry: tocEntryFromWire(r.entry, 0), level: r.level } : null
}

/** The section a heading line opens, [fromIndex, toIndex); toIndex null = to the book's end. Null: no heading. */
export async function getBookTocHeadingSection(
  bookId: number, lineId: number, titles?: BookTocTitles,
): Promise<{ fromIndex: number; toIndex: number | null } | null> {
  const r = await seforimOp<{ found: boolean; fromIndex: number; toIndex: number }>('tocHeadingSection', { bookId, lineId, ...titleArgs(titles) })
  return r.found ? { fromIndex: r.fromIndex, toIndex: r.toIndex < 0 ? null : r.toIndex } : null
}

/** An entry of a pane by id. */
export async function getBookTocEntryById(bookId: number, pane: BookTocPane, id: number, titles?: BookTocTitles): Promise<TocEntry | null> {
  return wireEntry((await seforimOp<{ entry: BookTocWireNode | null }>('tocEntryById', { bookId, pane, id, ...titleArgs(titles) })).entry, pane)
}

/** The first main entry on a line. */
export async function getBookTocEntryByLineId(bookId: number, lineId: number, titles?: BookTocTitles): Promise<TocEntry | null> {
  return wireEntry((await seforimOp<{ entry: BookTocWireNode | null }>('tocEntryByLineId', { bookId, lineId, ...titleArgs(titles) })).entry)
}

/** The next / previous main entry with a line from `entryId` (none: from before the first). */
export async function getBookTocAdjacent(
  bookId: number, entryId: number | null, direction: 'next' | 'previous', titles?: BookTocTitles,
): Promise<TocEntry | null> {
  return wireEntry((await seforimOp<{ entry: BookTocWireNode | null }>('tocAdjacent', { bookId, id: entryId, direction, ...titleArgs(titles) })).entry)
}

/**
 * The commentary's TOC-section step: the entries at the level of the entry on `lineId`, after
 * it (next) or before it nearest first (previous), each with its section's end line
 * (999999999: the book's end). Null when the line is no entry.
 */
export async function getBookTocCommentaryCandidates(
  bookId: number, lineId: number, direction: 'next' | 'previous', titles?: BookTocTitles,
): Promise<{ entry: TocEntry & { lineIndex: number }; sectionEnd: number }[] | null> {
  const r = await seforimOp<{ found: boolean; candidates: { entry: BookTocWireNode; sectionEnd: number }[] }>(
    'tocCommentaryCandidates', { bookId, lineId, direction, ...titleArgs(titles) })
  return r.found
    ? r.candidates.map((c) => ({ entry: tocEntryFromWire(c.entry, 0) as TocEntry & { lineIndex: number }, sectionEnd: c.sectionEnd }))
    : null
}

/** The scrollbar's landmark tiers: per level (coarse first) its entries' line indexes, ascending. */
export async function getBookTocLandmarks(bookId: number, titles?: BookTocTitles): Promise<number[][]> {
  const r = await seforimOp<{ tiers: { level: number; lineIndexes: number[] }[] }>('tocLandmarks', { bookId, ...titleArgs(titles) })
  return r.tiers.map((t) => t.lineIndexes)
}

export interface BookTocBreadcrumbSegment {
  label: string
  tocEntry: TocEntry | null
  siblings: TocEntry[]
  children: TocEntry[]
  isActive: boolean
}

/** The breadcrumb: each label of a TOC path resolved root to leaf, and the TOC's roots. */
export async function getBookTocBreadcrumb(
  bookId: number, labels: string[], titles?: BookTocTitles,
): Promise<{ segments: BookTocBreadcrumbSegment[]; roots: TocEntry[] }> {
  const r = await seforimOp<{
    segments: { label: string; entry: BookTocWireNode | null; siblings: BookTocWireNode[]; children: BookTocWireNode[]; isActive: boolean }[]
    roots: BookTocWireNode[]
  }>('tocBreadcrumb', { bookId, labels, ...titleArgs(titles) })
  const entry = (n: BookTocWireNode) => tocEntryFromWire(n, 0)
  return {
    segments: r.segments.map((s) => ({
      label: s.label, tocEntry: s.entry ? entry(s.entry) : null, siblings: s.siblings.map(entry), children: s.children.map(entry), isActive: s.isActive,
    })),
    roots: r.roots.map(entry),
  }
}

/** The alt-TOC labels drawn in the text for the lines in [fromLine, toLine] (see toc/altTocTextLabels). */
export async function getBookTocLabels(
  bookId: number, fromLine: number, toLine: number, titles?: BookTocTitles,
): Promise<Map<number, { breaks: string[]; inlines: string[] }>> {
  const r = await seforimOp<{ lines: { lineIndex: number; breaks: string[]; inlines: string[] }[] }>(
    'tocLabels', { bookId, fromLine, toLine, ...titleArgs(titles) })
  return new Map(r.lines.map((l) => [l.lineIndex, { breaks: l.breaks, inlines: l.inlines }]))
}

/** The scanned PDF's outline rows matched to the TOC: per outline row its entry (null: none); null when the outline is not the book's TOC. */
export async function getBookTocScannedMatch(
  bookId: number, outlineTexts: string[], titles?: BookTocTitles,
): Promise<(TocEntry | null)[] | null> {
  const r = await seforimOp<{ matched: boolean; entries: (BookTocWireNode | null)[] }>('tocScannedMatch', { bookId, outlineTexts, ...titleArgs(titles) })
  return r.matched ? r.entries.map((n) => wireEntry(n)) : null
}

/** An entry's path ("root · parent · entry", as the tree shows it) and its chain, root first. */
export async function getBookTocPath(
  bookId: number, pane: BookTocPane, id: number, titles?: BookTocTitles,
): Promise<{ path: string | null; chain: TocEntry[] }> {
  const r = await seforimOp<{ path: string | null; chain: BookTocWireNode[] }>('tocPath', { bookId, pane, id, ...titleArgs(titles) })
  return { path: r.path ?? null, chain: r.chain.map((n) => tocEntryFromWire(n, pane)) }
}

/** The book's alt TOCs, each with all its entries, in one call. */
export async function getAltTocForBook(
  bookId: number,
): Promise<{ structure: AltTocStructure; entries: TocEntry[] }[]> {
  const r = await seforimOp<{ structures: AltTocStructure[]; entries: TocColumns[] }>('getAltTocForBook', { bookId })
  return (r?.structures ?? []).map((structure, i) => ({ structure, entries: tocEntriesFromColumns(r.entries[i]!) }))
}

// ── Commentary / links ────────────────────────────────────────────────────────

// Which spelling of the commentary-link query to run — whether `link` carries a
// targetLineIndex column, which Zayit has and Otzaria does not — is decided inside C# now,
// from the same schema probe the rest of the queries use. The page used to ask separately
// and pick between two SQL strings.

// ── Word-level link anchors (link_anchor, SeforimLibrary schema v2+) ──────────

// Whether the open DB has the link_anchor table (schema v2+; current Zayit/Otzaria v1
// DBs don't). null = unknown. Once false, callers get [] without touching the DB again.
// C# reports this as `supported` from its own schema probe, so the page no longer runs a
// table-existence query of its own to find out.
let _hasLinkAnchors: boolean | null = null

/**
 * The same support state, reactive, for UI that should not exist at all on schema-v1
 * DBs (the toolbar's marker-visibility dropdown). Settles from the probes the lazy
 * anchor loads already run — reading it never queries anything.
 */
export const wordLinkAnchorsSupported = ref<boolean | null>(null)

function setWordLinkSupport(value: boolean | null) {
  _hasLinkAnchors = value
  wordLinkAnchorsSupported.value = value
}

/** Word-level link anchors for a batch of source lines. [] on schema-v1 DBs — always safe to call. */
export async function getWordLinkAnchorsForLines(lineIds: number[]): Promise<WordLinkAnchor[]> {
  if (_hasLinkAnchors === false || lineIds.length === 0) return []
  try {
    // C# answers `supported` from its own schema probe, so the page no longer runs a
    // HAS_LINK_ANCHOR_TABLE query of its own to find out whether this database has the
    // link_anchor table at all.
    const res = await seforimOp<{ supported: boolean; rows: WordLinkAnchor[] }>(
      'getWordLinkAnchorsForLines', { lineIds },
    )
    setWordLinkSupport(res.supported)
    return res.rows
  } catch {
    // DB not ready, or swapped under us (the user picked a different seforim DB without a
    // reload). Leave support UNKNOWN so the next call re-probes; the reactive flag keeps its
    // last known value so support-gated UI does not blink out on a transient error.
    _hasLinkAnchors = null
    return []
  }
}

/**
 * Distinct word-link POINT-anchor targets (commentary book id + anchor label) for one
 * source book, ascending by book id. Feeds the per-book fallback-treatment ranking and
 * the toolbar's marker dropdown. [] means "legitimately none" (including schema-v1 DBs);
 * null means "transient failure — DB not ready or swapped" and callers must NOT cache it.
 */
export async function getWordLinkTargetsForBook(bookId: number): Promise<WordLinkTargetRow[] | null> {
  if (_hasLinkAnchors === false || bookId <= 0) return []
  try {
    const res = await seforimOp<{ supported: boolean; rows: WordLinkTargetRow[] }>(
      'getWordLinkAnchorTargetsForBook', { bookId },
    )
    setWordLinkSupport(res.supported)
    return res.rows
  } catch {
    // Transient — see getWordLinkAnchorsForLines. null (not []) because callers must not
    // cache "none" when the real answer is "could not ask".
    _hasLinkAnchors = null
    return null
  }
}

// line_note (Otzaria schema 7+) probe: null = unknown, false = this DB has no inline notes.
let _hasLineNotes: boolean | null = null

/** Inline notes (footnotes) for a batch of lines, one query. [] on DBs without line_note. */
export async function getLineNotesForLines(lineIds: number[]): Promise<LineNote[]> {
  if (_hasLineNotes === false || lineIds.length === 0) return []
  try {
    const res = await seforimOp<{ supported: boolean; rows: LineNote[] }>('getLineNotesForLines', { lineIds })
    _hasLineNotes = res.supported
    return res.rows
  } catch {
    // Transient (DB not ready or swapped) - re-probe next time; same contract as word links.
    _hasLineNotes = null
    throw new Error('getLineNotesForLines failed')
  }
}

/**
 * Word-link anchors and inline notes for two sets of lines in ONE call - the lines view asks
 * both for every window it mounts. Each half keeps its own contract: anchors are [] on any
 * failure, notes reject (so their lines are retried).
 */
export async function getLineDecorationsForLines(
  anchorLineIds: number[], noteLineIds: number[],
): Promise<{ anchors: WordLinkAnchor[]; notes: LineNote[] | Error }> {
  const askAnchors = _hasLinkAnchors !== false ? anchorLineIds : []
  const askNotes = _hasLineNotes !== false ? noteLineIds : []
  if (!askAnchors.length && !askNotes.length) return { anchors: [], notes: [] }
  try {
    const res = await seforimOp<{
      anchors: { supported: boolean; rows: WordLinkAnchor[] }
      notes: { supported: boolean; rows: LineNote[] }
    }>('getLineDecorationsForLines', { anchorLineIds: askAnchors, noteLineIds: askNotes })
    if (askAnchors.length) setWordLinkSupport(res.anchors.supported)
    if (askNotes.length) _hasLineNotes = res.notes.supported
    return { anchors: res.anchors.rows, notes: res.notes.rows }
  } catch {
    _hasLinkAnchors = null
    _hasLineNotes = null
    return { anchors: [], notes: new Error('getLineDecorationsForLines failed') }
  }
}

/** One window of a book's lines with everything drawn on them, in ONE call (Core BookLineWindow):
 *  the text, the library's anchors and inline notes (when `withDecorations`), and the user's
 *  notes and highlights on those lines. Decorations failing is `notes: Error`, as in
 *  getLineDecorationsForLines. */
export async function getBookLineWindow(
  bookId: number, limit: number, fromLineIndex: number, versionId: number, withDecorations: boolean,
): Promise<{
  rows: LineRow[]
  anchors: WordLinkAnchor[]
  notes: LineNote[] | Error
  userNotes: import('./userSettingsDb').UserNoteRow[]
  userHighlights: import('./userSettingsDb').UserHighlightRow[]
}> {
  const res = await seforimOp<{
    lines: LineRow[]
    decorations: { anchors: { supported: boolean; rows: WordLinkAnchor[] }; notes: { supported: boolean; rows: LineNote[] } } | null
    userNotes: import('./userSettingsDb').UserNoteRow[]
    userHighlights: import('./userSettingsDb').UserHighlightRow[]
  }>('getBookLineWindow', { bookId, limit, offset: fromLineIndex, versionId, withDecorations })
  const d = res.decorations
  if (withDecorations && d) {
    setWordLinkSupport(d.anchors.supported)
    _hasLineNotes = d.notes.supported
  }
  return { rows: res.lines, anchors: d?.anchors.rows ?? [], notes: d?.notes.rows ?? [], userNotes: res.userNotes, userHighlights: res.userHighlights }
}

/** A word-link target's hover preview, resolved by the service: see WordLinkPreviewResult. */
export interface WordLinkPreview {
  bookId: number
  bookTitle: string
  lineIndex: number
  /** '' = nothing to show. */
  content: string
  tocPath: string
  section: { tocText: string; focusIndex: number; lines: LineRow[] } | null
}

export async function getWordLinkPreview(lineId: number): Promise<WordLinkPreview> {
  return seforimOp<WordLinkPreview>('getWordLinkPreview', { lineId })
}

/** The commentary panel's text for a batch of lines (any books) plus the user's notes and
 *  highlights on them, in ONE call (Core CommentaryLineContents). */
export async function getCommentaryLineContents(lineIds: number[]): Promise<{
  rows: { id: number; content: string }[]
  userNotes: import('./userSettingsDb').UserNoteRow[]
  userHighlights: import('./userSettingsDb').UserHighlightRow[]
}> {
  return seforimOp('getCommentaryLineContents', { lineIds })
}

/** Content backfill for a batch of line ids. */
export async function getLineContents(lineIds: number[]): Promise<{ id: number; content: string }[]> {
  return (await seforimOp<{ rows: { id: number; content: string }[] }>('getLineContents', { lineIds })).rows
}

export async function getAllConnectionTypes(): Promise<{ id: number; name: string }[]> {
  return (await seforimOp<{ rows: { id: number; name: string }[] }>('getAllConnectionTypes')).rows
}

export async function getDefaultCommentators(bookId: number): Promise<{ commentatorBookId: number }[]> {
  return (await seforimOp<{ rows: { commentatorBookId: number }[] }>('getDefaultCommentators', { bookId })).rows
}

// ── The commentary panel's structure ──────────────────────────────────────────

/**
 * The commentary panel's whole structure for the tapped line(s), in display order - Core builds
 * it in one call (which books link here, their titles, sections and order). Lines are ids and
 * indexes only; their text comes per window. `lines` is the tapped line ids, or a book's line
 * range (a section sent as its bounds).
 */
export async function getCommentaryList(lines: number[] | BookLineRange, bookId: number): Promise<CommentaryListGroup[]> {
  const args = Array.isArray(lines)
    ? { lineIds: lines, bookId, fromIndex: 0, toIndex: 0 }
    : { lineIds: [], bookId: lines.bookId, fromIndex: lines.fromIndex, toIndex: lines.toIndex }
  if (Array.isArray(lines) && lines.length === 0) return []
  return (await seforimOp<{ groups: CommentaryListGroup[] }>('getCommentaryList', args)).groups
}

/** The commentary filter tree's groups for a book, in display order (Core builds them). */
export async function getCommentaryFilterGroups(bookId: number): Promise<CommentaryFilterGroup[]> {
  return (await seforimOp<{ groups: CommentaryFilterGroup[] }>('getCommentaryFilterGroups', { bookId })).groups
}

// ── Commentary navigation ─────────────────────────────────────────────────────

export async function getNextSectionWithCommentary(
  mainBookId: number, commentaryBookId: number, lineIndex: number,
): Promise<{ id: number; lineIndex: number }[]> {
  return (await seforimOp<{ rows: { id: number; lineIndex: number }[] }>('getSectionWithCommentary',
      { mainBookId, commentaryBookId, lineIndex, direction: 'next' })).rows
}

export async function getPrevSectionWithCommentary(
  mainBookId: number, commentaryBookId: number, lineIndex: number,
): Promise<{ id: number; lineIndex: number }[]> {
  return (await seforimOp<{ rows: { id: number; lineIndex: number }[] }>('getSectionWithCommentary',
      { mainBookId, commentaryBookId, lineIndex, direction: 'prev' })).rows
}

export async function getNextTocSectionWithCommentary(
  mainBookId: number, commentaryBookId: number, rangePairs: number[],
): Promise<{ sectionStart: number }[]> {
  return (await seforimOp<{ rows: { sectionStart: number }[] }>('getTocSectionWithCommentary',
      { mainBookId, commentaryBookId, rangePairs, direction: 'next' })).rows
}

export async function getPrevTocSectionWithCommentary(
  mainBookId: number, commentaryBookId: number, rangePairs: number[],
): Promise<{ sectionStart: number }[]> {
  return (await seforimOp<{ rows: { sectionStart: number }[] }>('getTocSectionWithCommentary',
      { mainBookId, commentaryBookId, rangePairs, direction: 'prev' })).rows
}

// ── Related books (book view toolbar) ─────────────────────────────────────────

/** The related-books dropdown's list for a book, sections in display order. */
export async function getRelatedBooks(bookId: number): Promise<RelatedBooksList> {
  return seforimOp<RelatedBooksList>('getRelatedBooks', { bookId })
}

/**
 * The line a related book opens at for the reader's current top line, or null for the
 * book's start. `target` is the row exactly as getRelatedBooks returned it.
 */
export async function resolveRelatedTarget(
  fromBookId: number, topLineIndex: number, target: RelatedBook,
): Promise<number | null> {
  return (await seforimOp<{ lineIndex: number | null }>('resolveRelatedTarget',
      { fromBookId, topLineIndex, target })).lineIndex ?? null
}

// ── TOC paths & line→book/index helpers ───────────────────────────────────────

/**
 * TOC path per line id. The wire carries each line's TOC entry id and each distinct
 * entry's path once (lines of a section share an entry); this expands that back into
 * the per-line map every caller wants. Lines with no TOC entry are absent.
 */
export async function getTocPathsForLines(lineIds: number[]): Promise<Map<number, string>> {
  const { lines, paths } = await seforimOp<{
    lines: { lineId: number; bookId: number; tocEntryId: number }[]
    paths: { tocEntryId: number; path: string }[]
  }>('getTocPathsForLines', { lineIds })
  const pathByEntry = new Map(paths.map((p) => [p.tocEntryId, p.path]))
  const pathByLine = new Map<number, string>()
  for (const line of lines) {
    const path = pathByEntry.get(line.tocEntryId)
    if (path !== undefined && !pathByLine.has(line.lineId)) pathByLine.set(line.lineId, path)
  }
  return pathByLine
}

export interface BookSummary {
  id: number
  title: string
  /** The book's catalog categories, root first. */
  categoryPath: string[]
  /** The book's authors, ', '-joined; '' when it has none. */
  authors: string
  /** The extra library the book comes from (for a badge); '' or absent for the main library. */
  library?: string
}

/** A subfolder in a folder's list: its title and the books in its whole subtree. */
export interface CategoryFolder { id: number; title: string; bookCount: number }
/** One catalog folder, thin: subfolders and the ids of the books filed in it (details per rendered row via getBookSummaries). */
export interface CategoryContents { folders: CategoryFolder[]; bookIds: number[] }
/** One step of a category's chain. */
export interface CategoryChainStep { id: number; title: string }

/** The given books in a list order computed by Core ('bookName' | 'authorName' | 'chronological'); ties keep the given order. */
export async function orderBooks(bookIds: number[], order: 'catalogOrder' | 'bookName' | 'authorName' | 'chronological'): Promise<number[]> {
  if (bookIds.length < 2) return bookIds
  return (await seforimOp<{ bookIds: number[] }>('orderBooks', { bookIds, order })).bookIds
}

/** Which of the given books the main library holds and does not mark as base books (book.isBaseBook). */
export async function getNonBaseBookIds(bookIds: number[]): Promise<number[]> {
  if (bookIds.length === 0) return []
  return (await seforimOp<{ bookIds: number[] }>('getNonBaseBookIds', { bookIds })).bookIds
}

/** A folder's contents; categoryId null = the top level. */
export function getCategoryContents(categoryId: number | null): Promise<CategoryContents> {
  return seforimOp<CategoryContents>('getCategoryContents', { categoryId })
}

/** One extra book library the user added beside the main one. `problem` is empty when it can be read. */
export interface AdditionalLibrary {
  slot: number
  label: string
  path: string
  problem: string
  /** The library file names an update address and key (so it can be checked and updated). */
  hasUpdateSource: boolean
  /** The user turned automatic updates on for this library. */
  autoUpdate: boolean
}

/** The extra libraries, each with why it can't be read when it can't. */
export async function listAdditionalLibraries(): Promise<AdditionalLibrary[]> {
  return (await seforimOp<{ rows: AdditionalLibrary[] }>('listAdditionalLibraries')).rows
}

/** Adds a library file; rejects with the reason when it is not a book database. Returns the new list. */
export async function addAdditionalLibrary(path: string, label: string): Promise<AdditionalLibrary[]> {
  return (await seforimOp<{ rows: AdditionalLibrary[] }>('addAdditionalLibrary', { path, label })).rows
}

/** What "check for update" found for an extra library (nothing is downloaded or changed). */
export interface AdditionalLibraryUpdate {
  slot: number
  /** False when the library file names no update source. */
  hasUpdateSource: boolean
  installedVersion: number
  latestVersion: number
  updateAvailable: boolean
  releaseNotes: string
  fullDownloadBytes: number
  /** Bytes of the patch from the installed version; 0 when there is none. */
  patchDownloadBytes: number
  /** Empty when the check worked; else why not (network, signature, the key changed). */
  error: string
}

/** Asks the library's own signed update manifest whether a newer version exists. */
export function checkAdditionalLibraryUpdate(slot: number): Promise<AdditionalLibraryUpdate> {
  return seforimOp<AdditionalLibraryUpdate>('checkAdditionalLibraryUpdate', { slot })
}

/** Where an extra library's update stands. */
export interface AdditionalLibraryUpdateStatus {
  slot: number
  /** 'idle' | 'checking' | 'downloading-patch' | 'patching' | 'downloading' | 'unpacking' | 'verifying' | 'replacing' | 'done'
   *  ('checking' hashes the installed file to see whether the small patch applies to it). */
  phase: string
  done: number
  total: number
  /** The version now installed once the phase is 'done'. */
  version: number
  /** Empty unless the update stopped; the full reason. */
  error: string
  /** Why the patch could not be used and the full download was taken instead; empty otherwise. */
  patchFallbackReason: string
  /** When the update gave the library's lines new ids: the lines whose highlights, notes and bookmarks followed
   *  them, and the lines of a book no longer in the library whose rows were left as they were. */
  movedLines: number
  unmatchedLines: number
}

/** Starts installing the newer version in the background (the service downloads, verifies, replaces). */
export function startAdditionalLibraryUpdate(slot: number): Promise<AdditionalLibraryUpdateStatus> {
  return seforimOp<AdditionalLibraryUpdateStatus>('startAdditionalLibraryUpdate', { slot })
}

/** Progress of the update the service is running for this library. */
export function additionalLibraryUpdateStatus(slot: number): Promise<AdditionalLibraryUpdateStatus> {
  return seforimOp<AdditionalLibraryUpdateStatus>('additionalLibraryUpdateStatus', { slot })
}

/** Turns automatic updates on or off for one library (only possible when it has an update address). Returns the new list. */
export async function setAdditionalLibraryAutoUpdate(slot: number, enabled: boolean): Promise<AdditionalLibrary[]> {
  return (await seforimOp<{ rows: AdditionalLibrary[] }>('setAdditionalLibraryAutoUpdate', { slot, enabled })).rows
}

/** Renames the library's badge (the short tag shown after a book's title). Returns the new list. */
export async function renameAdditionalLibrary(slot: number, label: string): Promise<AdditionalLibrary[]> {
  return (await seforimOp<{ rows: AdditionalLibrary[] }>('renameAdditionalLibrary', { slot, label })).rows
}

/** Removes the library in this slot (its slot is never reused). Returns the new list. */
export async function removeAdditionalLibrary(slot: number): Promise<AdditionalLibrary[]> {
  return (await seforimOp<{ rows: AdditionalLibrary[] }>('removeAdditionalLibrary', { slot })).rows
}

export interface LibraryUserDataCounts { highlights: number; notes: number; bookmarks: number; editions: number }

/** What the user has (highlights, notes, bookmarks, editions) on the books of an extra library. */
export async function countAdditionalLibraryUserData(slot: number): Promise<LibraryUserDataCounts> {
  return seforimOp<LibraryUserDataCounts>('countAdditionalLibraryUserData', { slot })
}

/** Deletes the user's highlights, notes, bookmarks and editions on the books of an extra library. */
export async function deleteAdditionalLibraryUserData(slot: number): Promise<void> {
  await seforimOp<boolean>('deleteAdditionalLibraryUserData', { slot })
}

/** A category's ancestors and itself, root first. */
export async function getCategoryChain(categoryId: number): Promise<CategoryChainStep[]> {
  return (await seforimOp<{ rows: CategoryChainStep[] }>('getCategoryChain', { categoryId })).rows
}

/** getCategoryChain for many ids in one call: result[i] is categoryIds[i]'s chain. */
export async function getCategoryChains(categoryIds: number[]): Promise<CategoryChainStep[][]> {
  if (categoryIds.length === 0) return []
  return (await seforimOp<{ chains: CategoryChainStep[][] }>('getCategoryChains', { categoryIds })).chains
}

/**
 * How far a path of catalog titles walks the catalog (folders by exact title, then a book filed in
 * the folder reached). matchedDepth = titles consumed; bookId set = the walk ended on a book.
 */
export interface CatalogPathMatch { categoryId?: number | null; bookId?: number | null; matchedDepth: number }

export function resolveCatalogPath(titles: string[]): Promise<CatalogPathMatch> {
  return seforimOp<CatalogPathMatch>('resolveCatalogPath', { titles })
}

/** A book's category ids, root first (the orphan folder -999999 for a book without a category). */
export interface BookCategoryChain { bookId: number; categoryIds: number[] }
/** A selection rule: a category (-1 = the whole library) or a book set checked/unchecked. */
export interface BookSelectionRule { categoryId?: number | null; bookId?: number | null; checked: boolean }

/** The category chains of the given books; ids the library does not have are absent. */
export async function getBookCategoryChains(bookIds: number[]): Promise<BookCategoryChain[]> {
  if (!bookIds.length) return []
  return (await seforimOp<{ rows: BookCategoryChain[] }>('getBookCategoryChains', { bookIds })).rows
}

/** The given books the rules keep (deepest rule wins: book, then deepest category, then library). */
export async function filterBooksBySelection(bookIds: number[], rules: BookSelectionRule[]): Promise<number[]> {
  if (!bookIds.length) return []
  return (await seforimOp<{ bookIds: number[] }>('filterBooksBySelection', { bookIds, rules })).bookIds
}

/**
 * True when every book of `scope` (its rules, narrowed to its '@' books) lies inside one of
 * `outers` - the scopes a full-text search already holds: a filter change that only narrows.
 */
export async function isScopeWithin(
  scope: { rules: BookSelectionRule[], atBookIds: number[] | null },
  outers: { rules: BookSelectionRule[], atBookIds: number[] | null }[],
): Promise<boolean> {
  if (outers.some((o) => !o.rules.length && !o.atBookIds)) return true   // one of them is everything
  return (await seforimOp<{ within: boolean }>('isSelectionWithin', {
    rules: scope.rules,
    atBookIds: scope.atBookIds,
    outers: outers.map((o) => ({ selection: o.rules, atBookIds: o.atBookIds })),
  })).within
}

/** Held results' lines rebuilt under other settings, no search (see FtsEvaluateResult). */
export async function ftsEvaluateLines(args: {
  query: string, lineIds: number[], maxWordDistance: number, requireOrdered: boolean, contextWords: number,
}): Promise<{ hits: import('@/features/full-text-search/fullTextSearchTypes').FullTextSearchResult[], terms: string[] }> {
  return serviceCall('ftsEvaluateLines', args)
}

/** Title and catalog path of the given books; ids the library does not have are absent. */
export async function getBookSummaries(bookIds: number[]): Promise<BookSummary[]> {
  if (!bookIds.length) return []
  return (await seforimOp<{ rows: BookSummary[] }>('getBookSummaries', { bookIds })).rows
}

/** Catalog books whose title contains `query` - or, with `prefix`, starts with it - (exact, case-sensitive; '' = all), in catalog tree order, at most `limit` (<= 200). Hidden shelf excluded. */
export async function findCatalogBooks(query: string, limit: number, prefix = false): Promise<{ id: number; title: string }[]> {
  return (await seforimOp<{ rows: { id: number; title: string }[] }>('findCatalogBooks', { query, limit, prefix })).rows
}

/** One catalog book by id, or else by exact title (first in catalog tree order); null when missing or on the hidden shelf. */
export async function resolveCatalogBook(bookId: number | null, title: string | null): Promise<BookSummary | null> {
  return (await seforimOp<{ book?: BookSummary | null }>('resolveCatalogBook', { bookId, title })).book ?? null
}

/** A book in the nested catalog tree (Otzaria add-in getTree shape); author null when it has none. */
export interface CatalogTreeBook { id: number; bookId: string; title: string; type: string; author?: string | null }
/** One folder of the nested catalog tree; path is the '/'-joined titles from the top ('' = the whole library). */
export interface CatalogTreeNode { title: string; path: string; categories: CatalogTreeNode[]; books: CatalogTreeBook[] }

/** The nested catalog tree: the whole library (path '') or the subtree at `path`; null when no folder has that path. */
export async function getCatalogTree(path: string, includeBooks: boolean): Promise<CatalogTreeNode | null> {
  return (await seforimOp<{ tree?: CatalogTreeNode | null }>('getCatalogTree', { path, includeBooks })).tree ?? null
}

/** Where each line is (its book and lineIndex), in one call; an id with no line is absent. */
export async function getLinePositions(lineIds: number[]): Promise<Map<number, { bookId: number; lineIndex: number }>> {
  if (!lineIds.length) return new Map()
  const { rows } = await seforimOp<{ rows: { lineId: number; bookId: number; lineIndex: number }[] }>('getLinePositions', { lineIds })
  return new Map(rows.map((r) => [r.lineId, { bookId: r.bookId, lineIndex: r.lineIndex }]))
}

/** Where one line is; undefined when there is no such line. */
export async function getLinePosition(lineId: number): Promise<{ bookId: number; lineIndex: number } | undefined> {
  return (await getLinePositions([lineId])).get(lineId)
}

// ── Dictionary sources in the seforim DB (מצודת ציון, מלבי״ם, מנחם, ערוך) ──────

/**
 * Library books by name, matched in the service (folded titles, optional category path).
 * One group of names per wanted book, tried in order; the result has one id per group, 0 = none.
 */
export async function findBooksByName(groups: Array<Array<{ title: string; section?: string }>>): Promise<number[]> {
  return (await seforimOp<{ bookIds: number[] }>('findBooksByName', { groups })).bookIds
}

// ── Error-report provenance ──────────────────────────────────────────────────

/**
 * Which upstream corpus this book was built from, e.g. 'Sefaria', 'DictaToOtzaria'.
 *
 * undefined when the book or its source row is missing. Callers send the NAME and
 * never the id: `source.id` differs between the seforim databases in use here (id 3
 * is pninimToOtzaria in one and DictaToOtzaria in the other), so an id would identify
 * a different corpus depending on which library the reader happens to have open.
 */
export async function getBookSourceName(bookId: number): Promise<string | undefined> {
  if (bookId <= 0) return undefined
  return (await seforimOp<{ rows: { sourceName: string }[] }>('getBookSourceName', { bookId })).rows[0]?.sourceName
}

// No "does this DB carry schema_meta" flag here any more. The old one could only ever be set
// to true, because a missing table made the SQL throw; now C# answers an absent table with an
// empty list, so a page-side flag would latch FALSE and never re-ask — wrong the moment the
// user swaps to a library that does carry it. C# probes once per database and caches it.

/**
 * The library build identifier — `schema_meta.db_version`. undefined when the database
 * does not carry the table or the row.
 *
 * STAMPING ONLY. Schema detection goes by table structure and must never consult this;
 * see the WHY NOT READ schema_meta note in SeforimDbSchema.cs. The two databases in use
 * here report '1' and '31', which is precisely why a report needs to say which it was.
 */
export async function getLibraryDbVersion(): Promise<string | undefined> {
  try {
    return (await seforimOp<{ rows: { value: string }[] }>('getLibraryDbVersion')).rows[0]?.value
  } catch {
    // Not ready. undefined means "could not identify the build", which is also what a library
    // without schema_meta answers — nothing downstream distinguishes them.
    return undefined
  }
}

/**
 * One line's canonical reference and stored text, for checking that what the reader
 * saw still matches the library before a proposed correction is allowed to travel.
 */
export async function getLineRefAndContent(
  bookId: number, lineIndex: number,
): Promise<{ id: number; lineIndex: number; heRef: string | null; content: string } | undefined> {
  if (bookId <= 0 || lineIndex < 0) return undefined
  type Row = { id: number; lineIndex: number; heRef: string | null; content: string }
  return (await seforimOp<{ rows: Row[] }>('getLineRefAndContent', { bookId, lineIndex })).rows[0]
}

