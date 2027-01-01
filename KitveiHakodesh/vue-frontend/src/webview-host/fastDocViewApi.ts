/**
 * The FastDocView service ops: a Word-family / text document read in windows of blocks,
 * never whole. The contract is documented in features/fast-doc-view/README.md - the C#
 * side (Core FastDocView + one Dispatcher case per op) must match it exactly.
 */
import { serviceCall, serviceGetUrl } from './serviceClient'
import { clickedWindow } from './serviceReplyBuffer'
import { logged } from '@/utils/errorLog'

/** What `fastDocViewOpen` returns: the document's identity for every later call, and its shape. */
export interface FastDocViewSummary {
  documentId: string
  /** The scroller's row count: the blocks known so far. While the index is still being
   *  built (first open of a big file) it only grows - it is never an estimate. */
  blockCount: number
  /** Blocks the index has found so far (= blockCount). */
  knownBlockCount: number
  isIndexComplete: boolean
  /** Blocks whose section is final while the index builds (.docx reads a section's page setup at its end). */
  settledBlockCount?: number
  isRightToLeft: boolean
  /** CSS for the rendered blocks; scoped under the page's content root before use. */
  stylesheet: string
  headingCount: number
  footnoteCount: number
  endnoteCount: number
  /** The title the file declares itself (a Torat Emet book name); absent when it has none. */
  title?: string | null
  /** Page text width per section known so far, so the first paint already has the margins. */
  sections?: FastDocViewSection[]
  /** The version of `sections` (1 at the open, +1 per change); a scan takes it back so it sends only newer sections. */
  sectionsVersion?: number
  /** The copy's version (FastDocViewBlocks) now: 0 at an open; a save's copy goes on with the count (the same blocks). */
  version: number
  /** The file a .docx copy reads: the same in another opening, the same file. None: another format, or its index is not made yet. */
  fileStamp?: string | null
  /** The page cancelled the open before it finished: nothing opened (the service's quiet answer to a cancel). */
  cancelled?: boolean
}

/** An open the page itself cancelled (another file, the tab went away): no failure, and nobody waits for it any more. */
export class FastDocViewOpenCancelledError extends Error {}

/**
 * What `fastDocViewProperties` returns: the properties the file stores about itself (as Word's File > Info shows
 * them) plus its size and file-system dates. Absent values are left out. Dates are ISO texts: ending in "Z" for a
 * known moment, without a zone for a wall-clock time the file stores.
 */
export interface FastDocViewProperties {
  title?: string | null
  subject?: string | null
  keywords?: string | null
  category?: string | null
  comments?: string | null
  contentStatus?: string | null
  author?: string | null
  lastModifiedBy?: string | null
  company?: string | null
  manager?: string | null
  revision?: string | null
  application?: string | null
  template?: string | null
  created?: string | null
  modified?: string | null
  lastPrinted?: string | null
  pages?: number | null
  words?: number | null
  characters?: number | null
  charactersWithSpaces?: number | null
  lines?: number | null
  paragraphs?: number | null
  totalEditingMinutes?: number | null
  fileSize?: number | null
  fileCreated?: string | null
  fileModified?: string | null
}

export interface FastDocViewNote {
  kind: 'footnote' | 'endnote'
  number: number
  /** The mark as the document shows it (a custom mark, or the number in its format). */
  label: string
  html: string
  /** Drawn before the index was final with something only the final index knows (a field, a numbering
   * format): fetched again (and searched again by the notes search) once the index is complete. */
  provisional?: boolean
  /** A field in its text read the body (REF ...). Told with the text (`notes`), never with a block's note keys. */
  readsOtherBlocks?: boolean
}

