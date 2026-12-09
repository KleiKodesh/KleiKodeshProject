/**
 * The TOC paths of file results, shown in a row's header as the library search shows a line's TOC path: a PDF page's (the file's
 * outline over the page, `pdfTocPaths`) and an indexed FastDocView file's block (its headings over the block, from the folder
 * index's kept FastDocView index, `userSpaceFolderIndexTocPaths`). Asked for the rows on screen only, after their places are
 * known; nothing waits on them. One cache per results list (`createTocPaths`): a new search in one tab or window clears its own.
 */
import { ref } from 'vue'
import { folderIndexTocPaths, pdfTocPaths } from '@/webview-host/bridge'
import { logError } from '@/utils/errorLog'

const KEPT = 4000

const keyOf = (path: string, page: number) => `${page}|${path}`
const blockKeyOf = (path: string, block: number) => `b${block}|${path}`

export type TocPaths = ReturnType<typeof createTocPaths>

export function createTocPaths() {
  /** Bumped when paths come in: rows reading `tocPathOf` redraw. */
  const version = ref(0)
  /** `path|page` -> the path's entries joined ('' = the file has none over the page). */
  const known = new Map<string, string>()
  const asking = new Set<string>()
  /** Bumped by `clear`: answers to asks made before it are dropped. */
  let epoch = 0

  function store(asked: number, entries: [string, string[] | undefined][]) {
    if (asked !== epoch) return
    for (const [key, path] of entries) known.set(key, (path ?? []).join(' › '))
    while (known.size > KEPT) known.delete(known.keys().next().value!)
    version.value++
  }

  return {
    /** Forgets every known path (a new search: its files may have changed, and nothing is held past the results that use it). */
    clear(): void {
      known.clear()
      asking.clear()
      epoch++
      version.value++
    },
    /** The page's TOC path (entries joined with ' › '); '' = none, undefined = not known yet. */
    tocPathOf(path: string, page: number): string | undefined {
      void version.value
      return known.get(keyOf(path, page))
    },
    /** A FastDocView file block's TOC path (its headings joined with ' › '); '' = none, undefined = not known yet. */
    blockTocPathOf(path: string, block: number): string | undefined {
      void version.value
      return known.get(blockKeyOf(path, block))
    },
    /** Asks for the TOC paths of the given file blocks not known or asked yet: one call for all. A path the service could not
     *  read now (null) stays unknown and is asked again with its row. */
    requestBlockTocPaths(items: { path: string; block: number }[]): void {
      const asked = items.filter(({ path, block }) => {
        const key = blockKeyOf(path, block)
        if (block < 0 || known.has(key) || asking.has(key)) return false
        asking.add(key)
        return true
      })
      if (!asked.length) return
      const at = epoch
      void folderIndexTocPaths({ paths: asked.map((a) => a.path), blocks: asked.map((a) => a.block) })
        .then(({ paths }) => store(at, asked.flatMap(({ path, block }, k): [string, string[]][] => (paths[k] == null ? [] : [[blockKeyOf(path, block), paths[k]!]]))))
        .catch((e) => logError('folder search: TOC paths of file results', e))
        .finally(() => { if (at === epoch) for (const { path, block } of asked) asking.delete(blockKeyOf(path, block)) })
    },
    /** Asks for the TOC paths of the given pages that are not known or asked yet: one call per file. */
    requestTocPaths(items: { path: string; page: number }[]): void {
      const byFile = new Map<string, number[]>()
      for (const { path, page } of items) {
        if (page < 1) continue
        const key = keyOf(path, page)
        if (known.has(key) || asking.has(key)) continue
        asking.add(key)
        let pages = byFile.get(path)
        if (!pages) byFile.set(path, (pages = []))
        if (!pages.includes(page)) pages.push(page)
      }
      const at = epoch
      for (const [path, pages] of byFile) {
        void pdfTocPaths({ path, pages })
          .then(({ paths }) => store(at, pages.map((page, k) => [keyOf(path, page), paths[k]])))
          .catch((e) => logError(`folder search: TOC paths of ${path}`, e))
          .finally(() => { if (at === epoch) for (const page of pages) asking.delete(keyOf(path, page)) })
      }
    },
  }
}
