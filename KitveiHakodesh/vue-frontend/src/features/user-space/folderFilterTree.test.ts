import { describe, expect, it } from 'vitest'
import type { CategoryNode } from '@/features/book-catalog/bookCatalogTree'
import { folderHitCounts, foldersAbove, treeFoldersAbove } from './folderFilterTree'

describe('folderFilterTree', () => {
  it('counts hits per file and over each folder, whatever the letter case and slashes', () => {
    const counts = folderHitCounts(new Map([['C:\\Docs\\a.docx', 2], ['C:\\Docs\\Sub\\b.docx', 3], ['\\\\nas\\books\\c.pdf', 4]]))
    expect(counts.ofFile('c:/docs/A.docx')).toBe(2)
    expect(counts.ofFolder('C:\\docs\\')).toBe(5)
    expect(counts.ofFolder('C:\\Docs\\Sub')).toBe(3)
    expect(counts.ofFolder('C:\\')).toBe(5)
    expect(counts.ofFolder('\\\\nas\\books')).toBe(4)
    expect(counts.ofFolder('C:\\Doc')).toBe(0)
  })

  it('names every folder above the unchecked paths', () => {
    expect([...foldersAbove(['C:\\A\\B\\x.docx'])]).toEqual(['c:\\a\\b', 'c:\\a', 'c:'])
  })

  it("finds the tree's folders above a path, not the path itself or its siblings", () => {
    const paths = ['C:\\A', 'C:\\A\\B', 'C:\\A\\BB', 'C:\\A\\B\\C']
    const node = (id: number, children: CategoryNode[], files: string[] = []) =>
      ({ id, children, files: files.map((path) => ({ path })) }) as unknown as CategoryNode
    const roots = [node(0, [node(1, [node(3, [])]), node(2, [], ['C:\\A\\BB\\x.docx'])])]
    const pathOf = (n: CategoryNode) => paths[n.id]
    expect(treeFoldersAbove(roots, 'c:\\a\\b\\c', pathOf).map((n) => n.id)).toEqual([0, 1])
    expect(treeFoldersAbove(roots, 'C:\\A\\BB\\x.docx', pathOf).map((n) => n.id)).toEqual([0, 2])
    // Not listed by an opened folder: no folder is touched.
    expect(treeFoldersAbove(roots, 'C:\\A\\BB\\closed\\y.docx', pathOf)).toEqual([])
  })
})
