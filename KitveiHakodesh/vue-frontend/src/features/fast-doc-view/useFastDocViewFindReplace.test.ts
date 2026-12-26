// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { effectScope, ref, type EffectScope } from 'vue'

const showToast = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useToast', () => ({ showToast }))
vi.mock('./fastDocViewFindHighlights', () => ({ FIND_CURRENT_HIGHLIGHT: 'current', FIND_HIGHLIGHT: 'all', useFindHighlights: () => ({ setRanges: () => {} }) }))

import { t as message } from '@/i18n'
import { FastDocViewTextChanged } from './fastDocViewEditing'
import { useFastDocViewFindReplace } from './useFastDocViewFindReplace'
import { useFastDocViewSearch } from './useFastDocViewSearch'

let scope: EffectScope | null = null
afterEach(() => { scope?.stop(); scope = null; showToast.mockClear(); vi.useRealTimers() })

/** The side bar's search and replace over `texts`, the matches found and replaced as the service does. */
async function setUp(texts: string[], opens = 0) {
  vi.useFakeTimers()
  const file = { texts, opens, replaced: [] as [number, number][], searches: 0 }
  const settle = () => vi.advanceTimersByTimeAsync(3000)
  scope = effectScope()
  const made = scope.run(() => {
    let find: ReturnType<typeof useFastDocViewFindReplace> | null = null
    const search = useFastDocViewSearch({
      api: {} as never, documentId: () => 'd', currentBlock: () => 0,
      stepper: (id: string, text: string, from: number, max: number) => find!.stepper(id, text, from, max),
    } as Parameters<typeof useFastDocViewSearch>[0])
    find = useFastDocViewFindReplace({
      search, documentId: () => 'd', host: ref(null), shown: () => true, opens: () => file.opens, onBlocksChanged: () => () => {}, land: () => {},
      find: async ({ query }) => {
        file.searches++
        const counts = file.texts.map((text) => text.split(query).length - 1)
        const hitBlocks = counts.flatMap((count, block) => count ? [block] : [])
        return { hitBlocks, hitCounts: hitBlocks.map((block) => counts[block]!), nextBlock: -1, reachedEnd: true, provisionalBlocks: [] }
      },
      editor: {
        sendPendingTyping: () => {},
        replaceMatches: async (action, given) => {
          if (given !== file.opens) throw new FastDocViewTextChanged()
          file.replaced.push([action.block, action.occurrence])
          file.texts[action.block] = action.occurrence < 0 ? file.texts[action.block]!.split(action.query).join(action.text) : file.texts[action.block]!.replace(action.query, action.text)
          return { replaced: 1 } as never
        },
      },
    })
    return { find, search }
  })!
  made.search.query.value = 'ab'
  await settle()
  made.find.replaceText.value = 'c'
  return { file, settle, ...made }
}

describe('useFastDocViewFindReplace', () => {
  it('a match shown is replaced by the first press, in a file opened again before the search too', async () => {
    const t = await setUp(['ab', 'x ab'])
    t.file.opens++
    t.search.query.value = 'a'
    await t.settle()
    t.find.noteShown(t.search.currentMatchAsBlock())
    void t.find.replaceOne()
    await t.settle()
    expect(t.file.replaced).toEqual([[0, 0]])
  })
  it('the file opened again after the search: searched again, the first press shows the match, the next replaces it', async () => {
    const t = await setUp(['ab', 'x ab'])
    t.find.noteShown(t.search.currentMatchAsBlock())
    t.file.opens++
    t.file.texts = ['x', 'ab']
    const before = t.file.searches
    void t.find.replaceOne()
    await t.settle()
    expect(t.file.searches).toBeGreaterThan(before)
    expect(t.file.replaced).toEqual([])
    void t.find.replaceOne()
    await t.settle()
    expect(t.file.replaced).toEqual([[1, 0]])
    expect(showToast).not.toHaveBeenCalled()
  })
  it('opened again while Replace All is on its way: told, nothing replaced', async () => {
    const t = await setUp(['ab', 'x ab'])
    const refresh = t.search.refresh
    t.file.opens++
    t.search.refresh = async () => { await refresh(); t.file.opens++ }
    void t.find.replaceAll()
    await t.settle()
    expect(t.file.replaced).toEqual([])
    expect(showToast).toHaveBeenCalledWith(message('notebooks.textChanged'), expect.anything())
  })
})
