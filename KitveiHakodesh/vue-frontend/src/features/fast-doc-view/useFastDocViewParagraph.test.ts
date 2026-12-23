import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'
import { DEFAULT_LOOKS, useFastDocViewParagraph, type FastDocViewParagraphEditor } from './useFastDocViewParagraph'

vi.mock('@/composables/detachedWindow/hostWindow', () => ({ useHostWindow: () => ({}) }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))
vi.mock('./useFastDocViewSpaceMarks', () => ({ useFastDocViewSpaceMarks: () => {} }))

let scope: EffectScope | null = null
beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { scope?.stop(); scope = null; vi.useRealTimers() })

/** Two paragraphs, the caret in one of them; reads and edits are answered in the order they were asked, as the service does. */
function setup() {
  const borders = [new Set(['bottom']), new Set<string>()]
  const caret = ref(0), version = ref(0)
  let queue = Promise.resolve()
  const queued = <T>(act: () => T) => { const done = queue.then(act); queue = done.then(() => {}); return done }
  const editor = {
    captureFormatTarget: () => ({ places: [{ block: caret.value, offset: 0 }] }),
    placeToLookAt: async (at: { block: number; offset: number }) => at,
    caretBlock: caret,
    applyParagraphFormat: (target: { places: { block: number }[] }, format: { borders?: string }) => void queued(() => {
      for (const side of format.borders?.split(',') ?? []) {
        const of = borders[target.places[0]!.block]!
        if (side.endsWith('+')) of.add(side.slice(0, -1)); else of.delete(side.slice(0, -1))
      }
      version.value++
    }),
  } as unknown as FastDocViewParagraphEditor
  scope = effectScope()
  const paragraph = scope.run(() => useFastDocViewParagraph({
    editor, host: ref(null), marksHost: ref(null), contentVersion: () => version.value,
    looksOf: (block) => queued(() => ({ ...DEFAULT_LOOKS, borders: [...borders[block]!] as typeof DEFAULT_LOOKS.borders })),
  }))!
  return { paragraph, borders, caret, settle: () => vi.advanceTimersByTimeAsync(500) }
}

describe('paragraph commands that turn off what is there', () => {
  it('decide by the paragraph the caret is in now, not by the look still shown', async () => {
    const { paragraph, borders, caret, settle } = setup()
    await settle()
    expect(paragraph.borderLit('bottom')).toBe(true)
    caret.value = 1
    void paragraph.refresh()          // the caret moved (selectionchange): its look is read a moment later
    paragraph.border('bottom')
    await settle()
    expect([...borders[1]!]).toEqual(['bottom'])
    expect([...borders[0]!]).toEqual(['bottom'])
  })

  it('pressed twice at once: put on and taken off again', async () => {
    const { paragraph, borders, caret, settle } = setup()
    await settle()
    caret.value = 1
    void paragraph.refresh()
    paragraph.border('bottom')
    paragraph.border('bottom')
    await settle()
    expect([...borders[1]!]).toEqual([])
    paragraph.border('bottom')
    paragraph.border('bottom')
    paragraph.border('bottom')
    await settle()
    expect([...borders[1]!]).toEqual(['bottom'])
  })
})
