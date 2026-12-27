// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, nextTick, shallowRef } from 'vue'

/** The file on the disk: each page by its name. The stood-in service reads it as the real one does: page by page, by the place, as the file is then. */
let file: string[] = [], reads: string[] = [], beforePage: (place: number) => Promise<void> | void = () => {}
vi.mock('./pdfOcrService', () => ({
  ocrTextLayerPages: async function* (source: { path?: string; bytes?: string[] }, places: number[], _script: string, _dpi: number, signal: AbortSignal) {
    for (const pageIndex of places) {
      await beforePage(pageIndex)
      if (signal.aborted) throw new Error('stopped')
      const name = (source.path ? file : source.bytes!)[pageIndex]!
      reads.push(name)
      yield { pageIndex, pdf: name, corners: [] }
    }
  },
}))
const told: string[] = []
vi.mock('@/composables/useToast', () => ({ showToast: (text: string) => { told.push(text) }, dismissToast: () => {} }))
vi.mock('./usePdfReaderOcr', () => ({ isGibberish: () => false }))
vi.mock('vue', async (real) => ({ ...await real<typeof import('vue')>(), onBeforeUnmount: () => {} }))
const { usePdfOcrTextLayer } = await import('./usePdfOcrTextLayer')

describe('usePdfOcrTextLayer: the file written with other pages while it is read', () => {
  beforeEach(() => { setActivePinia(createPinia()); reads = []; told.length = 0; beforePage = () => {} })
  function view(isEdited = false) {
    file = ['a', 'b', 'c', 'd', 'e']
    const pageIds = shallowRef<readonly number[]>([1, 2, 3, 4, 5]), pagesWritten = shallowRef(0), documentOf = (count: number) => ({ numPages: count }), pdfDocument = shallowRef(documentOf(5))
    let writing: Promise<void> = Promise.resolve(), added: Record<number, string> = {}
    const edits = {
      pageIds, pagesWritten, settled: () => writing,
      textLayer: async (results: Map<number, { pdf: string }>) => { added = Object.fromEntries([...results].map(([id, { pdf }]) => [id, pdf])); return true },
    }
    const ocr = effectScope().run(() => usePdfOcrTextLayer({ pdfDocument } as never, edits as never, async () => isEdited ? { bytes: [...file] as never } : { path: 'x.pdf' }))!
    /** The first page deleted, and the file saved: `writing` lasts till the new file is there. */
    const deleteFirstAndSave = () => {
      pageIds.value = [2, 3, 4, 5]
      pdfDocument.value = documentOf(4)
      pagesWritten.value++
      writing = nextTick().then(() => { file = ['b', 'c', 'd', 'e'] })
      return writing
    }
    return { ocr, deleteFirstAndSave, added: () => added }
  }

  it('each page gets its own text, those not read yet at their new places; one read meanwhile is read again', async () => {
    const { ocr, deleteFirstAndSave, added } = view()
    beforePage = async (place) => { if (place === 2 && file.length === 5) await deleteFirstAndSave() }
    await ocr.start('', false)
    expect(added()).toEqual({ 1: 'a', 2: 'b', 3: 'c', 4: 'd', 5: 'e' })
    expect(reads).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(ocr.progress.value).toMatchObject({ done: 5, total: 5 })
  })
  it("the document's own bytes are read on: a write changes nothing in them", async () => {
    const { ocr, deleteFirstAndSave, added } = view(true)
    beforePage = async (place) => { if (place === 2 && file.length === 5) await deleteFirstAndSave() }
    await ocr.start('', false)
    expect(added()).toEqual({ 1: 'a', 2: 'b', 3: 'c', 4: 'd', 5: 'e' })
    expect(reads.length).toBe(5)
  })
  it('stopped by the reader meanwhile: nothing is put in', async () => {
    const { ocr, deleteFirstAndSave, added } = view()
    beforePage = async (place) => { if (place === 2 && file.length === 5) { ocr.cancel(); await deleteFirstAndSave() } }
    await ocr.start('', false)
    expect([added(), ocr.running.value]).toEqual([{}, false])
  })
})
