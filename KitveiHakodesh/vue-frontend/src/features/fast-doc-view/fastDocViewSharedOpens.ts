import type { FastDocViewApi, FastDocViewBlock, FastDocViewScanState, FastDocViewSection, FastDocViewSummary, FastDocViewWholeLists } from '@/webview-host/fastDocViewApi'
import { fastDocViewFileKey } from './fastDocViewFileKey'
import { FastDocViewLists, type FastDocViewListsTold } from './fastDocViewLists'
import { logged } from '@/utils/errorLog'

/**
 * One open service copy per file for every FastDocView in the page (all windows, tabs, views):
 * the first view to open a file opens it in the service, later views of the same file attach to
 * that copy, and the last one to let go closes it. A copy found stale (the file changed on disk,
 * the service forgot the id) is `retire`d: the next open of that file opens a fresh copy, and the
 * stale one closes once its last holder lets go.
 *
 * Each holder gets its own `SharedOpenHandle`: it releases exactly once, and it follows the copy when a save gives it
 * a new id. The copy's summary is kept current by its holders (scan states, the heading count, a save), so a view
 * attaching later starts from today's facts, not the first open's.
 *
 * An editing holder (a notebook) shares the copy with every read-only view of its file: what it changes in the copy
 * (`noteContentChanged`) and a copy it found stale (`retire`) are told to every other holder, so all views follow.
 *
 * `group` keeps copies apart that must not mix (none do today: every view of a file shares its copy).
 */
interface SharedOpen {
  key: string
  /** The open still running, or done. */
  opened: Promise<void>
  /** The copy's facts as last known (null until the open resolves). */
  summary: FastDocViewSummary | null
  /** Views holding (or waiting for) this copy. */
  holders: number
  /** The handles given out and not released: told when the copy gets a new id. */
  handles: Set<SharedOpenHandleImpl>
  /** openIds of the waiters, for cancelling the service's open when every waiter gave up. */
  openIds: Set<string>
  /** The openId the service's open runs under (the one `cancelOpen` must name). */
  creatorOpenId: string
  retired: boolean
  /** What the page holds of the whole document (headings, lengths, note references), once for all views. */
  lists: FastDocViewLists
}

/**
 * What an edit changed in a copy, under the same id: blocks [first, oldLast] became [first, newLast] (the blocks after
 * moved by newLast - oldLast), or the whole content (`blockCount` blocks now).
 */
export type FastDocViewContentChange =
  /** `origin`: the view that drew the edit itself (it knows the change already) */
  /** `notesChanged`: the notes changed too (made, deleted, renumbered): the notes are listed again; 'text': only what a note says, the list is the same */
  /** `madeBy`: the view whose editor made the edit, drawn or not (its own splices move its editor's places) */
  /** `renumbersLists`: list items changed (a level, a list): the blocks after may show other numbers, though none moved */
  /** `renumbersFrom`: the same, from this block on, as the file tells it; null: none do. Absent: not told */
  /** `renumbered`: later blocks that show other numbers, [first, last] pairs ascending, before `renumbersFrom` (the later items of the list) */
  /** `changedBlocks`: an edit in place (the count kept) - the blocks it really changed, [first, last] pairs ascending (bounded). */
  /** `drawnBlocks`: every block of [first, newLast] as the file has it now (it came with the edit's reply): shown without a fetch. */
  /** `isOneOfMany`: one step of an undo or redo of several; the lists are told as of after them all */
  | { kind: 'blocks'; isOneOfMany?: boolean; first: number; oldLast: number; newLast: number; origin?: unknown; madeBy?: unknown; notesChanged?: boolean | 'text'; renumbersLists?: boolean; renumbersFrom?: number | null; renumbered?: readonly number[] | null; changedBlocks?: readonly number[]; drawnBlocks?: readonly FastDocViewBlock[] }
  /** `origin` on 'all': a view's own drawn edit that came back as the whole content (a reopen, an edit with no block); `drawnShift`: the blocks it drew (+1 Enter, -1 join) */
  | { kind: 'all'; blockCount: number; notesChanged?: boolean | 'text'; origin?: unknown; drawnShift?: number }
  /** Only the numbers of list items, counted on after an edit, in the blocks of `pairs` ([first, last] ascending): nothing moved, no text changed. */
  | { kind: 'numbers'; pairs: readonly number[] }