export interface FastDocViewBlock {
  index: number
  kind: string
  html: string
  /** The block's notes, in reference order. The app's service sends their keys only (`html` empty): the HTML comes from
   * `notes` (the page's notes cache); the DevServer rig may still fill it. */
  notes: FastDocViewNote[]
  /** Drawn before the index was final with something only the final index knows (an .odt connector
   * glued to shapes in other blocks): fetched again once the index is complete. */
  provisional?: boolean
  /** The list its label is counted in (null: no number), and the levels, a bit each, whose numbers the label shows. */
  list?: number | null
  levels?: number
  /** A field in it read other blocks. With the list: what an edit elsewhere is checked against (isReached). */
  readsOtherBlocks?: boolean
  /** `html` is the page's own drawing of a format (useFastDocViewDocument.ts drawFormatLocally); never the service's word. */
  isDrawnHere?: boolean
  /** A counted field (SEQ, AUTONUM, LISTNUM) in it. */
  showsCounter?: boolean
}

/** What `fastDocViewScan` returns: the index state after one more building step. */
export interface FastDocViewScanState {
  knownBlockCount: number
  isIndexComplete: boolean
  /** Blocks whose section is final while the index builds (.docx reads a section's page setup at its end). */
  settledBlockCount?: number
  /** Note counts grow with the index, like the block count. */
  footnoteCount: number
  endnoteCount: number
  /** Page text width per section known so far - a scan can find new sections. Empty when the caller already holds
   * `sectionsVersion` (keep the sections already held). */
  sections?: FastDocViewSection[]
  /** The version of the copy's current sections: every view of a shared copy passes back the one it holds. */
  sectionsVersion?: number
}

export interface FastDocViewHeading {
  blockIndex: number
  level: number
  text: string
}

/**
 * One bounded search step: hit blocks of the scanned range (ascending) with, parallel to them, how
 * many times the query occurs in each; where to continue (-1 = end).
 */
export interface FastDocViewSearchStep {
  /** The words a query language matched in this step's hit blocks (wildcards, fuzzy, grammatical forms...): what the page marks. Absent for a plain search. */
  words?: string[]
  /** True when a query language matched this step (the page marks `words`, never the typed text). */
  language?: boolean
  hitBlocks: number[]
  hitCounts: number[]
  nextBlock: number
  reachedEnd: boolean
  /**
   * Scanned blocks whose text used what only the final index knows (a field reading the partial index, a web-archive
   * rule needing an end not indexed yet - the facts that make a fetched block provisional): searched again once the
   * index is complete, their hits replaced. Absent or empty on a complete index.
   */
  provisionalBlocks?: number[]
}

/** The query language's options (the library search's wildcards, fuzzy words, several words...): how far apart the words may be, and in what order. */
export interface FastDocViewSearchLanguage {
  maxWordDistance: number
  requireOrdered: boolean
}

/** A run of blocks at one page text width (a Word section); twips = 1/1440 inch. */
export interface FastDocViewSection {
  firstBlockIndex: number
  textWidthTwips: number
  /** The page's top / bottom margin (twips); -1 = not known. */
  topMarginTwips: number
  bottomMarginTwips: number
}

/** Everything the page needs from the service - injectable so the composable is testable. */
/** What `fastDocViewBlocks` returns. */
export interface FastDocViewBlocks {
  /**
   * How many changes the service's open copy had when the blocks were read (VS Code: ITextModel.getVersionId): they hold exactly the
   * edits whose version (FastDocViewEditResult.version) is no higher. Each open copy counts its own.
   */
  version: number
  /** How many blocks the document had then (the ones known so far while its index builds). */
  blockCount: number
  blocks: FastDocViewBlock[]
}

