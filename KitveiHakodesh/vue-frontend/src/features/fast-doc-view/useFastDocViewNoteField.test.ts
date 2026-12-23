// @vitest-environment jsdom
import { effectScope, ref } from 'vue'
import { describe, expect, it, vi } from 'vitest'
import { useFastDocViewNoteField, type NoteRange } from './useFastDocViewNoteField'

/** A note of a line and an empty last paragraph; what its commands send. */
function setUp() {
  const host = document.createElement('div')
  document.body.append(host)
  const content = { html: '<p>one</p><p></p>', paragraphs: ['one', ''] }
  const send = vi.fn(async () => true)
  const scope = effectScope()
  const field = scope.run(() => useFastDocViewNoteField({
    field: ref(host), content, prepareHtml: (html) => html, send, undo: async () => true, read: async () => content, gone: () => {}, changed: () => {},
  }))!
  field.draw()
  return { field, send, stop: () => { scope.stop(); host.remove() } }
}
const all: NoteRange = [{ paragraph: 0, offset: 0 }, { paragraph: 1, offset: 0 }]
const line: NoteRange = [{ paragraph: 0, offset: 0 }, { paragraph: 0, offset: 3 }]

describe('formatting a whole note', () => {
  for (const [what, act] of [
    ['bold', (field: ReturnType<typeof setUp>['field'], range: NoteRange) => field.applyRunFormat(range, { bold: true })],
    ['clear all', (field, range) => field.clearFormatting(range, true)],
    ['an alignment', (field, range) => field.applyParagraphFormat(range, { alignment: 'center' })],
  ] as [string, (field: ReturnType<typeof setUp>['field'], range: NoteRange) => void][]) {
    it(`${what}: all of the note takes its empty last paragraph, a part does not`, async () => {
      for (const [range, isWhole] of [[all, true], [line, false]] as const) {
        const t = setUp()
        act(t.field, range)
        await vi.waitFor(() => expect(t.send).toHaveBeenCalled())
        const [[edits]] = t.send.mock.calls as unknown as [[Record<string, unknown>[]]]
        expect(edits[0]!.toDocumentEnd === true).toBe(isWhole)
        t.stop()
      }
    })
  }
})
