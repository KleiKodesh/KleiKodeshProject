import type { FastDocViewBlockLists, FastDocViewHeading, FastDocViewPageAnchor, FastDocViewWholeLists } from '@/webview-host/fastDocViewApi'

/**
 * The lists the page holds of a whole document (each block's text length, the headings, the note references, the saved page breaks),
 * kept by what each edit's reply tells instead of read again. VS Code: a model's change carries its version and a view skips one it has
 * already read (textModel.ts _doApplyEdits, viewModelLines.ts onModelLinesInserted: versionId <= _validModelVersionId); LibreOffice shifts
 * the note list from the changed node on (ftnidx.cxx SwFootnoteIdxs::UpdateFootnote). Ours are numbered as the FILE is: what a view drew
 * ahead of it is put on top by that view (`withDraws`).
 */

/** What an edit's reply says of the lists: they went from version `listsFrom` to `listsVersion` by `blocksChanged`, in that order. */
export interface FastDocViewListsTold {
  listsFrom?: number
  listsVersion?: number
  blocksChanged?: readonly FastDocViewListedChange[] | null
}
export interface FastDocViewListedChange {
  first: number
  oldLast: number
  newLast: number
  isWhole?: boolean
  /** One a pair of `changedBlocks`, else one of the whole range; null: not told. */
  changedBlocks?: readonly number[] | null
  lists?: readonly FastDocViewBlockLists[] | null
}

/** The note list after an edit, as the edit told it: each note's block, and the blocks (as numbered before) the edit changed; null: more than one range. */
export interface FastDocViewNotesTold {
  blocks: Int32Array
  changed: { first: number; oldLast: number } | null
}

/** The version of lists nothing told can be put into: read whole again. */
const NO_VERSION = -1

/** The first of `count` places whose block (ascending) is `block` or later. */
export function firstAtOrAfter(count: number, blockAt: (place: number) => number, block: number): number {
  let low = 0, high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (blockAt(middle) < block) low = middle + 1
    else high = middle
  }
  return low
}

function sameItem<T extends object>(one: T, other: T): boolean {
  const keys = Object.keys(one) as (keyof T)[]
  return keys.length === Object.keys(other).length && keys.every((key) => one[key] === other[key])
}

/** `items` with those of blocks [first, oldLast] replaced by `made` and the later ones moved; the very same array when nothing differs. */
function spliceItems<T extends { blockIndex: number }>(items: readonly T[], first: number, oldLast: number, shift: number, made: readonly T[]): readonly T[] {
  const from = firstAtOrAfter(items.length, (place) => items[place]!.blockIndex, first)
  const to = firstAtOrAfter(items.length, (place) => items[place]!.blockIndex, oldLast + 1)
  if (made.length === to - from && (shift === 0 || to === items.length) && made.every((one, i) => sameItem(one, items[from + i]!))) return items
  const later = items.slice(to)
  return [...items.slice(0, from), ...made, ...(shift === 0 ? later : later.map((one) => ({ ...one, blockIndex: one.blockIndex + shift })))]
}

/** `lists` after blocks [first, oldLast] became `made`'s (its lengths say how many they are now). */
export function spliceLists(lists: FastDocViewWholeLists, first: number, oldLast: number, made: FastDocViewBlockLists): FastDocViewWholeLists {
  const count = made.lengths.length, shift = first + count - 1 - oldLast
  const old = lists.lengths
  const lengths = new Int32Array(Math.max(0, old.length + shift))
  lengths.set(old.subarray(0, first))
  lengths.set(made.lengths, first)
  lengths.set(old.subarray(oldLast + 1), first + count)

  const { noteBlocks, noteKinds } = lists
  const from = firstAtOrAfter(noteBlocks.length, (place) => noteBlocks[place]!, first)
  const to = firstAtOrAfter(noteBlocks.length, (place) => noteBlocks[place]!, oldLast + 1)
  const notes = made.noteBlocks.length
  let isSameNotes = notes === to - from && (shift === 0 || to === noteBlocks.length)
  for (let i = 0; isSameNotes && i < notes; i++) isSameNotes = made.noteBlocks[i] === noteBlocks[from + i] && made.noteKinds[i] === noteKinds[from + i]
  let blocks = noteBlocks, kinds = noteKinds
  if (!isSameNotes) {
    const end = from + notes
    blocks = new Int32Array(noteBlocks.length - (to - from) + notes)
    blocks.set(noteBlocks.subarray(0, from))
    blocks.set(made.noteBlocks, from)
    blocks.set(noteBlocks.subarray(to), end)
    if (shift !== 0) for (let i = end; i < blocks.length; i++) blocks[i] = blocks[i]! + shift
    kinds = new Uint8Array(blocks.length)
    kinds.set(noteKinds.subarray(0, from))
    kinds.set(made.noteKinds, from)
    kinds.set(noteKinds.subarray(to), end)
  }
  return {
    ...lists, lengths, noteBlocks: blocks, noteKinds: kinds,
    headings: spliceItems<FastDocViewHeading>(lists.headings, first, oldLast, shift, made.headings),
    pageAnchors: spliceItems<FastDocViewPageAnchor>(lists.pageAnchors, first, oldLast, shift, made.pageAnchors),
  }
}

