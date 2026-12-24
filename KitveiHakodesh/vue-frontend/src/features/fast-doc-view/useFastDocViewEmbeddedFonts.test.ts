import { describe, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import { embeddedFontsOf, useFastDocViewEmbeddedFonts, withoutEmbeddedFonts } from './useFastDocViewEmbeddedFonts'

// the library's rules (FastDocView Docx/DocxEmbeddedFonts.cs StylesheetRules)
const SHEET = `@font-face { font-family: 'Gabriola'; font-weight: 700; font-style: normal; src: local('Gabriola Bold'), url("fdv-font:o%3Aword%2Ffonts%2Ffont3.odttf"); }
@font-face { font-family: 'Calibri'; font-weight: 400; font-style: italic; src: local('Calibri Italic'), url("fdv-font:o%3Aword%2Ffonts%2Ffont1.odttf"); }
.word-document { font-family: 'Calibri'; font-size: 11pt; }`

describe('embedded fonts in the library stylesheet', () => {
  it('reads each face with its picture id', () => {
    expect(embeddedFontsOf(SHEET)).toEqual([
      { family: 'Gabriola', weight: '700', style: 'normal', localName: 'Gabriola Bold', pictureId: 'o:word/fonts/font3.odttf' },
      { family: 'Calibri', weight: '400', style: 'italic', localName: 'Calibri Italic', pictureId: 'o:word/fonts/font1.odttf' },
    ])
  })
  it('a save gives the document a new id: its fonts stay registered', async () => {
    class Face { constructor(readonly family: string, readonly source: string) {} load() { return this.source.startsWith('local') ? Promise.reject(new Error('not installed')) : Promise.resolve(this) } }
    vi.stubGlobal('FontFace', Face)
    const set = new Set<unknown>(), requested: string[] = []
    const documentId = ref('d1'), opened = ref(1), sheet = ref(SHEET)
    const scope = effectScope()
    scope.run(() => useFastDocViewEmbeddedFonts({ pictureSource: async (id, pictureId) => { requested.push(id); return `/${id}/${pictureId}` } },
      () => documentId.value, () => sheet.value, () => set as unknown as FontFaceSet, () => opened.value))
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    await settle()
    const faces = [...set]
    expect(faces).toHaveLength(2)
    documentId.value = 'd2'
    sheet.value = SHEET + '.other { color: red }'              // a style changed, no font
    await settle()
    expect([...set]).toEqual(faces)
    expect(requested).toEqual(['d1', 'd1'])
    opened.value++
    documentId.value = 'd3'
    await settle()
    expect(requested).toEqual(['d1', 'd1', 'd3', 'd3'])
    expect(set.size).toBe(2)
    scope.stop()
    expect(set.size).toBe(0)
    vi.unstubAllGlobals()
  })
  it('leaves the rest of the sheet for the scoped style tag', () => {
    expect(withoutEmbeddedFonts(SHEET)).toBe(".word-document { font-family: 'Calibri'; font-size: 11pt; }")
    expect(embeddedFontsOf('.word-document { color: red }')).toEqual([])
  })
})
