import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch, type Ref } from 'vue'
import { getCommentaryFilterGroups, getCommentaryGroupDetails, getCommentaryRows, getCommentaryWindow } from '@/webview-host/seforimApi'
import type { CommentaryUserAnnotations } from './commentaryUserAnnotations'
import type {
  BookProtection, CommentaryCheckFilterArgs, CommentaryGroupDetails, CommentaryGroupHead, CommentaryGroupRangeArgs,
  CommentaryPanelListArgs, CommentaryRowsAnswer, CommentarySelectionArgs,
} from '@/webview-host/queries.types'
import { getPrimaryConnectionType, isStaticFilterConnectionType } from './commentaryConnectionTypes'
import { logged } from '@/utils/errorLog'

export interface CommentaryLine {
  lineId: number
  lineIndex: number
  content: string
  /** The text has arrived (a line placed by an ids-only read has none yet). */
  hasText: boolean
}

/**
 * One group of a panel's list. Core sends every group as METADATA only (book, type, line
 * count: what the scroller sizes the list by); the header's details and the lines arrive by
 * window as the scroller reaches them. `lines` is SPARSE: lines[position] exists once a window
 * brought it.
 */
export interface CommentaryGroup {
  bookId: number
  /** The group's canonical connection type (SOURCE, TARGUM, COMMENTARY, ...). */
  type: string
  lineCount: number
  /** The panel's commentator has no line here: its one row is the "no text" row. */
  placeholder: boolean
  /** The details below have arrived. */
  detailsLoaded: boolean
  bookTitle: string
  /** The book's own title, with its "על" (bookTitle drops it): where there is room, e.g. the commentator picker. */
  fullTitle?: string
  path: string
  /** The book's authors, ', '-joined (the commentator picker matches them); undefined = not read yet, '' = none. */
  authors?: string
  connectionTypes: string[]
  category?: string
  sectionLabel?: string
  subSectionLabel?: string
  /** The chapter path beside the title in the group's header, resolved by Core. */
  tocPath?: string
  /** The publisher's limits on the book (the multi-book copy check reads them); null = none. */
  protection?: BookProtection | null
  /** Line index of the group's first line (a header's link target). */
  firstLineIndex?: number
  lines: (CommentaryLine | undefined)[]
}

/**
 * Identity of a group within a load. A single book yields one group per
 * connection type / category (SOURCE, TARGUM, COMMENTARY·ראשונים …), each with
 * its own line subset — so bookId alone does NOT identify a group, and anything
 * keyed by it silently collapses those groups together.
 */
export function commentaryGroupKey(group: {
  bookId: number
  sectionLabel?: string
  subSectionLabel?: string
}): string {
  return `${group.bookId}::${group.sectionLabel ?? ''}::${group.subSectionLabel ?? ''}`
}

export {
  STATIC_FILTER_CONNECTION_TYPES,
  SECTION_LABEL_TO_CONNECTION_TYPE,
} from './commentaryConnectionTypes'

const NO_TEXT_PLACEHOLDER_CONTENT = 'אין טקסט לשורה זו'

// ── Row layout: each group is its header row, then its line rows ──────────────

/** Where every group's header row is, from the line counts alone (metadata). */
export interface CommentaryLayout {
  headerRows: number[]
  count: number
}

export function commentaryLayoutOf(groups: CommentaryGroup[]): CommentaryLayout {
  const headerRows = new Array<number>(groups.length)
  let count = 0
  for (let i = 0; i < groups.length; i++) {
    headerRows[i] = count
    count += 1 + groups[i]!.lineCount
  }
  return { headerRows, count }
}

/** Index of the group a row belongs to (the last header at or above it); -1 for none. */
export function groupIndexAtRow(layout: CommentaryLayout, row: number): number {
  const headers = layout.headerRows
  let low = 0
  let high = headers.length - 1
  let found = -1
  while (low <= high) {
    const mid = (low + high) >> 1
    if (headers[mid]! <= row) { found = mid; low = mid + 1 } else high = mid - 1
  }
  return found
}