export interface FastDocViewApi {
  /** `openId`: the page's id for this open, so `cancelOpen` can stop it while it runs. */
  open(path: string, openId?: string): Promise<FastDocViewSummary>
  /**
   * Stops the service's work on a running open (the tab closed, or another file opened before it returned);
   * the open then fails with FastDocViewOpenCancelledError (no console error) and nothing stays open. Optional: a host without it lets the open finish.
   */
  cancelOpen?(openId: string): Promise<void>
  blocks(documentId: string, first: number, count: number): Promise<FastDocViewBlocks>
  headings(documentId: string): Promise<FastDocViewHeading[]>
  /** Notes [first, first + count) in body order (the notes pane's own windows over every note); at most 100. */
  notes(documentId: string, first: number, count: number): Promise<FastDocViewNote[]>
  /** One Int32 per known note from note `first` on (body order; default 0): the block holding its reference. Grows with the index. */
  noteBlocks(documentId: string, first?: number): Promise<Int32Array>
  /**
   * Searches up to `maxBlocks` blocks from `fromBlock` (block indexes + match counts only; book-view
   * normalisation). The blocks' OWN text: a footnote's or endnote's text is never counted here.
   * `phrase`: plain text of several words is matched in order, next to each other, whatever punctuation is between (searchPhrase.ts).
   */
  search(documentId: string, query: string, matchCase: boolean, fromBlock: number, maxBlocks: number, language?: FastDocViewSearchLanguage | null, phrase?: boolean): Promise<FastDocViewSearchStep>
  /**
   * A plain search over the listed blocks only (ascending; at most FAST_DOC_VIEW_SEARCH_BLOCK_LIST_MAX per call): the
   * previous query's hit blocks, for a query typed on from it. Optional: a host without it narrows run by run.
   */
  searchBlocks?(documentId: string, query: string, matchCase: boolean, blocks: readonly number[], phrase?: boolean): Promise<FastDocViewSearchStep>
  /**
   * Searches the NOTES - footnotes and endnotes, separately from the text (as the book view's
   * commentary panel search is separate from its lines): up to `maxNotes` notes from `fromNote`, in
   * the notes pane's own order. `hitBlocks` are note indexes; `nextBlock` the next note to continue from.
   */
  searchNotes(documentId: string, query: string, matchCase: boolean, fromNote: number, maxNotes: number, language?: FastDocViewSearchLanguage | null, phrase?: boolean): Promise<FastDocViewSearchStep>
  /** The block holding bookmark `name` (an internal link's target), or null when there is none. */
  bookmark(documentId: string, name: string): Promise<number | null>
  /** A Torat Emet cross-book link: the file of the book named `bookName` (or with `uniqueId`) in the library of `fromPath` (null: no such book). */
  toratEmetLinkTarget(fromPath: string, bookName: string, uniqueId?: number): Promise<string | null>
  /** Page text width per section, in block order (the known ones while the index builds). */
  sections(documentId: string): Promise<FastDocViewSection[]>
  /** One weight (estimated text length) per block. */
  weights(documentId: string): Promise<Int32Array>
  /** Builds `blocks` more of the index (renders nothing) and returns the new state; its sections only when they are
   * newer than `sectionsVersion` (the version the caller holds; 0 or absent = none). */
  scan(documentId: string, blocks: number, sectionsVersion?: number): Promise<FastDocViewScanState>
  /**
   * An <img> source for picture `pictureId` (a block's `data-word-picture`): a URL the browser
   * fetches when the image comes into view (dev: the service's GET endpoint), or an object URL
   * of the bytes read through the service (hosted). One picture per call - pictures never travel
   * inside the block HTML. Object URLs (`blob:`) are the caller's to revoke. Null when the
   * document has no such picture, or is no longer open (hosted: the service answers empty).
   */
  pictureSource(documentId: string, pictureId: string): Promise<string | null>
  close(documentId: string): Promise<void>
  /** Waits for another program to change the file: true once it did (and nothing here is unsaved), false after a while without. `seen`: the stamp of a change told already, not told again. Optional: a host without it is not told. */
  watchFile?(documentId: string, seen: string, signal: AbortSignal): Promise<{ changed: boolean; stamp: string }>
  /** The paged view (optional: a host without it shows no pages): every section's page setup, in block order. */
  pageSections?(documentId: string): Promise<FastDocViewPageSection[]>
  /** The paged view: one header / footer story's HTML ('' when unknown). */
  headerFooter?(documentId: string, story: number): Promise<string>
  /** The paged view: the saved page index of this file as it is now (empty when none; saved beside the lines index). */
  pagedLayout?(documentId: string, key: string): Promise<Uint8Array>
  /** The paged view: saves the finished page index (the paginator's compact bytes). */
  savePagedLayout?(documentId: string, key: string, data: Uint8Array): Promise<void>
  /** The paged view: one byte per known note (body order), 0 footnote, 1 endnote. */
  noteKinds?(documentId: string): Promise<Uint8Array>
  /** The document's properties, read when the details dialog opens. Optional: a host without it shows only what the summary knows. */
  properties?(documentId: string): Promise<FastDocViewProperties | null>
}

