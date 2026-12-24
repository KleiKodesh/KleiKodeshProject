// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import { effectScope, nextTick, ref, shallowRef } from 'vue'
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

  it('a save (a new id, the same notes) reads nothing and keeps the notes shown; another document is read', async () => {
    const lists: string[] = []
    const notesAsked: string[] = []
    const api = {
      noteBlocks: async (id: string, from: number) => { lists.push(id); return Int32Array.from([0, 7]).slice(from) },
      notes: async (id: string, first: number, count: number) => {
        notesAsked.push(id)
        return Array.from({ length: Math.min(2, first + count) - first }, (_, i) => ({ kind: 'footnote', number: first + i + 1, label: '', html: 'n' }) as FastDocViewNote)
      },
    } as unknown as FastDocViewApi
    const openedTimes = ref(1)
    const summary = shallowRef<FastDocViewSummary | null>({ documentId: 'doc', footnoteCount: 2, endnoteCount: 0, isIndexComplete: true } as unknown as FastDocViewSummary)
    const scope = effectScope()
    const notes = scope.run(() => useFastDocViewNotes({ api, summary, openedTimes }))!
    await settle()
    await notes.ensureNotes(0, 2)
    const version = notes.contentVersion.value
    lists.length = 0
    notesAsked.length = 0
    summary.value = { ...summary.value!, documentId: 'saved' }
    await settle()
    await notes.ensureNotes(0, 2)
    expect(lists).toEqual([])
    expect(notesAsked).toEqual([])
    expect(notes.contentVersion.value).toBe(version)
    // a big file: the saved copy's index is still building, then done - only what is not listed yet is asked
    summary.value = { ...summary.value!, documentId: 'saved again', footnoteCount: 0, isIndexComplete: false }
    await settle()
    expect(notes.noteCount.value).toBe(2)
    summary.value = { ...summary.value!, footnoteCount: 2, isIndexComplete: true }
    await settle()
    expect(notes.contentVersion.value).toBe(version)
    openedTimes.value++
    summary.value = { ...summary.value!, documentId: 'other' }
    await settle()
    expect(notes.contentVersion.value).toBe(version + 1)
    scope.stop()
  })
})
