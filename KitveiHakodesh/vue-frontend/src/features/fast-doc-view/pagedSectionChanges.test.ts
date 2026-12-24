import { describe, expect, it } from 'vitest'
import type { PagedSection } from '@fast-doc-view-paged'
import { PagedSectionChanges } from './pagedSectionChanges'

const section = (firstBlockIndex: number, columnCount = 1) => ({ firstBlockIndex, columnCount, start: 'NextPage' }) as PagedSection
const later = () => { let end!: () => void; const promise = new Promise<void>(resolve => { end = resolve }); return { promise, end } }
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

/** A document of 100 blocks, two sections; `served`: what the service says of the sections. */
function open() {
  const said: number[][] = [], failures: unknown[] = [], state = { served: [section(0), section(50)], blocks: 100, refresh: null as Promise<void> | null }
  const source = {
    sections: state.served as readonly PagedSection[],
    knownBlockCount: () => state.blocks,
    async refresh() { await state.refresh; source.sections = state.served },
  }
  const changes = new PagedSectionChanges(source, async pairs => { said.push(pairs) }, error => failures.push(error))
  changes.grown(0)
  return { said, failures, state, source, changes }
}

describe('PagedSectionChanges', () => {
  it('lays a changed section out again after the edit that came before its turn renumbered it', async () => {
    const { said, state, changes } = open(), layout = later()
    // the setup of the second section changes in place, its last block 99; an Enter in the first section while that is laid out
    void changes.laysOut(layout.promise)
    changes.follow()
    changes.renumber(10, 10, 11)
    state.served = [section(0), section(51, 2)]; state.blocks = 101
    await settle()
    expect(said).toEqual([])
    layout.end()
    await settle()
    expect(said).toEqual([[51, 100]])
  })

  it('sees a change that the growing index read first', async () => {
    const { said, state, source, changes } = open()
    state.served = [section(0, 2), section(50), section(120)]; state.blocks = 200
    await source.refresh()
    changes.grown(100)
    changes.follow()
    await settle()
    expect(said).toEqual([[0, 49]])
  })

  it('says nothing where only the numbers moved, and nothing twice', async () => {
    const { said, state, changes } = open()
    changes.renumber(10, 12, 10)
    state.served = [section(0), section(48)]; state.blocks = 98
    changes.follow()
    await settle()
    state.served = [section(0), section(48, 3)]
    changes.follow(); changes.follow()
    await settle()
    changes.follow()
    await settle()
    expect(said).toEqual([[48, 97]])
  })

  it('lays out a section that an undo brought back, also when the index was read first', async () => {
    const { said, state, source, changes } = open()
    changes.renumber(40, 60, 40)
    state.served = [section(0)]; state.blocks = 80
    changes.follow()
    await settle()
    changes.renumber(40, 40, 60)
    state.served = [section(0), section(50, 2)]; state.blocks = 100
    await source.refresh()
    changes.grown(100)
    changes.follow()
    await settle()
    expect(said).toEqual([[0, 79], [0, 99]])
  })

  it('hands a layout on at once and goes on after one that failed', async () => {
    const { said, failures, state, changes } = open()
    await expect(changes.laysOut(Promise.reject(new Error('layout')))).rejects.toThrow('layout')
    state.refresh = Promise.reject(new Error('service'))
    changes.follow()
    await settle()
    state.refresh = null
    state.served = [section(0, 2), section(50, 2)]
    changes.follow()
    await settle()
    expect(failures).toHaveLength(1)
    expect(said).toEqual([[0, 99]])
  })

  it('tells the headers changed after the layouts under way, once: the stories typed in, or all with the sections read again', async () => {
    const { source, failures } = open(), layout = later(), said: [readonly number[] | null, boolean][] = []
    const changes = new PagedSectionChanges(source, async () => {}, error => failures.push(error), async (stories, refresh) => { said.push([stories, refresh !== null]) })
    void changes.laysOut(layout.promise)
    changes.followHeaders([3]); changes.followHeaders([3]); changes.followHeaders([4])
    await settle()
    expect(said).toEqual([])
    layout.end()
    await settle()
    expect(said).toEqual([[[3, 4], false]])
    changes.followHeaders([3]); changes.followHeaders(null); changes.followHeaders([4])
    await settle()
    expect(said.slice(1)).toEqual([[null, true]])
    expect(failures).toEqual([])
  })
})
