// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { effectScope, nextTick, shallowRef } from 'vue'
import { useFastDocViewNotes } from './useFastDocViewNotes'
import type { FastDocViewApi, FastDocViewNote, FastDocViewSummary } from '@/webview-host/fastDocViewApi'

async function settle() {
  for (let i = 0; i < 20; i++) { await Promise.resolve(); await nextTick() }
}

describe('useFastDocViewNotes - provisional notes', () => {
  it('fetches provisional notes again once the index completes, keeping them shown meanwhile', async () => {
    const state = { complete: false, fetches: [] as Array<[number, number]> }
    const note = (index: number): FastDocViewNote => {
      const isProvisional = !state.complete && index === 2
      return { kind: 'footnote', number: index + 1, label: String(index + 1), html: isProvisional ? 'see' : `note ${index}`, ...(isProvisional ? { provisional: true } : {}) }
    }
    const api = {
      // like the service: only the notes from `from` on
      noteBlocks: async (_id: string, from: number) => Int32Array.from([0, 1, 2, 3]).slice(from),
      notes: async (_id: string, first: number, count: number) => {
        state.fetches.push([first, count])
        return Array.from({ length: Math.max(0, Math.min(4, first + count) - first) }, (_, i) => note(first + i))
      },
    } as unknown as FastDocViewApi
    const summary = shallowRef<FastDocViewSummary | null>({ documentId: 'doc', footnoteCount: 4, endnoteCount: 0, isIndexComplete: false } as unknown as FastDocViewSummary)
    const scope = effectScope()
    const notes = scope.run(() => useFastDocViewNotes({ api, summary }))!
    await settle()
    await notes.ensureNotes(0, 4)
    expect(notes.noteAt(2)?.html).toBe('see')
    expect(notes.noteAt(2)?.provisional).toBe(true)
    const version = notes.refetchVersion.value
    state.complete = true
    summary.value = { ...summary.value!, isIndexComplete: true }
    await settle()
    expect(notes.refetchVersion.value).toBe(version + 1)
    expect(notes.noteAt(2)?.html).toBe('see')        // still shown until the new copy arrives
    state.fetches.length = 0
    await notes.ensureNotes(0, 4)
    expect(state.fetches).toEqual([[2, 1]])           // only the provisional note is fetched again
    expect(notes.noteAt(2)?.html).toBe('note 2')
    expect(notes.noteAt(2)?.provisional).toBeUndefined()
    scope.stop()
  })

  it('keeps the notes listed while the copy a save opened is still being indexed', async () => {
    const lists: string[] = []
    const api = {
      noteBlocks: async (id: string, from: number) => { lists.push(id); return Int32Array.from(id === 'saved' ? [0, 7, 9] : [0, 7]).slice(from) },
      notes: async () => [],
    } as unknown as FastDocViewApi
    const summary = shallowRef<FastDocViewSummary | null>({ documentId: 'doc', footnoteCount: 2, endnoteCount: 0, isIndexComplete: true } as unknown as FastDocViewSummary)
    const scope = effectScope()
    const notes = scope.run(() => useFastDocViewNotes({ api, summary }))!
    await settle()
    expect(notes.noteCount.value).toBe(2)
    lists.length = 0
    summary.value = { ...summary.value!, documentId: 'saved', footnoteCount: 0, isIndexComplete: false }
    await settle()
    expect(notes.noteCount.value).toBe(2)
    expect(lists).toEqual([])
    summary.value = { ...summary.value!, footnoteCount: 3, isIndexComplete: true }
    await settle()
    expect(notes.noteCount.value).toBe(3)
    expect(lists).toEqual(['saved'])
    scope.stop()
  })
})

