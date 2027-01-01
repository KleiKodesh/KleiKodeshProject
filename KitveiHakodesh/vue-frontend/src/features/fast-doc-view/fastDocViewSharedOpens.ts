import type { PagedEditReach } from '@fast-doc-view-paged'
import type { FastDocViewApi, FastDocViewScanState, FastDocViewSection, FastDocViewSummary, FastDocViewBlocks } from '@/webview-host/fastDocViewApi'
import type { FastDocViewReplacedRange, FastDocViewTextChange, FastDocViewTextChanges } from './fastDocViewTextChange'
import { fastDocViewFileKey } from './fastDocViewFileKey'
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
  /** What the holder that edits the copy said by `tellsChanges`; none edits it: nothing to wait for. */
  changesTold: () => Promise<void>
  /** That holder's way to bring a copy back that is gone or stale; null: none edits it. */
  bringsBack: ((documentId: string) => Promise<void>) | null
  editor?: SharedOpenHandle
}

/**
 * What an edit changed in a copy, under the same id: blocks [first, oldLast] became [first, newLast] (the blocks after
 * moved by newLast - oldLast), or the whole content (`blockCount` blocks now).
 */
export interface FastDocViewCellsMoved { added: number; removed: number }
export type FastDocViewContentChange =
  /** `version`: the copy's version with this change in it (FastDocViewBlocks.version); the steps of one undo have the same */
  /** `origin`: the view that drew the edit itself (it knows the change already) */
  /** `notesChanged`: the notes changed too (made, deleted, renumbered): the notes are listed again; 'text': only what a note says, the list is the same */
  /** `madeBy`: the view whose editor made the edit, drawn or not (its own splices move its editor's places) */
  /** `cells`: how many table cells came and how many went, by the file (not told: not known) */
  /** `outlineKept`: typing in a paragraph that is no heading and was none: the headings hold, and the lengths but for its own */
  /** `reach`: what else reads otherwise, by the numbering after the edit (a list's numbers after it, a note's, a field): every other block is kept */
  /** `changedBlocks`: an edit in place (the count kept) - the blocks it really changed, [first, last] pairs ascending (bounded). */
  /** `replaced`: the one change over paragraphs the edit made (an Enter, a join, a replace), from `first` on: places in them go with their letters */
  /** `drawn`: changed blocks as the file draws them with this change in it (the edit's reply brought them): kept, not asked for again */
  /** `textChanges`: the edit changed no block's text ('none'), or that of the one block `first` alone, there (another view's typing and carets in it move with it). */
  /** `changeIn`: beside `textChanges` 'none', the one block whose text the edit did change, with what has a place and no letter put in there (a note's mark, what an undo brought back) */
  /** `isTextUnknown`: an undo or a redo of changes at several places: what stands in its blocks is to be read */
  | { kind: 'blocks'; version: number; first: number; oldLast: number; newLast: number; origin?: unknown; madeBy?: unknown; notesChanged?: boolean | 'text'; reach?: PagedEditReach; changedBlocks?: readonly number[]; cells?: FastDocViewCellsMoved; outlineKept?: boolean; textChanges?: FastDocViewTextChanges | 'none'; isTextUnknown?: boolean; changeIn?: { block: number; changes: FastDocViewTextChanges }; replaced?: FastDocViewReplacedRange; drawn?: FastDocViewBlocks }
  /** `origin` on 'all': a view's own drawn edit that came back as the whole content (a reopen, an edit with no block); `drawnShift`: the blocks it drew (+1 Enter, -1 join) */
  | { kind: 'all'; version: number; blockCount: number; notesChanged?: boolean | 'text'; origin?: unknown; madeBy?: unknown; drawnShift?: number; cells?: FastDocViewCellsMoved }
  /** headers and footers, every block stays: those whose text changed (null: any may have); `othersShown`: the sections may show others too */
  | { kind: 'headers'; version: number; stories: readonly number[] | null; othersShown: boolean }

