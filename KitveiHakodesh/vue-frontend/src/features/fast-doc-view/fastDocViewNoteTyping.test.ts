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

it('a command that waits its turn acts where its key was pressed, though a note opened or closed since', () => {
  const queue: (() => void)[] = [], target = { selected: null, places: [{ block: 0, offset: 1 }, { block: 0, offset: 3 }] }
  const body = { commandInTurn: (command: () => void) => { queue.push(command) }, captureFormatTarget: () => target, applyRunFormat: vi.fn(), selectionLooks: () => 'the text\'s' }
  const field = { selection: () => [{ paragraph: 0, offset: 0 }, { paragraph: 0, offset: 1 }], applyRunFormat: vi.fn(), looks: () => 'the note\'s' }
  let note: typeof field | null = null
  const typing = withNoteTyping(body as never, () => note as never), looks: unknown[] = []
  const bold = () => { looks.push(typing.selectionLooks()); typing.applyRunFormat(typing.captureFormatTarget(), { bold: true }) }
  typing.commandInTurn(bold)
  note = field
  queue.shift()!()
  expect([looks, body.applyRunFormat.mock.calls, field.applyRunFormat.mock.calls]).toEqual([['the text\'s'], [[target, { bold: true }]], []])
  // (after it the note is asked again: its own commands do not wait)
  typing.commandInTurn(bold)
  expect([looks[1], queue.length, field.applyRunFormat.mock.calls.length]).toEqual(['the note\'s', 0, 1])
})
