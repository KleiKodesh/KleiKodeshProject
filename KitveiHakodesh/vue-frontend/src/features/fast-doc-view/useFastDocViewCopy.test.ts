// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, ref, type EffectScope } from 'vue'
import { withCopyOptions, type CopyOptions } from '@/composables/copyOptions'
import { CLEAN_TEXT } from '@/utils/hebrewTextProcessing'
import { useFastDocViewCopy } from './useFastDocViewCopy'

const POINTED = 'שָׁלוֹם'
const BARE = 'שלום'
const own = { copyCleanFlags: CLEAN_TEXT.NIKKUD } as CopyOptions

describe('copy in a Word document', () => {
  let scope: EffectScope
  let written: Record<string, Blob>[]
  const isSelectAll = ref(false)
  const viewport = document.createElement('div')

  beforeEach(() => {
    localStorage.clear()
    setActivePinia(createPinia())
    isSelectAll.value = false
    written = []
    vi.stubGlobal('ClipboardItem', class { constructor(public data: Record<string, Blob>) {} })
    Object.defineProperty(window, 'ClipboardItem', { value: ClipboardItem, configurable: true })
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { write: async (items: { data: Record<string, Blob> }[]) => { written.push(items[0]!.data) } } })
    viewport.innerHTML = `<div class="paged-page"><div class="paged-block" data-block="0"><p>${POINTED}</p></div></div>`
    document.body.append(viewport)
    getSelection()!.selectAllChildren(viewport.querySelector('p')!)
    scope = effectScope()
    scope.run(() => useFastDocViewCopy({
      viewport: () => viewport, isSelectAll, blockCount: () => 1, isRightToLeft: () => true, readBlocks: async () => [`<p>${POINTED}</p>`],
    }))
  })
  afterEach(() => { scope.stop(); viewport.remove(); vi.unstubAllGlobals() })

  function copy(): Record<string, string> {
    const data: Record<string, string> = {}
    const event = new Event('copy', { bubbles: true, cancelable: true })
    Object.assign(event, { clipboardData: { setData: (type: string, value: string) => { data[type] = value } } })
    viewport.querySelector('p')!.dispatchEvent(event)
    return data
  }

  it('takes the options of the copy asked for, and the next copy the defaults', () => {
    const cleaned = withCopyOptions(own, copy)
    expect(cleaned['text/plain']).toBe(BARE)
    expect(cleaned['text/html']).toContain(BARE)
    expect(copy()['text/plain']).toBe(POINTED)
  })

  it('keeps them through a select-all, written after the event is over', async () => {
    isSelectAll.value = true
    withCopyOptions(own, copy)
    await vi.waitFor(() => expect(written).toHaveLength(1))
    expect(await new Promise((done) => { const reader = new FileReader(); reader.onload = () => done(reader.result); reader.readAsText(written[0]!['text/plain']!) })).toBe(BARE)
  })
})