/** One holder's hold on a shared copy. */
export interface SharedOpenHandle {
  /** The copy's id now (a save changes it). */
  readonly documentId: string
  /** The copy's facts as last known by any of its holders. */
  readonly summary: FastDocViewSummary
  /** Called when another holder's save gave the copy a new id; `summary` is the saved file's. Returns the unsubscribe. */
  onReplaced(listener: (summary: FastDocViewSummary) => void): () => void
  /** Another holder changed the copy's content (an edit, a journal replayed). Returns the unsubscribe. */
  onContentChanged(listener: (change: FastDocViewContentChange) => void): () => void
  /** Another holder found the copy stale (`retire`): this holder opens the file again. Returns the unsubscribe. */
  onRetired(listener: () => void): () => void
  /** This holder changed the copy's content: kept in its summary (the block count) and told to every other holder. */
  noteContentChanged(change: FastDocViewContentChange): void
  /** This holder edits the copy, and brings it back (`bringsBack`): `changesTold` resolves once every change asked for by then was made and told, or has failed. */
  tellsChanges(changesTold: () => Promise<void>, bringsBack?: (documentId: string) => Promise<void>): void
  /** Null: nobody edits the copy. Else one found gone or stale is brought back by whoever does, never opened by another holder for itself (VS Code: every editor holds the file's one model, textModelResolverService.ts doCreateReferencedObject): this holder follows. */
  readonly bringsBack: ((documentId: string) => Promise<void>) | null
  /** Resolves once whoever edits the copy has told every change made by now that it will tell. */
  changesTold(): Promise<void>
  /** A scan step's state: kept in the copy's summary (counts only grow, newer sections win). Returns the merged summary. */
  noteScanState(state: FastDocViewScanState): FastDocViewSummary
  /** The heading count the complete index knows (the open reply's may be partial). */
  noteHeadingCount(count: number): void
  /** A save opened the saved file again, or the service was started again with the same text: the copy is that one now, under `summary.documentId`; every other holder is told. */
  replace(summary: FastDocViewSummary): void
  /** The copy is stale: the next open of its file opens a fresh one; every other holder is told. By the one who edits it, or when nobody does. */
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
  get bringsBack(): ((documentId: string) => Promise<void>) | null { return this.entry.editor === this ? null : this.entry.bringsBack }
  get summary(): FastDocViewSummary { return this.entry.summary! }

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

  noteContentChanged(change: FastDocViewContentChange): void {
    if (this.released) return
    const current = this.entry.summary!
    const count = change.kind === 'headers' ? current.blockCount : change.kind === 'all' ? change.blockCount : current.blockCount + change.newLast - change.oldLast
    this.entry.summary = { ...current, version: change.version, ...(count !== current.blockCount ? { blockCount: count, knownBlockCount: count } : {}) }
    for (const other of [...this.entry.handles]) if (other !== this) other.tellContentChanged(change)
  }

  tellsChanges(changesTold: () => Promise<void>, bringsBack?: (documentId: string) => Promise<void>): void {
    if (this.released) return
    this.entry.changesTold = changesTold
    this.entry.bringsBack = bringsBack ?? null
    this.entry.editor = this
  }

  changesTold(): Promise<void> {
    return this.entry.changesTold()
  }

  noteScanState(state: FastDocViewScanState): FastDocViewSummary {
    if (!this.released) this.entry.summary = summaryWithScanState(this.entry.summary!, state)
    return this.entry.summary!
  }

  noteHeadingCount(count: number): void {
    if (this.released || this.entry.summary!.headingCount === count) return
    this.entry.summary = { ...this.entry.summary!, headingCount: count }
  }

  replace(summary: FastDocViewSummary): void {
    if (this.released) return
    const registry = registryOf(this.api)
    const oldId = this.entry.summary!.documentId
    if (registry.byId.get(oldId) === this.entry) registry.byId.delete(oldId)
    this.entry.summary = summary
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
    if (this.entry.editor === this) { this.entry.editor = undefined; this.entry.bringsBack = null }
    if (--this.entry.holders > 0) return Promise.resolve()
    const registry = registryOf(this.api)
    if (registry.byKey.get(this.entry.key) === this.entry) registry.byKey.delete(this.entry.key)
    const documentId = this.entry.summary!.documentId
    if (registry.byId.get(documentId) === this.entry) registry.byId.delete(documentId)
    return this.api.close(documentId)
  }
}

/** Opens `path` or attaches to its open copy. Every resolved handle must be released once. */
export function acquireSharedOpen(api: FastDocViewApi, path: string, openId: string, group = ''): Promise<SharedOpenHandle> {
  const registry = registryOf(api)
  const key = `${group}\u0000${fastDocViewFileKey(path)}`
  let entry = registry.byKey.get(key)
  if (!entry) {
    const created: SharedOpen = {
      key, opened: null!, summary: null, holders: 0, handles: new Set(), openIds: new Set(), creatorOpenId: openId, retired: false, bringsBack: null,
      changesTold: () => Promise.resolve(),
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

/** How many hold the copy of `documentId` (0 when it is closed): each view of it, and the notebook editing it. */
export function sharedOpenHolders(api: FastDocViewApi, documentId: string): number {
  return registryOf(api).byId.get(documentId)?.holders ?? 0
}
