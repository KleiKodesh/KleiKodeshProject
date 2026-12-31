// @vitest-environment jsdom
import { expect, it, vi } from 'vitest'
import { withNoteTyping } from './fastDocViewNoteTyping'

it('a command on the text reaches the editor with all it was given', () => {
  const applyParagraphFormat = vi.fn(), applyRunFormat = vi.fn(), clearFormatting = vi.fn()
  const editor = withNoteTyping({ applyParagraphFormat, applyRunFormat, clearFormatting } as unknown as Parameters<typeof withNoteTyping>[0], () => null)
  const target = { selected: null, places: [{ block: 0, offset: 0 }, { block: 0, offset: 1 }] } as unknown as Parameters<typeof editor.applyParagraphFormat>[0]
  const format = { alignment: 'visualLeft' as const }, drawnAs = () => ({ alignment: 'left' as const })
  editor.applyParagraphFormat(target, format, drawnAs)
  editor.applyRunFormat(target, { bold: true })
  editor.clearFormatting(target, true)
  expect(applyParagraphFormat).toHaveBeenCalledWith(target, format, drawnAs)
  expect(applyRunFormat).toHaveBeenCalledWith(target, { bold: true })
  expect(clearFormatting).toHaveBeenCalledWith(target, true)
})