/** One holder's hold on a shared copy. */
export interface SharedOpenHandle {
  /** The copy's id now (a save changes it). */
  readonly documentId: string
  /** The copy's facts as last known by any of its holders. */
  readonly summary: FastDocViewSummary
  /** The copy's lists, kept by what its edits tell. */
  readonly lists: FastDocViewLists
  /** Called when another holder's save gave the copy a new id; `summary` is the saved file's. Returns the unsubscribe. */
  onReplaced(listener: (summary: FastDocViewSummary) => void): () => void
  /** Another holder changed the copy's content (an edit, a journal replayed). Returns the unsubscribe. */
  onContentChanged(listener: (change: FastDocViewContentChange) => void): () => void
  /** Another holder found the copy stale (`retire`): this holder opens the file again. Returns the unsubscribe. */
  onRetired(listener: () => void): () => void
  /** This holder's edit came back: what it says of the lists. Before its `noteContentChanged`, which has the views read them. */
  noteListsTold(told: FastDocViewListsTold): void
  /** This holder changed the copy's content: kept in its summary (the block count) and told to every other holder. */
  noteContentChanged(change: FastDocViewContentChange): void
  /** A scan step's state: kept in the copy's summary (counts only grow, newer sections win). Returns the merged summary. */
  noteScanState(state: FastDocViewScanState): FastDocViewSummary
  /** The heading count the complete index knows (the open reply's may be partial). */
  noteHeadingCount(count: number): void
  /** A save opened the saved file again: the copy is that one now, under `summary.documentId`; every other holder is told.
   * `listsVersion`: the lists went over to it (0 or absent: read anew). */
  replace(summary: FastDocViewSummary, listsVersion?: number): void
  /** The copy is stale: the next open of its file opens a fresh one; every other holder is told. */
  retire(): void
  /** Lets go (once; later calls do nothing). The last holder closes the copy in the service. */
  release(): Promise<void>
}

const registries = new WeakMap<FastDocViewApi, { byKey: Map<string, SharedOpen>; byId: Map<string, SharedOpen> }>()

function registryOf(api: FastDocViewApi) {
  let registry = registries.get(api)
  if (!registry) registries.set(api, (registry = { byKey: new Map(), byId: new Map() }))
  return registry
}

function sameSections(first: readonly FastDocViewSection[] | undefined, second: readonly FastDocViewSection[] | undefined): boolean {
  if (!first || !second || first.length !== second.length) return false
  return first.every((section, i) => {
    const other = second[i]!
    return section.firstBlockIndex === other.firstBlockIndex && section.textWidthTwips === other.textWidthTwips &&
      section.topMarginTwips === other.topMarginTwips && section.bottomMarginTwips === other.bottomMarginTwips
  })
}

/**
 * `current` with a scan step's state in it. Nothing new (most scan steps of a big file): the same object, so nothing that
 * reads the summary runs again. Counts only grow; the state's sections replace the held ones when it carries some
 * (the service sends them only to a caller holding another version).
 */