describe('useFastDocViewNotes - the list as an edit tells it', () => {
  async function opened() {
    const asked = { lists: 0, notes: [] as [number, number][] }
    const state = { blocks: [2, 5, 5, 9, 12] }
    const api = {
      noteBlocks: async (_id: string, from: number) => { asked.lists++; return Int32Array.from(state.blocks).slice(from) },
      notes: async (_id: string, first: number, count: number) => {
        asked.notes.push([first, count])
        return state.blocks.slice(first, first + count).map((block, i) => ({ kind: 'footnote', number: first + i + 1, label: String(first + i + 1), html: `at ${block}` }))
      },
    } as unknown as FastDocViewApi
    const summary = shallowRef<FastDocViewSummary | null>({ documentId: 'doc', footnoteCount: 5, endnoteCount: 0, isIndexComplete: true } as unknown as FastDocViewSummary)
    const scope = effectScope()
    const notes = scope.run(() => useFastDocViewNotes({ api, summary }))!
    await settle()
    await notes.ensureNotes(0, 5)
    asked.lists = 0
    asked.notes.length = 0
    return { notes, asked, state, scope }
  }
  const told = (blocks: number[], first: number, oldLast: number) => ({ blocks: Int32Array.from(blocks), changed: { first, oldLast } })

  it('an Enter before the notes moves them: no list and no text is read', async () => {
    const { notes, asked, scope } = await opened()
    const version = notes.refetchVersion.value
    notes.reload(told([2, 6, 6, 10, 13], 3, 3))
    expect(notes.noteAt(1)?.blockIndex).toBe(6)
    expect(notes.noteAt(4)?.blockIndex).toBe(13)
    expect(notes.noteAt(4)?.html).toBe('at 12')
    expect(notes.noteBlockAt(0)).toBe(2)
    await notes.ensureNotes(0, 5)
    expect(asked).toEqual({ lists: 0, notes: [] })
    expect(notes.refetchVersion.value).toBe(version)
    expect(notes.isRefreshing.value).toBe(false)
    scope.stop()
  })

  it('a note made: the list grows, only it and the later notes (other numbers) are read again', async () => {
    const { notes, asked, state, scope } = await opened()
    state.blocks = [2, 4, 5, 5, 9, 12]
    notes.reload(told(state.blocks, 4, 4))
    expect(notes.noteCount.value).toBe(6)
    expect(notes.noteAt(0)?.html).toBe('at 2')
    expect(notes.noteAt(5)?.label).toBe('5')          // still drawn with its old number until read
    await notes.ensureNotes(0, 6)
    expect(asked.lists).toBe(0)
    expect(asked.notes).toEqual([[1, 5]])
    expect(notes.noteAt(5)?.label).toBe('6')
    scope.stop()
  })

  it('a paragraph with notes deleted', async () => {
    const { notes, asked, state, scope } = await opened()
    state.blocks = [2, 8, 11]
    notes.reload(told(state.blocks, 5, 5))
    expect(notes.noteCount.value).toBe(3)
    expect(notes.noteAt(1)?.html).toBe('at 9')
    expect(notes.noteAt(1)?.blockIndex).toBe(8)
    await notes.ensureNotes(0, 3)
    expect(asked).toEqual({ lists: 0, notes: [[1, 2]] })
    scope.stop()
  })

  it('one of two notes of a paragraph deleted: the one left is read again', async () => {
    const { notes, asked, state, scope } = await opened()
    state.blocks = [2, 5, 9, 12]
    notes.reload(told(state.blocks, 5, 5))
    await notes.ensureNotes(0, 4)
    expect(asked).toEqual({ lists: 0, notes: [[1, 3]] })
    scope.stop()
  })

  it('an undo of several steps: the list as told, every text read again', async () => {
    const { notes, asked, state, scope } = await opened()
    state.blocks = [3, 9]
    notes.reload({ blocks: Int32Array.from(state.blocks), changed: null })
    expect(notes.noteCount.value).toBe(2)
    await notes.ensureNotes(0, 2)
    expect(asked).toEqual({ lists: 0, notes: [[0, 2]] })
    expect(notes.noteAt(0)?.html).toBe('at 3')
    scope.stop()
  })

  it('told while the list is being read: what was told stays', async () => {
    const { notes, scope } = await opened()
    notes.reload()
    notes.reload(told([1, 2], 0, 20))
    await settle()
    expect([notes.noteBlockAt(0), notes.noteBlockAt(1), notes.noteCount.value]).toEqual([1, 2, 2])
    expect(notes.isRefreshing.value).toBe(false)
    scope.stop()
  })
})