/** The paged view's page setup of one section (FastDocView's WordDocumentSection; twips, -1 = not known). */
export interface FastDocViewPageSection {
  firstBlockIndex: number
  textWidthTwips: number
  columnLeftTwips: number
  topMarginTwips: number
  bottomMarginTwips: number
  pageWidthTwips: number
  pageHeightTwips: number
  columnCount: number
  columnSpacingTwips: number
  hasColumnSeparator: boolean
  start: 'Unknown' | 'NextPage' | 'Continuous' | 'EvenPage' | 'OddPage' | 'NextColumn'
  isRightToLeft: boolean
  hasTitlePage: boolean
  isColumnBalanceOff: boolean
  headerDistanceTwips: number
  footerDistanceTwips: number
  pageNumberStart: number
  pageNumberFormat?: string | null
  headers: { headerDefault: number; headerFirst: number; headerEven: number; footerDefault: number; footerFirst: number; footerEven: number }
  hasEvenAndOddHeaders: boolean
  /** Even pages swap the left and right margins (.docx settings w:mirrorMargins). */
  hasMirrorMargins?: boolean
  /** Two paragraphs the larger of space after / before apart (FastDocView IWordDocumentWithParagraphSpacing). */
  usesLargerParagraphSpacing?: boolean
  /** Where the section's text sits between the margins (.docx w:vAlign): 'Top', 'Center', 'Bottom', 'Justified'. */
  verticalAlignment?: string
  /** The page border (.docx w:pgBorders); null = none. */
  pageBorders?: {
    top?: FastDocViewPageBorderSide | null; left?: FastDocViewPageBorderSide | null; bottom?: FastDocViewPageBorderSide | null; right?: FastDocViewPageBorderSide | null
    isFromPageEdge: boolean
    display?: string
  } | null
  /** Footnotes numbered again on every page (w:numRestart="eachPage"); null = the numbers the library drew. */
  pageFootnotes?: { format: string; start: number } | null
}

/** What `fastDocViewPicture` returns: one picture's bytes. */
interface FastDocViewPictureReply {
  contentType: string
  bytes: Uint8Array
}

/** The service's GET path for one picture (HttpHostServer: the open document id is the capability). */
export function fastDocViewPicturePath(documentId: string, pictureId: string): string {
  return `/fast-doc-view-picture/${encodeURIComponent(documentId)}/${encodeURIComponent(pictureId)}`
}

/**
 * The service's error text when the file changed on disk since it was opened (or the
 * document id is no longer open): the page reopens and asks again.
 */
export const FAST_DOC_VIEW_SOURCE_CHANGED = 'FastDocViewSourceChanged'

export function isFastDocViewSourceChangedError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes(FAST_DOC_VIEW_SOURCE_CHANGED)
}

/** That error for an id the service does not know: it was started again (WordWindowedDocumentSet.Use), the file may be as it was. */
export const isFastDocViewNotOpenError = (error: unknown) => (error instanceof Error ? error.message : String(error)).includes(`${FAST_DOC_VIEW_SOURCE_CHANGED}: the document is not open`)

/**
 * The service's error text when the library could not open the file:
 * "FastDocViewOpenFailed:<code>: detail" (Core FastDocViewOpenFailedException). The page shows
 * its own translated message for the code; the detail stays as a secondary line.
 */
export const FAST_DOC_VIEW_OPEN_FAILED = 'FastDocViewOpenFailed'
export const FAST_DOC_VIEW_OPEN_FAILURE_CODES = ['encrypted', 'corrupt', 'online-only', 'not-found', 'unsupported', 'access-denied'] as const
export type FastDocViewOpenFailureCode = (typeof FAST_DOC_VIEW_OPEN_FAILURE_CODES)[number]

