import { afterEach, describe, expect, it, vi } from 'vitest'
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
  it('leaves the rest of the sheet for the scoped style tag', () => {
    expect(withoutEmbeddedFonts(SHEET)).toBe(".word-document { font-family: 'Calibri'; font-size: 11pt; }")
    expect(embeddedFontsOf('.word-document { color: red }')).toEqual([])
  })
})

describe('embedded fonts of a document being edited', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('stay as they are when it is saved, and are read again when another opens', async () => {
    // no font is installed; the embedded data always loads
    vi.stubGlobal('FontFace', class { constructor(public family: string, public source: string) {} load() { return this.source.startsWith('local') ? Promise.reject(new Error('none')) : Promise.resolve(this) } })
    const set = new Set<unknown>()
    const asked: string[] = []
    const api = { pictureSource: async (id: string, picture: string) => { asked.push(id); return `/${picture}` } }
    const documentId = ref('doc')
    const openedTimes = ref(1)
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
    const scope = effectScope()
    scope.run(() => useFastDocViewEmbeddedFonts(api, () => documentId.value, openedTimes, () => SHEET, () => set as unknown as FontFaceSet))
    await settle()
    const faces = [...set]
    expect(asked).toEqual(['doc', 'doc'])
    documentId.value = 'saved'
    await settle()
    expect(asked).toEqual(['doc', 'doc'])
    expect([...set]).toEqual(faces)
    documentId.value = 'other'
    openedTimes.value++
    await settle()
    expect(asked.slice(2)).toEqual(['other', 'other'])
    expect(set.size).toBe(2)
    scope.stop()
    expect(set.size).toBe(0)
  })
})
