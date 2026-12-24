// @vitest-environment jsdom
// The look of a table's paragraph: asked by the paragraph's number alone, and not again while the caret stays in it.
import { expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'

vi.mock('@/composables/useToast', () => ({ showToast: vi.fn() }))
vi.mock('@/shortcuts/shortcutsStore', () => ({ useShortcutsStore: () => ({ which: () => null, textFor: () => '' }) }))

import { useFastDocViewEditor } from './useFastDocViewEditor'
import { DEFAULT_LOOKS, useFastDocViewParagraph } from './useFastDocViewParagraph'

it('the cell the caret is in, without the table\'s text from the service', async () => {
  const host = document.createElement('div')
  host.contentEditable = 'true'
  host.innerHTML = '<div class="paged-block" data-block="0" data-fast-doc-view-text-root><table><tr><td><p>אבג</p><p>דה</p></td><td><p>וזח</p></td></tr></table></div>'
  document.body.append(host)
  const paragraphText = vi.fn(async () => '')
  const session = { filePath: 'x.docx', edit: vi.fn(), drawLocally: vi.fn(), paragraphText, knownText: () => 'אבג\rדה\x07וזח', save: vi.fn(), settled: async () => {}, attachEditor: () => {} }
  const fastDocument = {
    blockAt: () => ({ kind: 'table', html: '' }), isBlockFresh: () => true, blockCount: ref(1), onSpliced: () => () => {}, onWholeChange: () => () => {}, origin: {}, summary: ref(null),
  }
  const looksOf = vi.fn(async () => DEFAULT_LOOKS)
  const scope = effectScope()
  scope.run(() => {
    const editor = useFastDocViewEditor({
      session: session as never, fastDocument: fastDocument as never, host: ref(host), blockElement: () => host.firstElementChild as HTMLElement, revealIndex: () => {}, scrollToIndex: () => {},
    })
    useFastDocViewParagraph({ editor, host: ref(host), marksHost: ref(null), looksOf, contentVersion: () => 0, isInText: () => true })
  })
  const caret = async (paragraph: number, at: number) => {
    getSelection()!.collapse(host.querySelectorAll('p')[paragraph]!.firstChild, at)
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  await caret(2, 1)
  await caret(2, 3)
  await caret(1, 0)
  expect(looksOf.mock.calls).toEqual([[0, 2], [0, 1]])
  expect(paragraphText).not.toHaveBeenCalled()
  scope.stop()
})
