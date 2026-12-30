import { describe, expect, it } from 'vitest'
import { searchSteps } from './folderSearchSteps'

describe('the steps of a search', () => {
  // catches: indexed folders first and the rest after them, instead of the UserSpace order; catalog paths sent to the disk search
  it('follow the order of the folders, each with what is left out of its own kind', () => {
    const search = { folders: ['C:\\a', 'catalog:\\1', 'D:\\b', 'D:\\c', 'C:\\d'], skipped: ['C:\\a\\x', 'catalog:\\1\\b5'] }
    expect(searchSteps(search, ['C:\\a', 'C:\\d'])).toEqual([
      { kind: 'index', folders: ['C:\\a'], skipped: ['C:\\a\\x'] },
      { kind: 'catalog', folders: ['catalog:\\1'], skipped: ['catalog:\\1\\b5'] },
      { kind: 'files', folders: ['D:\\b', 'D:\\c'], skipped: ['C:\\a\\x'] },
      { kind: 'index', folders: ['C:\\d'], skipped: ['C:\\a\\x'] },
    ])
  })
  // catches: an indexed folder inside one read file by file found twice
  it('leave a folder with a step of its own out of the one around it', () => {
    const steps = searchSteps({ folders: ['C:\\a', 'C:\\a\\in'], skipped: [] }, ['C:\\a\\in'])
    expect(steps.map((s) => s.skipped)).toEqual([['C:\\a\\in'], []])
  })
  it('take files picked by name together', () => {
    const steps = searchSteps({ folders: ['C:\\a.txt', 'catalog:\\1\\b2', 'C:\\b.txt', 'catalog:\\1\\b3'], skipped: [], together: true }, ['C:\\a.txt', 'C:\\b.txt'])
    expect(steps.map((s) => s.folders)).toEqual([['C:\\a.txt', 'C:\\b.txt'], ['catalog:\\1\\b2', 'catalog:\\1\\b3']])
  })
})