/** The open-failure code and the raw detail, or null when the error carries no known code. */
export function parseFastDocViewOpenFailure(error: unknown): { code: FastDocViewOpenFailureCode; detail: string } | null {
  const message = error instanceof Error ? error.message : String(error)
  const match = /FastDocViewOpenFailed:([a-z-]+):\s*([\s\S]*)/.exec(message)
  if (!match) return null
  const code = match[1] as FastDocViewOpenFailureCode
  if (!FAST_DOC_VIEW_OPEN_FAILURE_CODES.includes(code)) return null
  return { code, detail: match[2]!.trim() }
}

/** Little-endian Int32 per block, from the raw bytes the service sends. */
export function decodeFastDocViewWeights(bytes: Uint8Array | ArrayLike<number> | null | undefined): Int32Array {
  if (!bytes) return new Int32Array(0)
  const array = bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes)
  const count = Math.floor(array.byteLength / 4)
  const view = new DataView(array.buffer, array.byteOffset, count * 4)
  const weights = new Int32Array(count)
  for (let index = 0; index < count; index++) weights[index] = view.getInt32(index * 4, true)
  return weights
}

/** Each open copy's calls still running: its close waits for them, so none lands on a closed copy ("not open"). */
const callsByDocument = new Map<string, Set<Promise<unknown>>>()
function onDocument<T>(documentId: string, call: Promise<T>): Promise<T> {
  let calls = callsByDocument.get(documentId)
  if (!calls) callsByDocument.set(documentId, (calls = new Set()))
  const running = calls
  running.add(call)
  const done = () => {
    running.delete(call)
    if (!running.size && callsByDocument.get(documentId) === running) callsByDocument.delete(documentId)
  }
  void call.then(done, done)
  return call
}

