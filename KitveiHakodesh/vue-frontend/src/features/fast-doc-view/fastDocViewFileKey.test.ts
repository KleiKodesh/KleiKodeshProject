import { describe, expect, it } from 'vitest'
import { fastDocViewFileKey, isSavedForFile } from './fastDocViewFileKey'

describe('fastDocViewFileKey', () => {
  it('gives one key to every spelling of a path', () => {
    const key = fastDocViewFileKey('C:\\Docs\\Report.docx')
    for (const spelling of ['c:/docs/report.DOCX', 'C:\\Docs\\\\Report.docx', 'C:\\Docs\\.\\Old\\..\\Report.docx',
      '\\\\?\\C:\\Docs\\Report.docx', ' C:\\Docs\\Report.docx\\'])
      expect(fastDocViewFileKey(spelling)).toBe(key)
    expect(fastDocViewFileKey('C:\\Docs\\Other.docx')).not.toBe(key)
  })

  it('keeps a network path a network path (.. never climbs above the share)', () => {
    expect(fastDocViewFileKey('//Server/Share/../a.doc')).toBe('\\\\server\\share\\a.doc')
    expect(fastDocViewFileKey('\\\\?\\UNC\\Server\\Share\\a.doc')).toBe('\\\\server\\share\\a.doc')
    expect(fastDocViewFileKey('C:\\..\\a.doc')).toBe('c:\\a.doc')
  })

  it('takes a state saved for the same file or before the file was recorded, never another file', () => {
    expect(isSavedForFile(undefined, 'C:\\a.doc')).toBe(true)
    expect(isSavedForFile('c:/A.doc', 'C:\\a.doc')).toBe(true)
    expect(isSavedForFile('C:\\b.doc', 'C:\\a.doc')).toBe(false)
    expect(isSavedForFile('C:\\b.doc', null)).toBe(false)
  })
})
