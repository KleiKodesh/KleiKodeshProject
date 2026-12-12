import { describe, expect, it } from 'vitest'
import { FastDocViewInputReplay } from './fastDocViewInputReplay'

const frame = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('FastDocViewInputReplay', () => {
  it('replays in order, one at a time, waiting while the editor is busy', async () => {
    let busy = true
    let text = ''
    const replay = new FastDocViewInputReplay<string>(() => busy, frame, (key) => { text += key })
    replay.push('b', 'c')
    replay.push('d')
    await frame()
    expect(text).toBe('')
    busy = false
    for (let i = 0; i < 5; i++) await frame()
    expect(text).toBe('bcd')
    expect(replay.pending).toBe(false)
  })

  it('an Enter replayed makes the editor busy: the letter after it waits for the new row', async () => {
    let awaitingRow = false
    const typed: string[] = []
    const replay = new FastDocViewInputReplay<string>(() => awaitingRow, frame, (key) => {
      // the letter lands in the paragraph the caret is in when it is typed
      typed.push(key === 'Enter' ? 'Enter' : `${key}@${awaitingRow ? 'old row' : 'new row'}`)
      if (key === 'Enter') awaitingRow = true
    })
    replay.push('Enter', 'x')
    await frame()
    expect(typed).toEqual(['Enter'])
    awaitingRow = false        // the new row mounted, the caret placed in it
    for (let i = 0; i < 5; i++) await frame()
    expect(typed).toEqual(['Enter', 'x@new row'])
  })
})