export function summaryWithScanState(current: FastDocViewSummary, state: FastDocViewScanState): FastDocViewSummary {
  // a versioned reply carries sections only when newer than what the caller holds; an unversioned one (a rig) is compared
  const takeSections = !!state.sections?.length && (state.sectionsVersion != null && current.sectionsVersion != null
    ? state.sectionsVersion > current.sectionsVersion
    : !sameSections(state.sections, current.sections))
  if (!takeSections && state.knownBlockCount <= current.knownBlockCount && (current.isIndexComplete || !state.isIndexComplete) &&
      state.footnoteCount <= current.footnoteCount && state.endnoteCount <= current.endnoteCount &&
      (state.settledBlockCount ?? 0) <= (current.settledBlockCount ?? 0)) return current
  return {
    ...current,
    blockCount: Math.max(current.blockCount, state.knownBlockCount),
    knownBlockCount: Math.max(current.knownBlockCount, state.knownBlockCount),
    isIndexComplete: current.isIndexComplete || state.isIndexComplete,
    // blocks whose section is final (the Pages view lays out none past it while the index builds); only grows
    settledBlockCount: state.settledBlockCount == null ? current.settledBlockCount : Math.max(current.settledBlockCount ?? 0, state.settledBlockCount),
    footnoteCount: Math.max(current.footnoteCount, state.footnoteCount),
    endnoteCount: Math.max(current.endnoteCount, state.endnoteCount),
    sections: takeSections ? state.sections : current.sections,
    sectionsVersion: takeSections ? state.sectionsVersion : current.sectionsVersion,
  }
}

class SharedOpenHandleImpl implements SharedOpenHandle {
  private released = false
  private readonly listeners = new Set<(summary: FastDocViewSummary) => void>()
  private readonly contentListeners = new Set<(change: FastDocViewContentChange) => void>()
  private readonly retiredListeners = new Set<() => void>()

  constructor(private readonly api: FastDocViewApi, private readonly entry: SharedOpen) {}

  get documentId(): string { return this.entry.summary!.documentId }
  get summary(): FastDocViewSummary { return this.entry.summary! }
  get lists(): FastDocViewLists { return this.entry.lists }