function newGroup(head: CommentaryGroupHead): CommentaryGroup {
  return shallowReactive<CommentaryGroup>({
    bookId: head.bookId,
    type: head.type,
    lineCount: head.lineCount,
    placeholder: head.placeholder,
    detailsLoaded: false,
    bookTitle: '',
    path: '',
    connectionTypes: head.connectionTypes ?? [],
    lines: shallowReactive<(CommentaryLine | undefined)[]>([]),
  })
}

function applyDetails(group: CommentaryGroup, details: CommentaryGroupDetails): void {
  group.bookTitle = details.bookTitle
  group.fullTitle = details.fullTitle || details.bookTitle
  group.path = details.path
  group.connectionTypes = details.connectionTypes
  group.category = details.category
  group.sectionLabel = details.sectionLabel
  if (details.subSectionLabel != null) group.subSectionLabel = details.subSectionLabel
  if (details.tocPath) group.tocPath = details.tocPath
  group.protection = details.protection ?? null
  if (details.firstLineIndex >= 0) group.firstLineIndex = details.firstLineIndex
  group.detailsLoaded = true
}

/** A filter-tree group (details, no lines). */
function detailedGroup(details: Omit<CommentaryGroupDetails, 'groupIndex' | 'type' | 'lineCount' | 'placeholder' | 'tocPath' | 'firstLineIndex'> & Partial<CommentaryGroupDetails>): CommentaryGroup {
  const group = newGroup({ bookId: details.bookId, type: details.type ?? '', lineCount: details.lineCount ?? 0, placeholder: details.placeholder ?? false, connectionTypes: details.connectionTypes })
  applyDetails(group, { groupIndex: -1, type: '', lineCount: 0, placeholder: false, tocPath: '', firstLineIndex: -1, ...details })
  return group
}

/** A book's filter-tree groups from the catalogue (no line needed), read once per book view on
 *  the first open of a filter and shared by its panels. */
export interface StaticCommentaryFilterGroups {
  groups: Readonly<Ref<CommentaryGroup[]>>
  loaded: Readonly<Ref<boolean>>
  ensure: () => Promise<void>
}

export function useStaticCommentaryFilterGroups(bookId: number | undefined): StaticCommentaryFilterGroups {
  const groups = shallowRef<CommentaryGroup[]>([])
  const loaded = ref(false)
  let pending: Promise<void> | null = null
  function ensure(): Promise<void> {
    if (bookId == null || loaded.value) return Promise.resolve()
    pending ??= getCommentaryFilterGroups(bookId)
      .then((rows) => {
        groups.value = rows.map((row) => detailedGroup({ ...row, subSectionLabel: row.subSectionLabel ?? null }))
        loaded.value = true
      })
      .catch((error) => {
        pending = null
        throw error
      })
    return pending
  }
  return { groups, loaded, ensure }
}

/** A list as installed, in ONE object: a new object is one opening (groups empty: nothing to show). */
export interface CommentaryListState {
  groups: CommentaryGroup[]
  /** Where Core opened it; `opened`: the view opened it once (an opening again starts where the reader left it). */
  start: { row: number; reason: 'saved' | 'pinned' | 'top'; opened?: boolean } | null
  generation: number
}

/** The anchor a commentary list is loaded for. */
export interface CommentaryAnchor {
  lineId: () => number | null
  lineIds: () => number[] | null
  bookId: () => number | undefined
  /** lineIds as an index range of bookId, when they are exactly one. */
  range: () => { fromIndex: number; toIndex: number } | null
}

/** What of the panel decides its list. Read at load time only (a pin moved by scrolling never reloads). */
export interface CommentaryPanelInputs {
  pinned: () => { bookId: number; sectionLabel: string; subSectionLabel: string } | null
  /** The panel knows its commentator (or that it has none): the list waits for it. */
  pinSettled: () => boolean
  /** Reactive: a change reloads the list. */
  filter: () => CommentaryCheckFilterArgs | null
  /** Reactive: the book's scanned daf is shown (its title), else null. */
  scannedDafBookTitle: () => string | null
  /** The row the panel was at, for the same list coming back. */
  savedRow: () => number | null
  /** The filter tree is open: it needs every live group's details. */
  filterOpen: () => boolean
}

