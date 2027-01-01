import { expect, it } from 'vitest'
import { isOfKind, patternsOf, sizeParts } from './fileTypes'

it("sizes in Windows' form", () => {
  const shown = (bytes: number) => { const s = sizeParts(bytes); return `${s.value.toFixed(s.decimals)} ${s.unit}` }
  expect([0, 532, 1024, 23_800, 135_168, 1023 * 1024, 49_400_000, 3 * 1024 ** 3].map(shown)).toEqual(['0 bytes', '532 bytes', '1.00 kb', '23.2 kb', '132 kb', '0.99 mb', '47.1 mb', '3.00 gb'])
})
it('a kind keeps the folders and its own files', () => {
  const item = (name: string, isFolder = false) => ({ name, isFolder, path: name, size: 0, modifiedMs: 0, typeName: '' })
  expect([item('x', true), item('A.PDF'), item('b.docx')].map((i) => isOfKind(i, 'pdf'))).toEqual([true, true, false])
  expect(patternsOf('web')).toBe('*.htm;*.html')
})
