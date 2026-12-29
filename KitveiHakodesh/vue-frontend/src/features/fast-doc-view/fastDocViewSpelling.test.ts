// @vitest-environment jsdom
// The word the caret is in is underlined once the caret leaves it (LibreOffice wrong.cxx SwWrongList::Fresh), and only a paragraph
// whose drawing changed is asked about.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, nextTick, ref, type EffectScope } from 'vue'

const asked = vi.fn()
let isDown = false, hasDictionary = true
let answer: Promise<void> | null = null
/** Every word holding an x is wrong. */
const wrongWords = (text: string) => [...text.matchAll(/\S+/g)].filter((word) => word[0].includes('x')).map((word) => ({ start: word.index, length: word[0].length }))
vi.mock('@/webview-host/notebooksApi', () => ({
  spellCheckTexts: async (texts: string[]) => { asked(texts); await answer; if (isDown) throw new Error('down'); if (!hasDictionary) throw new Error('Windows has no spell checking dictionary for "he"'); return texts.map(wrongWords) },
  spellSuggest: async () => [],
}))

import { SPELLING_HIGHLIGHT, useFastDocViewSpelling } from './useFastDocViewSpelling'

const highlights = new Map<string, Set<Range>>()
let scope: EffectScope | null = null
let host: HTMLElement
let splice: (first: number, oldLast: number, newLast: number) => void
beforeEach(() => {
  vi.useFakeTimers()
  Object.assign(window, { CSS: { highlights }, Highlight: Set })
  host = document.createElement('div')
  document.body.append(host)
})
afterEach(() => { scope?.stop(); scope = null; host.remove(); getSelection()!.removeAllRanges(); vi.useRealTimers(); asked.mockClear(); hasDictionary = true; answer = null })

const row = (block: number, text: string) => {
  const made = document.createElement('div')
  made.innerHTML = `<div class="paged-block" data-block="${block}" data-fast-doc-view-text-root><p>${text}</p></div>`
  return made.firstElementChild as HTMLElement
}
const rest = async () => { await nextTick(); await vi.advanceTimersByTimeAsync(500) }
const textOf = (block: number) => host.querySelector(`[data-block="${block}"] p`)!.firstChild as Text
const underlined = () => [...highlights.get(SPELLING_HIGHLIGHT) ?? []].map(String).sort()
/** jsdom tells the selection's change in a task of its own. */
const caret = async (block: number, at: number, end = at) => { getSelection()!.setBaseAndExtent(textOf(block), at, textOf(block), end); await vi.advanceTimersByTimeAsync(1) }
const type = async (block: number, at: number, text: string) => { textOf(block).insertData(at, text); await caret(block, at + text.length) }

async function opened(...texts: string[]) {
  texts.forEach((text, block) => host.append(row(block, text)))
  scope = effectScope()
  scope.run(() => useFastDocViewSpelling({
    host: ref(host), editor: { placeAt: () => null, replaceText: () => {} }, onSpliced: (listener) => { splice = listener; return () => {} },
  }))
  await rest()
  asked.mockClear()
}