/** Rows around the start row the line change's answer brings: the scroller's first window. */
export const ROWS_BEFORE = 12
export const ROWS_AFTER = 36
/** The fewest rows a scroll request reads once a range has a miss (3x the scroller's largest step). */
const MIN_FETCH_ROWS = 360
/** Lines whose text is held; past it the oldest batches not on screen are released. */
const TEXT_BUDGET = 3000
const PROTECTED_NEWEST_BATCHES = 2

/**
 * ONE panel's commentary list, windowed at every layer. A line change is one call
 * (getCommentaryWindow): the groups as metadata, the start row Core picked (the saved row of
 * the same list, the pinned commentator, else the top), and that window with its text. The
 * scroller then asks `ensureRows` for the rows it is about to mount; only a miss reads.
 */
export function useCommentary(
  anchor: CommentaryAnchor,
  panel: CommentaryPanelInputs,
  /** Where the user's notes and highlights of the fetched lines go; held while this holds the text. */
  userAnnotations: CommentaryUserAnnotations | null = null,
  /** The book's static filter groups, shared by the book view's panels. */
  staticFilter: StaticCommentaryFilterGroups = useStaticCommentaryFilterGroups(undefined),
) {
  const holder = {}
  const groups = shallowRef<CommentaryGroup[]>([])
  const layout = computed(() => commentaryLayoutOf(groups.value))
  /** Where the current list opens (Core's decision), set with the list. */
  /** The installed list as one object (groups, start, generation): what the view opens. */
  const list = shallowRef<CommentaryListState>({ groups: [], start: null, generation: 0 })
  const loading = ref(false)
  const loadError = ref(false)
  let generation = 0
  /** Installs a list: `groups` and the view's single `list` prop change together. */
  function install(built: CommentaryGroup[], start: CommentaryListState['start']) {
    groups.value = built
    list.value = { groups: built, start, generation: ++generation }
  }
  /** Every live group's details, for the filter tree (read only while it is open). */
  const liveFilterGroups = shallowRef<CommentaryGroup[]>([])
  /** liveFilterGroups is the held list's (false while unread or reading). */
  const liveFilterGroupsLoaded = ref(false)

  /** What the held list was loaded for (selection, commentator, filter): its row reads and
   *  searches send it back, so Core answers about the same list. */
  let loadedArgs: CommentaryPanelListArgs | null = null
  /** line id -> its group's book, for every line of the held list that arrived (ids only, bounded by the list). */
  const bookIdOfLineId = new Map<number, number>()
  let loadedKey: string | null = null
  /** The first line this instance was asked for: the panel's saved row belongs to its list
   *  (whatever shape its selection takes before one is installed). */
  let firstLineId: number | null = null
  let disposed = false
  /** The signature of the last list asked for (selection, filter, scanned daf, an absent commentator). */
  let requestedSignature: string | null = null
  let loadedForLineId: number | null = null
  let loadToken = 0

  function selectionOf(lineId: number): CommentarySelectionArgs {
    const bookId = anchor.bookId() ?? 0
    const range = bookId > 0 ? anchor.range() : null
    if (range) return { lineIds: [], bookId, fromIndex: range.fromIndex, toIndex: range.toIndex }
    const ids = anchor.lineIds()
    return { lineIds: ids != null && ids.length > 0 ? ids : [lineId], bookId, fromIndex: 0, toIndex: 0 }
  }
  const keyOf = (s: CommentarySelectionArgs) => `${s.bookId}|${s.fromIndex}-${s.toIndex}|${s.lineIds.join(',')}`

  // ── Text bookkeeping (bounded) ──────────────────────────────────────────────
  let textBatches: { group: CommentaryGroup; position: number }[][] = []
  let textCount = 0
  const keepByPanel = new Map<string, (row: number) => boolean>()

  function releaseAllText() {
    const ids: number[] = []
    for (const batch of textBatches) for (const { group, position } of batch) {
      const line = group.lines[position]
      if (line && line.lineId > 0) ids.push(line.lineId)
    }
    if (ids.length) userAnnotations?.release(holder, ids)
    textBatches = []
    textCount = 0
  }

  /** Writes an answer's details and rows into `list` (the list they were asked for). */
  function applyRows(list: CommentaryGroup[], answer: CommentaryRowsAnswer, withText: boolean) {
    if (disposed) return   // a read that ended after the panel went: its annotations have no holder
    for (const details of answer.details) {
      const group = list[details.groupIndex]
      if (group) applyDetails(group, details)
    }
    const batch: { group: CommentaryGroup; position: number }[] = []
    const ids: number[] = []
    for (const row of answer.rows) {
      const group = list[row.groupIndex]
      if (!group) continue
      if (row.lineId > 0) bookIdOfLineId.set(row.lineId, group.bookId)
      const content = row.lineId === -1 ? NO_TEXT_PLACEHOLDER_CONTENT : row.content ?? ''
      const existing = group.lines[row.position]
      if (existing) {
        if (withText && !existing.hasText) {
          existing.content = content
          existing.hasText = true
        } else continue
      } else {
        group.lines[row.position] = shallowReactive<CommentaryLine>({
          lineId: row.lineId, lineIndex: row.lineIndex, content: withText ? content : '', hasText: withText || row.lineId === -1,
        })
        if (!withText) continue
      }
      batch.push({ group, position: row.position })
      if (row.lineId > 0) ids.push(row.lineId)
    }
    if (withText) {
      userAnnotations?.put(holder, ids, answer.userNotes ?? [], answer.userHighlights ?? [])
      if (batch.length) {
        textBatches.push(batch)
        textCount += batch.length
      }
    }
  }

  // ── A line change: ONE call ─────────────────────────────────────────────────

  /** One shared wait for the commentator (every load waiting meanwhile shares it); stopped with the scope. */
  let pinWait: { promise: Promise<void>; stop: () => void } | null = null
  function whenPinSettled(): Promise<void> {
    if (panel.pinSettled()) return Promise.resolve()
    if (pinWait) return pinWait.promise
    let resolve!: () => void
    const promise = new Promise<void>((r) => { resolve = r })
    const stop = watch(() => panel.pinSettled(), (settled) => {
      if (!settled) return
      stop()
      pinWait = null
      resolve()
    })
    pinWait = { promise, stop }
    return promise
  }

  /**
   * One list read in flight per panel: a line change while one runs only records the newest
   * line (the running answer is dropped), and that line is read when it ends. A fast scroll
   * makes at most two reads in a row instead of one per line passed, so the service never
   * works through a backlog of lines the reader has already left.
   */
  let readRunning = false
  let nextLineId: number | null = null
  async function load(lineId: number) {
    // Another line: the filter tree's groups were read for the old one, and must not grey the
    // tree by it while this line's list is on its way (a filter reload of the same line keeps them).
    if (lineId !== loadedForLineId) {
      liveFilterToken++
      liveFilterGroups.value = []
      liveFilterGroupsLoaded.value = false
    }
    // The saved row belongs to the first line this panel was asked for, superseded or not.
    firstLineId ??= lineId
    loadedForLineId = lineId
    requestedSignature = signatureOf(lineId)
    if (readRunning) {
      nextLineId = lineId
      loadToken++
      loading.value = true
      return
    }
    readRunning = true
    try {
      await read(lineId)
    } finally {
      readRunning = false
      const next = nextLineId
      nextLineId = null
      if (next != null && next === loadedForLineId) void load(next)
    }
  }

  async function read(lineId: number) {
    const token = ++loadToken
    loading.value = true
    loadError.value = false
    try {
      await whenPinSettled()
      if (token !== loadToken) return
      const next = selectionOf(lineId)
      const key = keyOf(next)
      // The saved place belongs to the list it was saved in: the same list coming back (a
      // reload of it: the filter changed, the panel remounted) or this instance's first list.
      const savedRow = (loadedKey === null ? lineId === firstLineId : key === loadedKey) ? panel.savedRow() : null
      const pinned = panel.pinned()
      const args: CommentaryPanelListArgs = {
        ...next,
        pinned: pinned ? { bookId: pinned.bookId, sectionLabel: pinned.sectionLabel, subSectionLabel: pinned.subSectionLabel } : null,
        filter: panel.filter(),
        scannedDafBookTitle: panel.scannedDafBookTitle(),
      }
      const answer = await getCommentaryWindow({
        ...args,
        savedRow,
        rowsBefore: ROWS_BEFORE,
        rowsAfter: ROWS_AFTER,
      })
      if (token !== loadToken) return
      const built = answer.groups.map(newGroup)
      releaseAllText()
      inflight = []
      bookIdOfLineId.clear()
      // The filter's books are the lines' books with no filter: the same lines (only the
      // filter, the commentator or the scanned daf changed) keep them, so the open filter
      // list does not empty and refill on every check.
      const sameLines = key === loadedKey && loadedArgs !== null
      if (!sameLines) {
        liveFilterToken++
        liveFilterGroups.value = []
        liveFilterGroupsLoaded.value = false
      }
      applyRows(built, answer.window, true)
      loadedArgs = args
      loadedKey = key
      install(built, built.length ? { row: answer.startRow, reason: answer.startReason } : null)
      // Against the list now held (the commentator may now be in it, as its "no text" row).
      requestedSignature = signatureOf(lineId)
      if (!sameLines && panel.filterOpen()) void loadLiveFilterGroups().catch(logged('useCommentary: filter groups'))
    } catch (error) {
      if (token === loadToken) {
        dropList()
        requestedSignature = signatureOf(lineId)   // against the emptied list
        loadError.value = true
        logged('useCommentary: load')(error)
      }
    } finally {
      if (token === loadToken) loading.value = false
    }
  }

  // ── The scroller's row source ───────────────────────────────────────────────

  let inflight: { start: number; end: number; promise: Promise<void> }[] = []

  /** The group ranges of rows [startRow, endRow) that miss a line (or its text), plus the details missing there. */
  function missingRanges(list: CommentaryGroup[], startRow: number, endRow: number, withText: boolean): CommentaryGroupRangeArgs[] {
    const { headerRows } = layout.value
    const ranges: CommentaryGroupRangeArgs[] = []
    let gi = Math.max(0, groupIndexAtRow(layout.value, startRow))
    for (; gi < list.length && headerRows[gi]! < endRow; gi++) {
      const group = list[gi]!
      const first = headerRows[gi]! + 1
      const from = Math.max(0, startRow - first)
      const to = Math.min(group.lineCount, endRow - first)
      let lo = -1
      let hi = -1
      for (let p = from; p < to; p++) {
        const line = group.lines[p]
        if (!line || (withText && !line.hasText)) {
          if (lo < 0) lo = p
          hi = p + 1
        }
      }
      if (lo >= 0 || !group.detailsLoaded) {
        ranges.push({
          groupIndex: gi, bookId: group.bookId, type: group.type, placeholder: group.placeholder,
          fromPos: lo >= 0 ? lo : 0, toPos: lo >= 0 ? hi : 0, withDetails: !group.detailsLoaded, bookTypes: group.connectionTypes,
        })
      }
    }
    return ranges
  }

  /**
   * Resolves once rows [startRow, endRow) have their lines with text and their groups' headers
   * their details: the windowed scroller asks for exactly the range it is about to mount. On a
   * miss the read grows to MIN_FETCH_ROWS toward `direction` (the side the window extends to).
   * Rejects when the read fails, so the scroller mounts nothing rather than empty rows.
   */
  async function ensureRows(startRow: number, endRow: number, direction: 'down' | 'up' = 'down'): Promise<void> {
    const list = groups.value
    const sel = loadedArgs
    if (!sel || !list.length) return
    const count = layout.value.count
    startRow = Math.max(0, startRow)
    endRow = Math.min(count, endRow)
    if (endRow <= startRow) return
    const covering = inflight.filter((f) => f.start < endRow && f.end > startRow)
    if (covering.length) await Promise.all(covering.map((f) => f.promise))
    if (groups.value !== list) return
    if (!missingRanges(list, startRow, endRow, true).length) return
    const span = Math.max(MIN_FETCH_ROWS, endRow - startRow)
    const from = direction === 'up' ? Math.max(0, endRow - span) : startRow
    const to = direction === 'up' ? endRow : Math.min(count, startRow + span)
    const ranges = missingRanges(list, from, to, true)
    const promise = getCommentaryRows(sel, ranges).then((answer) => {
      if (groups.value === list) applyRows(list, answer, true)
    })
    const entry = { start: from, end: to, promise }
    inflight.push(entry)
    try {
      await promise
    } finally {
      inflight = inflight.filter((f) => f !== entry)
    }
  }

  /** Copies in progress: the held text is not trimmed meanwhile (a copy reads what it fetched). */
  let copying = 0

  /**
   * Every group's details (titles, paths) at once - small metadata, read in one call - for what
   * lists all the commentators (the header's commentator picker). Text stays windowed: this
   * reads no lines. Only when some group still misses them; the list must be the one loaded.
   */
  let detailsInflight: Promise<void> | null = null
  function ensureGroupDetails(): Promise<void> {
    const list = groups.value
    const args = loadedArgs
    // Authors come only with this full list (a window's details lack them): '' once read, none.
    if (!args || list.every((group) => group.detailsLoaded && group.authors !== undefined)) return Promise.resolve()
    if (detailsInflight) return detailsInflight
    detailsInflight = getCommentaryGroupDetails(args)
      .then((details) => {
        // Same args as the list, so the same groups in the same order; a newer list is left alone.
        if (groups.value !== list || details.length !== list.length) return
        details.forEach((detail, i) => {
          const group = list[i]!
          if (!group.detailsLoaded) applyDetails(group, detail)
          group.authors = detail.authors ?? ''
        })
      })
      .finally(() => { detailsInflight = null })
    return detailsInflight
  }

  /**
   * Every row with its text, for a select-all copy: ONE read of every missing range. A copy of the
   * whole list is a full read by nature; nothing is trimmed until `done` is called.
   */
  async function ensureAllRows(): Promise<() => void> {
    copying++
    let released = false
    const done = () => { if (!released) { released = true; copying-- } }
    try {
      const list = groups.value
      const sel = loadedArgs
      if (!sel || !list.length) return done
      const ranges = missingRanges(list, 0, layout.value.count, true)
      if (!ranges.length) return done
      const answer = await getCommentaryRows(sel, ranges)
      if (groups.value === list) applyRows(list, answer, true)
      return done
    } catch (error) {
      done()
      throw error
    }
  }

  /**
   * Records what `panelKey` still shows (rows `keep` accepts; null when it unmounts), then
   * releases the lines fetched longest ago until the held text is within budget. A released
   * line is dropped: the scroller's ensureRows reads it again when it comes back.
   */
  function trimRows(panelKey: string, keep: ((row: number) => boolean) | null): void {
    if (keep) keepByPanel.set(panelKey, keep)
    else keepByPanel.delete(panelKey)
    if (!keep || copying > 0 || textCount <= TEXT_BUDGET) return
    const keeps = [...keepByPanel.values()]
    const { headerRows } = layout.value
    const indexOf = new Map(groups.value.map((group, index) => [group, index]))
    const rowOf = (group: CommentaryGroup, position: number) => {
      const index = indexOf.get(group)
      return index == null ? -1 : headerRows[index]! + 1 + position
    }
    const survivors: typeof textBatches = []
    const released: number[] = []
    const lastEvictable = textBatches.length - PROTECTED_NEWEST_BATCHES
    for (let b = 0; b < textBatches.length; b++) {
      const batch = textBatches[b]!
      if (textCount <= TEXT_BUDGET || b >= lastEvictable) { survivors.push(batch); continue }
      const kept: typeof batch = []
      for (const entry of batch) {
        const row = rowOf(entry.group, entry.position)
        if (row >= 0 && keeps.some((k) => k(row))) { kept.push(entry); continue }
        const line = entry.group.lines[entry.position]
        if (line) {
          if (line.lineId > 0) released.push(line.lineId)
          // The place stays (search hits, notes and copy find the line); only the text goes.
          if (line.lineId !== -1) { line.content = ''; line.hasText = false }
        }
        textCount--
      }
      if (kept.length) survivors.push(kept)
    }
    textBatches = survivors
    if (released.length) userAnnotations?.release(holder, released)
  }

  // ── The filter tree ─────────────────────────────────────────────────────────

  let liveFilterToken = 0
  async function loadLiveFilterGroups() {
    const sel = loadedArgs
    if (!sel) return
    const token = ++liveFilterToken
    const details = await getCommentaryGroupDetails({ ...sel, pinned: null, filter: null, scannedDafBookTitle: null })
    if (token !== liveFilterToken) return
    liveFilterGroups.value = details.map(detailedGroup)
    liveFilterGroupsLoaded.value = true
  }

  const filterGroups = computed(() => {
    const live = liveFilterGroups.value
    if (!staticFilter.loaded.value) return live
    const staticBookIds = new Set(staticFilter.groups.value.map((group) => group.bookId))
    return [
      ...staticFilter.groups.value,
      // A static-type live group is normally a duplicate of its static entry. Not always: a
      // commentary the catalogue shelves under this book but whose links are stored the other
      // way round (Pilpula Charifta on the Rosh) is only found per line.
      ...live.filter((group) => !isStaticFilterConnectionType(getPrimaryConnectionType(group.connectionTypes)) || !staticBookIds.has(group.bookId)),
    ]
  })

  // ── What loads ──────────────────────────────────────────────────────────────

  /** No list: the text, the places and the filter's groups of the old one go with it. */
  function dropList() {
    releaseAllText()
    inflight = []
    loadedArgs = null
    bookIdOfLineId.clear()
    liveFilterToken++
    liveFilterGroups.value = []
    liveFilterGroupsLoaded.value = false
    install([], null)
  }

  function clear() {
    loadedForLineId = null
    nextLineId = null
    requestedSignature = null
    loadToken++
    loading.value = false
    dropList()
    loadError.value = false
  }

  /** What decides the list for `lineId`: its selection, the filter, the scanned daf, and a
   *  commentator the held list does not have (it gets its "no text" row by a reload). */
  function signatureOf(lineId: number): string {
    const pinned = panel.pinned()
    const absentPin = pinned && !groups.value.some((group) => group.bookId === pinned.bookId) ? pinned.bookId : 0
    return `${keyOf(selectionOf(lineId))}#${JSON.stringify(panel.filter())}#${panel.scannedDafBookTitle() ?? ''}#${absentPin}`
  }

  watch(
    anchor.lineId,
    (id) => {
      if (id == null) { clear(); return }
      void load(id)
    },
    { immediate: true },
  )

  // The same anchor, another selection (its section ids arriving, ctrl/shift-click), or the
  // panel's filter changed: the list is loaded again.
  // The same list asked again (a range turning into its ids, a filter tree state with the same
  // meaning) is not reloaded: only a different signature is.
  watch(
    () => {
      const lineId = anchor.lineId()
      return lineId == null || lineId !== loadedForLineId ? null : signatureOf(lineId)
    },
    (signature) => {
      const lineId = anchor.lineId()
      if (signature == null || lineId == null || signature === requestedSignature) return
      void load(lineId)
    },
  )

  watch(() => panel.filterOpen(), (open) => { if (open) void loadLiveFilterGroups().catch(logged('useCommentary: filter groups')) })


  onScopeDispose(() => {
    disposed = true
    pinWait?.stop()
    pinWait = null
    loadedForLineId = null
    loadToken++
    releaseAllText()
  })

  return {
    groups,
    layout,
    list,
    filterGroups,
    /** Every group of the held list's lines, unfiltered (read while the filter tree is open). */
    liveFilterGroups,
    liveFilterGroupsLoaded,
    loading,
    loadError,
    ensureStaticFilterGroupsLoaded: () => staticFilter.ensure(),
    ensureRows,
    ensureAllRows,
    ensureGroupDetails,
    /** What the held list was loaded for (null: none): the panel's search sends it. */
    listArgs: () => loadedArgs,
    /** The book of a line of the held list (once the line arrived); undefined for none. */
    bookIdOfLine: (lineId: number) => bookIdOfLineId.get(lineId),
    trimRows,
  }
}

/** The lines of a group that have arrived, in order (a group's `lines` is sparse). */
export function* loadedLines(group: CommentaryGroup): Generator<{ line: CommentaryLine; position: number }> {
  const lines = group.lines
  for (let position = 0; position < lines.length; position++) {
    const line = lines[position]
    if (line) yield { line, position }
  }
}