const serviceFastDocViewApi: FastDocViewApi = {
  open: async (path, openId) => {
    const summary = await serviceCall<FastDocViewSummary>('fastDocViewOpen', { path, openId })
    if (summary.cancelled) throw new FastDocViewOpenCancelledError(`FastDocView: the open of ${path} was cancelled`)
    return summary
  },
  cancelOpen: async (openId) => {
    await serviceCall('fastDocViewCancelOpen', { openId })
  },
  blocks: async (documentId, first, count) =>
    await serviceCall<FastDocViewBlocks>('fastDocViewBlocks', { documentId, first, count }, undefined, { frameOf: clickedWindow() }),
  notes: async (documentId, first, count) =>
    (await serviceCall<FastDocViewNote[]>('fastDocViewNotes', { documentId, first, count })) ?? [],
  noteBlocks: async (documentId, first = 0) =>
    decodeFastDocViewWeights(await serviceCall<Uint8Array>('fastDocViewNoteBlocks', { documentId, first })),
  headings: async (documentId) =>
    (await serviceCall<FastDocViewHeading[]>('fastDocViewHeadings', { documentId })) ?? [],
  search: async (documentId, query, matchCase, fromBlock, maxBlocks, language, phrase = false) =>
    (await serviceCall<FastDocViewSearchStep>('fastDocViewSearch', { documentId, query, matchCase, fromBlock, maxBlocks, language: !!language, maxWordDistance: language?.maxWordDistance, requireOrdered: language?.requireOrdered ?? false, phrase })) ??
    { hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true },
  searchBlocks: async (documentId, query, matchCase, blocks, phrase = false) =>
    (await serviceCall<FastDocViewSearchStep>('fastDocViewSearchBlocks', { documentId, query, matchCase, blocks: [...blocks], phrase })) ??
    { hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true },
  searchNotes: async (documentId, query, matchCase, fromNote, maxNotes, language, phrase = false) =>
    (await serviceCall<FastDocViewSearchStep>('fastDocViewSearchNotes', { documentId, query, matchCase, fromNote, maxNotes, language: !!language, maxWordDistance: language?.maxWordDistance, requireOrdered: language?.requireOrdered ?? false, phrase })) ??
    { hitBlocks: [], hitCounts: [], nextBlock: -1, reachedEnd: true },
  bookmark: async (documentId, name) =>
    (await serviceCall<{ blockIndex?: number | null }>('fastDocViewBookmark', { documentId, name }))?.blockIndex ?? null,
  toratEmetLinkTarget: async (fromPath, bookName, uniqueId) =>
    (await serviceCall<{ path?: string | null }>('toratEmetLinkTarget', { fromPath, bookName, uniqueId: uniqueId ?? 0 }))?.path ?? null,
  sections: async (documentId) =>
    (await serviceCall<FastDocViewSection[]>('fastDocViewSections', { documentId })) ?? [],
  weights: async (documentId) =>
    decodeFastDocViewWeights(await serviceCall<Uint8Array>('fastDocViewWeights', { documentId })),
  scan: (documentId, blocks, sectionsVersion) =>
    serviceCall<FastDocViewScanState>('fastDocViewScan', { documentId, blocks, sectionsVersion: sectionsVersion ?? 0 }),
  pictureSource: async (documentId, pictureId) => {
    const url = await serviceGetUrl(fastDocViewPicturePath(documentId, pictureId))
    if (url) return url
    const reply = await serviceCall<FastDocViewPictureReply | undefined>('fastDocViewPicture', { documentId, pictureId })
    if (!reply?.bytes?.length) return null
    return URL.createObjectURL(new Blob([reply.bytes as BlobPart], { type: reply.contentType }))
  },
  close: (documentId) => {
    // A call sent before the close but answered after it would fail ("not open"): the copy closes once they have
    // landed. Nobody waits for that: the next open goes on at once (every open is a new id, so a late close
    // never reaches it), and a slow or stuck call delays only this close.
    const running = [...(callsByDocument.get(documentId) ?? [])]
    void Promise.allSettled(running)
      .then(() => serviceCall('fastDocViewClose', { documentId }))
      .catch(logged('fastDocViewApi: close'))
    return Promise.resolve()
  },
  watchFile: (documentId, seen, signal) =>
    serviceCall<{ changed: boolean; stamp: string }>('fastDocViewWatch', { documentId, seen }, signal, { background: true }),
  properties: async (documentId) =>
    (await serviceCall<FastDocViewProperties>('fastDocViewProperties', { documentId })) ?? null,
  pageSections: async (documentId) =>
    (await serviceCall<FastDocViewPageSection[]>('fastDocViewPageSections', { documentId })) ?? [],
  headerFooter: async (documentId, story) =>
    (await serviceCall<{ html?: string }>('fastDocViewHeaderFooter', { documentId, story }))?.html ?? '',
  pagedLayout: async (documentId, key) =>
    (await serviceCall<{ data?: Uint8Array }>('fastDocViewPagedLayoutLoad', { documentId, key }))?.data ?? new Uint8Array(0),
  savePagedLayout: async (documentId, key, data) => {
    await serviceCall('fastDocViewPagedLayoutSave', { documentId, key, data })
  },
  noteKinds: async (documentId) =>
    (await serviceCall<Uint8Array>('fastDocViewNoteKinds', { documentId })) ?? new Uint8Array(0),
}

/** The calls that take no open copy's id (or end it): not tracked. Every other method's FIRST argument must be a
 * document id - a new method that takes something else first belongs here. `watchFile` waits long: a close does not wait for it. */
const UNTRACKED = new Set<keyof FastDocViewApi>(['open', 'cancelOpen', 'toratEmetLinkTarget', 'close', 'watchFile'])

export const fastDocViewApi: FastDocViewApi = Object.fromEntries(
  Object.entries(serviceFastDocViewApi).map(([name, call]) => [
    name,
    UNTRACKED.has(name as keyof FastDocViewApi)
      ? call
      : (documentId: string, ...rest: unknown[]) => onDocument(documentId, (call as (...args: unknown[]) => Promise<unknown>)(documentId, ...rest)),
  ]),
) as unknown as FastDocViewApi

/** One side of a page border: line style, width in eighths of a point, colour (RRGGBB, null = auto), distance in points. */
export interface FastDocViewPageBorderSide { style: string; widthEighths: number; color?: string | null; spacePoints: number }
