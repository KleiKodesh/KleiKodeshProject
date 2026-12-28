import type { FastDocViewBlock } from '@/webview-host/fastDocViewApi'

/**
 * The blocks held near the reader's window - never the whole document. Bounded: past
 * `capacity`, the blocks farthest from the last requested range go first, except those
 * inside a retained range (the mounted window, a selection's ends).
 * `blocks` may be a reactive Map (shallowReactive): then a row reading `get(index)` wakes only when THAT block changes.
 */
export class FastDocViewBlockCache<T extends { index: number } = FastDocViewBlock> {
  /** Blocks still shown but to be fetched again (drawn before the index was final): missing to a fetch, kept for the eye. */
  private readonly stale = new Set<number>()

  /** `trimTo`: the share of the capacity a trim keeps (below 1: a full cache sorts once per many stores, not on each). */
  constructor(
    private readonly capacity: number,
    private readonly blocks: Map<number, T> = new Map(),
    private readonly trimTo = 1,
  ) {}

  get size(): number {
    return this.blocks.size
  }

  get(index: number): T | undefined {
    return this.blocks.get(index)
  }

  has(index: number): boolean {
    return this.blocks.has(index)
  }

  /** Cached and not marked to be fetched again. */
  isFresh(index: number): boolean {
    return this.blocks.has(index) && !this.stale.has(index)
  }

  clear(): void {
    if (this.blocks.size) this.blocks.clear()
    this.stale.clear()
  }

  /**
   * Marks the blocks matching `predicate` to be fetched again; returns how many. They stay readable
   * (`get`) until the new copy is stored, so a row on screen keeps its content and height meanwhile
   * (dropping it would collapse the row and move the reader).
   */
  markStaleWhere(predicate: (block: T) => boolean): number {
    let marked = 0
    for (const [index, block] of this.blocks) {
      if (!this.stale.has(index) && predicate(block)) {
        this.stale.add(index)
        marked++
      }
    }
    return marked
  }

  /**
   * Marks the cached blocks in [first, last] to be fetched again; returns how many. Walks the cache (bounded by its
   * capacity), never the range: a range over the whole document costs what the cache holds.
   */
  markStaleRange(first: number, last: number): number {
    let marked = 0
    for (const index of this.blocks.keys()) {
      if (index >= first && index <= last && !this.stale.has(index)) {
        this.stale.add(index)
        marked++
      }
    }
    return marked
  }

  /** Marks the given cached blocks to be fetched again (no walk over the cache); returns how many. */
  markStale(indexes: Iterable<number>): number {
    let marked = 0
    for (const index of indexes) {
      if (this.blocks.has(index) && !this.stale.has(index)) {
        this.stale.add(index)
        marked++
      }
    }
    return marked
  }

  /** The contiguous spans of [start, end) not in the cache (or stale), each as [first, end). */
  missingSpans(start: number, end: number): [number, number][] {
    const spans: [number, number][] = []
    let spanStart = -1
    for (let index = start; index < end; index++) {
      if (this.isFresh(index)) {
        if (spanStart >= 0) spans.push([spanStart, index])
        spanStart = -1
      } else if (spanStart < 0) spanStart = index
    }
    if (spanStart >= 0) spans.push([spanStart, end])
    return spans
  }

  /**
   * An edit made blocks [first, oldLast] into [first, newLast]: the blocks after move with it, the same objects with another
   * number (VS Code viewLayer.ts RenderedLinesCollection.onLinesInserted keeps its lines so; what is held by the object, a row's
   * props and its HTML, holds then), the changed blocks still numbered stay shown but stale, the ones it removed go, and the ones it
   * added are missing (fetched). Never empties the cache: the window keeps its rows and heights.
   */
  splice(first: number, oldLast: number, newLast: number): void {
    const shift = newLast - oldLast
    // the cached blocks in the edited range (a walk over the cache, never over the range: a select-all costs the cache)
    for (const index of [...this.blocks.keys()]) {
      if (index < first || index > oldLast) continue
      if (index <= newLast) this.stale.add(index)
      else {
        this.blocks.delete(index)
        this.stale.delete(index)
      }
    }
    if (shift === 0) return
    const moved = [...this.blocks.entries()].filter(([index]) => index > oldLast)
    const movedStale = new Set([...this.stale].filter((index) => index > oldLast))
    for (const [index] of moved) { this.blocks.delete(index); this.stale.delete(index) }
    for (const [index, block] of moved) {
      block.index = index + shift
      this.blocks.set(index + shift, block)
      if (movedStale.has(index)) this.stale.add(index + shift)
    }
  }

  /**
   * Adds fetched blocks, then trims around `focus` (the range just asked for) once past capacity - down to
   * `trimTo` of it. Blocks inside `retained` ranges are never evicted.
   */
  store(
    blocks: readonly T[],
    focus: readonly [number, number],
    retained: ReadonlyArray<readonly [number, number]> = [],
  ): void {
    for (const block of blocks) {
      this.blocks.set(block.index, block)
      this.stale.delete(block.index)
    }
    if (this.blocks.size <= this.capacity) return
    const isRetained = (index: number) =>
      (index >= focus[0] && index < focus[1]) ||
      retained.some(([start, end]) => index >= start && index < end)
    const distance = (index: number) =>
      index < focus[0] ? focus[0] - index : index >= focus[1] ? index - focus[1] + 1 : 0
    const candidates = [...this.blocks.keys()]
      .filter((index) => !isRetained(index))
      .sort((first, second) => distance(second) - distance(first))
    let excess = this.blocks.size - Math.floor(this.capacity * this.trimTo)
    for (const index of candidates) {
      if (excess <= 0) break
      this.blocks.delete(index)
      this.stale.delete(index)
      excess--
    }
  }
}