/** `lists` with one told change in; null when it does not tell its lists, or they do not fit it. */
export function putChangeIn(lists: FastDocViewWholeLists, change: FastDocViewListedChange): FastDocViewWholeLists | null {
  if (change.isWhole || !change.lists || change.oldLast >= lists.lengths.length) return null
  const pairs = change.changedBlocks
  if (!pairs) {
    const [only] = change.lists
    if (change.lists.length !== 1 || only!.first !== change.first || only!.lengths.length !== change.newLast - change.first + 1) return null
    return spliceLists(lists, change.first, change.oldLast, only!)
  }
  // blocks changed in place, apart from each other: those between them hold
  if (change.oldLast !== change.newLast || change.lists.length * 2 !== pairs.length) return null
  let next = lists
  for (let k = 0; k < change.lists.length; k++) {
    const made = change.lists[k]!, first = pairs[2 * k]!, last = pairs[2 * k + 1]!
    if (made.first !== first || made.lengths.length !== last - first + 1 || last >= lists.lengths.length) return null
    next = spliceLists(next, first, last, made)
  }
  return next
}

/** An Enter, a join or a delete a view drew and the file does not hold yet, by the numbering the ones before it left. */
export interface FastDocViewDraw { first: number; oldLast: number; newLast: number }

/**
 * Lengths and headings with `draws` on top: the new blocks share the old ones' text between them, so the scroll bar keeps its weights
 * through an Enter, and the headings below move with their rows. No draws: the same arrays.
 */
export function withDraws(lengths: Int32Array, headings: readonly FastDocViewHeading[], draws: readonly FastDocViewDraw[]): { lengths: Int32Array; headings: readonly FastDocViewHeading[] } {
  for (const { first, oldLast, newLast } of draws) {
    const shift = newLast - oldLast
    if (oldLast < lengths.length) {
      let text = 0
      for (let i = first; i <= oldLast; i++) text += lengths[i]!
      const next = new Int32Array(lengths.length + shift)
      next.set(lengths.subarray(0, first))
      if (newLast >= first) next.fill(Math.ceil(text / (newLast - first + 1)), first, newLast + 1)
      next.set(lengths.subarray(oldLast + 1), newLast + 1)
      lengths = next
    }
    // a heading of the drawn blocks stays inside them until the file tells which of them it is
    if (shift !== 0) headings = headings.map((one) => one.blockIndex > oldLast ? { ...one, blockIndex: one.blockIndex + shift }
      : one.blockIndex > newLast ? { ...one, blockIndex: Math.max(first, newLast) } : one)
  }
  return { lengths, headings }
}

export interface FastDocViewListsSource {
  /** The copy's id now (a save changes it). */
  documentId: () => string
  isIndexComplete: () => boolean
  /** All lists of one version, read under one lock. */
  read: (documentId: string) => Promise<FastDocViewWholeLists>
}

/** One shared copy's lists (every view of the copy reads the same ones). */
export class FastDocViewLists {
  private lists: FastDocViewWholeLists | null = null
  private version = NO_VERSION
  /** Told while a whole read is out: put in after it, those newer than it. */
  private kept: FastDocViewListsTold[] = []
  private reading: Promise<void> | null = null
  private isClosed = false
  private readonly listeners = new Set<() => void>()

  constructor(private readonly source: FastDocViewListsSource) {}

  /** The lists as last known (null: never read). */
  get held(): FastDocViewWholeLists | null { return this.lists }
  /** Whether `held` is what the file has now; false: `load` reads them. */
  get isCurrent(): boolean { return this.version !== NO_VERSION }

  /** Told when a whole read has landed (a told change comes with its content change). Returns the unsubscribe. */
  onRead(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** An edit's reply. */
  tell(told: FastDocViewListsTold): void {
    if (this.reading) this.kept.push(told)
    this.put(told)
  }

  private put({ listsFrom, listsVersion, blocksChanged }: FastDocViewListsTold): void {
    if (!this.lists || this.version === NO_VERSION) return
    if (listsVersion !== undefined && listsVersion <= this.version) return
    let next: FastDocViewWholeLists | null = listsVersion !== undefined && listsFrom === this.version && blocksChanged?.length ? this.lists : null
    for (const change of blocksChanged ?? []) next = next && putChangeIn(next, change)
    if (!next) {
      this.version = NO_VERSION
      return
    }
    this.lists = next
    this.version = listsVersion!
  }

  /** A save gave the copy a new id; `listsVersion`: its lists go on from the old ones' (0 or absent: they are its own). */
  replaced(listsVersion?: number): void {
    if (this.version !== NO_VERSION && listsVersion && listsVersion === this.version) return
    this.version = NO_VERSION
  }

  /** Reads the lists whole unless they are current; one read at a time, whoever asks. */
  load(): Promise<void> {
    if (this.isCurrent || this.isClosed) return Promise.resolve()
    return (this.reading ??= this.readWhole().finally(() => { this.reading = null }))
  }

  close(): void {
    this.isClosed = true
    this.listeners.clear()
  }

  private async readWhole(): Promise<void> {
    for (;;) {
      const documentId = this.source.documentId(), wasComplete = this.source.isIndexComplete()
      const isReplaced = () => this.source.documentId() !== documentId
      this.kept = []
      let read: FastDocViewWholeLists
      try {
        read = await this.source.read(documentId)
      } catch (caught) {
        if (this.isClosed) return
        if (isReplaced()) continue        // the old id's failure is no news of the saved copy
        throw caught
      }
      if (this.isClosed) return
      if (isReplaced()) continue
      // the index still being built: what is known so far, read again when it is complete (its lengths cover no document yet)
      if (!read.isComplete) read = { ...read, lengths: new Int32Array(0) }
      this.lists = read
      this.version = read.isComplete ? read.version : NO_VERSION
      for (const told of this.kept) this.put(told)
      for (const listener of [...this.listeners]) listener()
      if (this.isCurrent) return
      // incomplete: whoever builds the index asks again at its end - unless that end came while this read was out
      if (!read.isComplete && (wasComplete || !this.source.isIndexComplete())) return
    }
  }
}
