/**
 * The eye button's preview of a non-PDF file result (FastDocView formats): the library search's live preview
 * (FullTextSearchResultPreview, the same state shape) over the file's blocks instead of a book's lines - a fixed-height window
 * seeded around the hit's block, loading a chunk at either edge as the reader scrolls and trimming the far edge past a cap, so
 * the whole file is reachable while only a bounded window is held. The blocks come from `userSpaceFolderIndexBlocks`: an indexed
 * file's from the folder index's kept FastDocView index, another file's from the file itself.
 */
import { reactive } from 'vue'
import { folderIndexBlocks } from '@/webview-host/bridge'
import type { PreviewLine, PreviewState } from '@/features/full-text-search/useFullTextSearchPreview'

const SEED_ABOVE = 12
const SEED_BELOW = 28
const CHUNK = 10
const MAX_LINES = 120

export interface FolderPreviewTarget {
  /** The row's key across rebuilds of the window (its global row). */
  key: number
  path: string
  block: number
  /** A hit of the indexed search (false: its file is in no folder index). */
  indexed: boolean
  /** The row's snippet html (clipped around the hit): shown only when the block's own text cannot be read. */
  hitHtml: string
  /** A block's text as html, the matched words marked. */
  toHtml: (text: string) => string
}

export function useFolderFilePreview() {
  const previews = reactive(new Map<number, PreviewState>())
  const targets = new Map<number, FolderPreviewTarget>()

  const previewOf = (key: number) => previews.get(key)
  function clearPreviews() {
    previews.clear()
    targets.clear()
  }

  async function fetchLines(target: FolderPreviewTarget, from: number, count: number): Promise<{ lines: PreviewLine[]; blockCount: number }> {
    const { texts, blockCount } = await folderIndexBlocks({ path: target.path, from, count, indexed: target.indexed })
    const lines: PreviewLine[] = []
    // the file cannot be read now (the service reported why): the hit's own text stays, alone
    if (blockCount < 0) {
      if (from <= target.block && target.block < from + count) lines.push({ id: target.block, lineIndex: target.block, html: target.hitHtml, notes: [], block: true })
      return { lines, blockCount: target.block + 1 }
    }
    texts.forEach((text, k) => {
      const block = from + k
      if (!text && block !== target.block) return
      lines.push({ id: block, lineIndex: block, html: text ? target.toHtml(text) : target.hitHtml, notes: [], block: true })
    })
    return { lines, blockCount }
  }

  async function togglePreview(target: FolderPreviewTarget) {
    if (previews.has(target.key)) {
      previews.delete(target.key)
      targets.delete(target.key)
      return
    }
    targets.set(target.key, target)
    const lo = Math.max(0, target.block - SEED_ABOVE)
    previews.set(target.key, { loading: true, lineIndex: target.block, lo, hi: target.block + SEED_BELOW, atStart: lo === 0, atEnd: false, lines: [], scrollTop: 0 })
    const st = previews.get(target.key)!   // the reactive proxy: mutated in place, as the library preview's state
    try {
      const { lines, blockCount } = await fetchLines(target, lo, st.hi + 1 - lo)
      if (previews.get(target.key) !== st) return
      st.lines = lines
      st.hi = Math.min(st.hi, blockCount - 1)
      st.atEnd = st.hi >= blockCount - 1
    } catch (e) {
      previews.delete(target.key)
      targets.delete(target.key)
      throw e
    } finally {
      st.loading = false
    }
  }

  async function loadAbove(key: number): Promise<number> {
    const st = previews.get(key)
    const target = targets.get(key)
    if (!st || !target || st.loading || st.atStart) return 0
    const lo = Math.max(0, st.lo - CHUNK)
    if (lo >= st.lo) { st.atStart = true; return 0 }
    st.loading = true
    try {
      const { lines } = await fetchLines(target, lo, st.lo - lo)
      let next = [...lines, ...st.lines]
      if (next.length > MAX_LINES) {
        next = next.slice(0, MAX_LINES)
        st.hi = next[next.length - 1]!.lineIndex
        st.atEnd = false
      }
      st.lines = next
      st.lo = lo
      st.atStart = lo === 0
      return lines.length || 1
    } finally {
      st.loading = false
    }
  }

  async function loadBelow(key: number): Promise<number> {
    const st = previews.get(key)
    const target = targets.get(key)
    if (!st || !target || st.loading || st.atEnd) return 0
    st.loading = true
    try {
      const from = st.hi + 1
      const { lines, blockCount } = await fetchLines(target, from, CHUNK)
      let next = [...st.lines, ...lines]
      if (next.length > MAX_LINES) {
        next = next.slice(next.length - MAX_LINES)
        st.lo = next[0]!.lineIndex
        st.atStart = false
      }
      st.lines = next
      st.hi = Math.min(from + CHUNK - 1, blockCount - 1)
      st.atEnd = st.hi >= blockCount - 1
      return lines.length || 1
    } finally {
      st.loading = false
    }
  }

  async function reseedPreview(key: number) {
    const target = targets.get(key)
    if (!target) return
    previews.delete(key)
    targets.delete(key)
    await togglePreview(target)
  }

  return { previewOf, togglePreview, loadAbove, loadBelow, reseedPreview, clearPreviews }
}