  onReplaced(listener: (summary: FastDocViewSummary) => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  onContentChanged(listener: (change: FastDocViewContentChange) => void): () => void {
    this.contentListeners.add(listener)
    return () => this.contentListeners.delete(listener)
  }

  onRetired(listener: () => void): () => void {
    this.retiredListeners.add(listener)
    return () => this.retiredListeners.delete(listener)
  }

  /** Told by the registry: another holder's save renamed the copy. */
  tellReplaced(summary: FastDocViewSummary): void {
    for (const listener of [...this.listeners]) listener(summary)
  }

  /** Told by the registry: another holder changed the copy's content. */
  tellContentChanged(change: FastDocViewContentChange): void {
    for (const listener of [...this.contentListeners]) listener(change)
  }

  /** Told by the registry: another holder found the copy stale. */
  tellRetired(): void {
    for (const listener of [...this.retiredListeners]) listener()
  }

  noteListsTold(told: FastDocViewListsTold): void {
    if (!this.released) this.entry.lists.tell(told)
  }

  noteContentChanged(change: FastDocViewContentChange): void {
    if (this.released) return
    const current = this.entry.summary!
    const count = change.kind === 'numbers' ? current.blockCount : change.kind === 'all' ? change.blockCount : current.blockCount + change.newLast - change.oldLast
    if (count !== current.blockCount) this.entry.summary = { ...current, blockCount: count, knownBlockCount: count }
    for (const other of [...this.entry.handles]) if (other !== this) other.tellContentChanged(change)
  }

  noteScanState(state: FastDocViewScanState): FastDocViewSummary {
    if (!this.released) this.entry.summary = summaryWithScanState(this.entry.summary!, state)
    return this.entry.summary!
  }

  noteHeadingCount(count: number): void {
    if (this.released || this.entry.summary!.headingCount === count) return
    this.entry.summary = { ...this.entry.summary!, headingCount: count }
  }

  replace(summary: FastDocViewSummary, listsVersion?: number): void {
    if (this.released) return
    const registry = registryOf(this.api)
    const oldId = this.entry.summary!.documentId
    if (registry.byId.get(oldId) === this.entry) registry.byId.delete(oldId)
    this.entry.summary = summary
    this.entry.lists.replaced(listsVersion)
    registry.byId.set(summary.documentId, this.entry)
    for (const other of this.entry.handles) if (other !== this) other.tellReplaced(summary)
  }

  retire(): void {
    if (this.released || this.entry.retired) return
    this.entry.retired = true
    const registry = registryOf(this.api)
    if (registry.byKey.get(this.entry.key) === this.entry) registry.byKey.delete(this.entry.key)
    for (const other of [...this.entry.handles]) if (other !== this) other.tellRetired()
  }

  release(): Promise<void> {
    if (this.released) return Promise.resolve()
    this.released = true
    this.listeners.clear()
    this.contentListeners.clear()
    this.retiredListeners.clear()
    this.entry.handles.delete(this)
    if (--this.entry.holders > 0) return Promise.resolve()
    this.entry.lists.close()
    const registry = registryOf(this.api)
    if (registry.byKey.get(this.entry.key) === this.entry) registry.byKey.delete(this.entry.key)
    const documentId = this.entry.summary!.documentId
    if (registry.byId.get(documentId) === this.entry) registry.byId.delete(documentId)
    return this.api.close(documentId)
  }
}

/** Every list of the copy; a host that has no such call (a test rig): the two the text view needs, of no version - any edit has them read again. */
async function readLists(api: FastDocViewApi, documentId: string, isIndexComplete: boolean): Promise<FastDocViewWholeLists> {
  if (api.lists) return api.lists(documentId)
  const [headings, lengths] = await Promise.all([api.headings(documentId), isIndexComplete ? api.weights(documentId) : new Int32Array(0)])
  return { version: 0, isComplete: isIndexComplete, headings, lengths, noteBlocks: new Int32Array(0), noteKinds: new Uint8Array(0), pageAnchors: [] }
}

/** Opens `path` or attaches to its open copy. Every resolved handle must be released once. */
export function acquireSharedOpen(api: FastDocViewApi, path: string, openId: string, group = ''): Promise<SharedOpenHandle> {
  const registry = registryOf(api)
  const key = `${group}\u0000${fastDocViewFileKey(path)}`
  let entry = registry.byKey.get(key)
  if (!entry) {
    const created: SharedOpen = {
      key, opened: null!, summary: null, holders: 0, handles: new Set(), openIds: new Set(), creatorOpenId: openId, retired: false,
      lists: new FastDocViewLists({
        documentId: () => created.summary!.documentId,
        isIndexComplete: () => created.summary!.isIndexComplete,
        read: (documentId) => readLists(api, documentId, created.summary!.isIndexComplete),
      }),
    }
    created.opened = api.open(path, openId).then(
      (summary) => {
        created.summary = summary
        registry.byId.set(summary.documentId, created)
      },
      (error: unknown) => {
        if (registry.byKey.get(key) === created) registry.byKey.delete(key)
        throw error
      },
    )
    registry.byKey.set(key, created)
    entry = created
  }
  const shared = entry
  shared.holders++
  shared.openIds.add(openId)
  return shared.opened.then(
    () => {
      shared.openIds.delete(openId)
      const handle = new SharedOpenHandleImpl(api, shared)
      shared.handles.add(handle)
      return handle
    },
    (error: unknown) => { shared.openIds.delete(openId); shared.holders--; throw error },
  )
}

/**
 * A waiter gives up on an open still running (another file opened, the page went away). The service's open is
 * cancelled only when no other view waits for it. The waiter's promise still settles: a resolved handle is released.
 */
export function cancelSharedOpen(api: FastDocViewApi, openId: string): void {
  const registry = registryOf(api)
  for (const entry of registry.byKey.values()) {
    if (!entry.openIds.has(openId)) continue
    entry.openIds.delete(openId)
    if (entry.openIds.size === 0 && entry.summary == null) {
      // every waiter gave up: the service's open stops, and the next open of the file starts afresh
      registry.byKey.delete(entry.key)
      void api.cancelOpen?.(entry.creatorOpenId).catch(logged('fastDocViewSharedOpens: cancelOpen'))
    }
    return
  }
}

/** For tests: how many views hold the copy of `documentId` (0 when it is closed). */
export function sharedOpenHolders(api: FastDocViewApi, documentId: string): number {
  return registryOf(api).byId.get(documentId)?.holders ?? 0
}