describe('no dictionary', () => {
  it('nothing of the rows drawn from then on is kept: they are as big as the pages view they were in', async () => {
    hasDictionary = false
    const told = vi.spyOn(console, 'error').mockImplementation(() => {})
    await opened('aa ')
    const kept = vi.spyOn(Set.prototype, 'add')
    host.append(row(1, 'bb'))
    await type(0, 3, 'cc')
    await rest()
    const rows = kept.mock.calls.filter(([one]) => one instanceof Element && one.matches('.paged-block'))
    kept.mockRestore()
    told.mockRestore()
    expect(rows).toEqual([])
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('a check long in coming', () => {
  it('rows drawn and gone meanwhile are not kept for it, nor asked about after it', async () => {
    await opened('aa ')
    let come = () => {}
    answer = new Promise<void>((resolve) => { come = resolve })
    await type(0, 3, 'cc')
    await rest()
    const gone = row(1, 'bb')
    const added = vi.spyOn(Set.prototype, 'add'), deleted = vi.spyOn(Set.prototype, 'delete')
    host.append(gone)
    await rest()
    gone.remove()
    await rest()
    const has = (calls: unknown[][]) => calls.some(([one]) => one === gone)
    const seen = [has(added.mock.calls), has(deleted.mock.calls)]
    added.mockRestore()
    deleted.mockRestore()
    expect(seen).toEqual([true, true])
    asked.mockClear()
    come()
    await rest()
    expect(asked).not.toHaveBeenCalled()
  })
})

describe('the word the caret is in', () => {
  it('typed wrong: no underline while the caret rests at its end, one after a space', async () => {
    await opened('aa ')
    await type(0, 3, 'bx')
    await rest()
    expect(underlined()).toEqual([])
    await type(0, 5, ' ')
    await rest()
    expect(underlined()).toEqual(['bx'])
  })

  it.each([['an arrow before it', 0, 2], ['a click in another paragraph', 1, 1], ['the start of its paragraph', 0, 0]])('left by %s: underlined at once, nothing asked', async (_name, block, at) => {
    await opened('aa ', 'cc')
    await type(0, 3, 'bx')
    await rest()
    asked.mockClear()
    await caret(0, 4)      // still in it
    expect(underlined()).toEqual([])
    await caret(block, at)
    expect(underlined()).toEqual(['bx'])
    expect(asked).not.toHaveBeenCalled()
  })

  it('left by Enter: underlined', async () => {
    await opened('aa ')
    await type(0, 3, 'bx')
    host.append(row(1, 'dd'))
    splice(0, 0, 1)
    await caret(1, 0)
    await rest()
    expect(underlined()).toEqual(['bx'])
  })

  it('left after its check failed: asked again, underlined', async () => {
    await opened('aa ', 'cc')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    isDown = true
    await type(0, 3, 'bx')
    await rest()
    isDown = false
    await caret(1, 1)
    await rest()
    expect(underlined()).toEqual(['bx'])
  })

  it('its checks keep failing: asked once more at a caret move, then only when the text changes', async () => {
    await opened('aa ', 'cc')
    vi.spyOn(console, 'error').mockImplementation(() => {})
    isDown = true
    await type(0, 3, 'bx')
    await rest()
    asked.mockClear()
    for (const at of [1, 2, 1, 2]) { await caret(1, at); await rest() }
    expect(asked).toHaveBeenCalledTimes(1)
    await type(0, 5, 'a')
    await rest()
    expect(asked).toHaveBeenCalledTimes(2)
    isDown = false
  })

  it('the window left and come back to: the caret is still in it, no underline', async () => {
    await opened('aa ')
    await type(0, 3, 'bx')
    await rest()
    window.dispatchEvent(new Event('blur'))
    await rest()
    expect(underlined()).toEqual([])
  })

  it('selected: underlined', async () => {
    await opened('aa ')
    await type(0, 3, 'bx')
    await caret(0, 3, 5)
    await rest()
    expect(underlined()).toEqual(['bx'])
  })

  it('underlined before: stays so while it is typed in, until it is right', async () => {
    await opened('aa bx cc')
    expect(underlined()).toEqual(['bx'])
    await caret(0, 5)
    await type(0, 5, 'd')
    await rest()
    expect(underlined()).toEqual(['bxd'])
    // drawn again from the file meanwhile
    textOf(0).data = 'aa bxde cc'
    host.replaceChild(row(0, 'aa bxde cc'), host.firstElementChild!)
    await caret(0, 7)
    await rest()
    expect(underlined()).toEqual(['bxde'])
    textOf(0).deleteData(4, 1)
    await caret(0, 4)
    await rest()
    expect(underlined()).toEqual([])
  })
})

describe('what is asked', () => {
  it('the paragraph typed in alone; one drawn again with the same text: nothing, and it keeps its underline', async () => {
    await opened('ax', 'bx', 'cc')
    await type(2, 2, 'x ')
    await rest()
    expect(asked.mock.calls).toEqual([[['ccx ']]])
    asked.mockClear()
    host.replaceChild(row(1, 'bx'), host.children[1]!)
    await rest()
    expect(asked).not.toHaveBeenCalled()
    expect(underlined()).toEqual(['ax', 'bx', 'ccx'])
  })

  it('a paragraph not changed is not read', async () => {
    await opened('ax', 'bx')
    const read = vi.spyOn(textOf(0), 'data', 'get')
    await type(1, 0, 'c ')
    await rest()
    expect(read).not.toHaveBeenCalled()
  })

  it('after many edits the underlines are those of a check of every paragraph', async () => {
    const texts = ['ax bb cx', 'dd ex', 'ff', 'gx hx']
    await opened(...texts)
    let seed = 7
    const random = (below: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % below
    for (let step = 0; step < 200; step++) {
      const block = random(4), text = textOf(block)
      const at = random(text.length + 1)
      const kind = random(4)
      if (kind === 0) host.replaceChild(row(block, text.data), host.children[block]!)
      else if (kind === 1 && text.length > 1) { text.deleteData(Math.min(at, text.length - 1), 1); await caret(block, Math.min(at, text.length)) }
      else await type(block, at, 'x a'[random(3)]!)
      if (random(3) === 0) await rest()
    }
    getSelection()!.removeAllRanges()
    await rest()
    const all = [0, 1, 2, 3].flatMap((block) => wrongWords(textOf(block).data).map(({ start, length }) => textOf(block).data.slice(start, start + length)))
    expect(underlined()).toEqual(all.sort())
  })
})
