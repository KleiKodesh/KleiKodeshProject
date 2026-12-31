import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PdfCompressFrame } from './pdfCompressService'

const service = vi.hoisted(() => ({ compressPdf: vi.fn(), commitCompress: vi.fn(), discardCompress: vi.fn(), confirmCompress: vi.fn(), undoCompress: vi.fn() }))
vi.mock('./pdfCompressService', () => service)
const drafts = vi.hoisted(() => ({ of: new Set<string>() }))
vi.mock('../pdfDraft', () => ({ readPdfDrafts: async (path: string) => (drafts.of.has(path) ? [{}] : []) }))
import { pdfCompressRun as run, registerCompressViewer, startCompressRun } from './pdfCompressRun'

const frame = (over: Partial<PdfCompressFrame>): PdfCompressFrame => ({ phase: '', page: 0, pages: 0, done: false, originalBytes: 100, resultBytes: 0, savedPercent: 0, ...over })
const good = (jobId = 'job') => frame({ done: true, status: 'Compressed', jobId, resultBytes: 40, savedPercent: 60 })
const ended = () => vi.waitFor(() => expect(run.running.value).toBe(false))
const states = () => run.rows.value.map((row) => `${row.state}:${row.note}`)

let edited = false
const holds: boolean[] = []
const reload = vi.fn()
registerCompressViewer({ path: () => 'C:\\Books\\A.pdf', hasUnsavedChanges: () => edited, hold: (isHeld) => holds.push(isHeld), reload })

beforeEach(async () => {
  edited = false
  for (const call of Object.values(service)) call.mockReset().mockResolvedValue(undefined)
  reload.mockReset()
  await run.keep()
  run.close()
  for (const call of Object.values(service)) call.mockClear()
})

describe('compression run', () => {
  it('puts a checked file in place, shows it anew at once, and Undo does so again', async () => {
    service.compressPdf.mockImplementation(async function* () { yield frame({ phase: 'Checking', page: 1, pages: 2 }); yield good() })
    expect(startCompressRun(['c:\\books\\a.pdf'], '')).toBe(true)
    await ended()
    expect(service.commitCompress).toHaveBeenCalledWith('job')
    expect(reload).toHaveBeenCalledTimes(1)
    expect(startCompressRun(['x.pdf'], '')).toBe(false)      // the result was not answered yet
    await run.undo()
    expect(service.undoCompress).toHaveBeenCalledWith('job')
    expect(reload).toHaveBeenCalledTimes(2)
    expect(run.isShown.value).toBe(false)
  })

  it('leaves a file edited meanwhile, and takes nothing back over unsaved edits', async () => {
    service.compressPdf.mockImplementation(async function* () { edited = true; yield good() })
    startCompressRun(['C:\\Books\\A.pdf'], '')
    await ended()
    expect(states()).toEqual(['skipped:edited'])
    expect(service.commitCompress).not.toHaveBeenCalled()
    expect(service.discardCompress).toHaveBeenCalledWith('job')

    edited = false
    run.close()
    service.compressPdf.mockImplementation(async function* () { yield good() })
    startCompressRun(['C:\\Books\\A.pdf'], '')
    await ended()
    edited = true
    await run.undo()
    expect(service.undoCompress).not.toHaveBeenCalled()
    expect(states()).toEqual(['done:undoEdited'])
    expect(run.kept.value).toHaveLength(1)
  })

  it('edits made while it was put in place: the original comes back, and the viewer keeps them', async () => {
    service.compressPdf.mockImplementation(async function* () { yield good() })
    service.commitCompress.mockImplementation(async () => { edited = true })
    startCompressRun(['C:\\Books\\A.pdf'], '')
    await ended()
    expect(service.undoCompress).toHaveBeenCalledWith('job')
    expect(reload).not.toHaveBeenCalled()
    expect(states()).toEqual(['skipped:edited'])
    expect(run.kept.value).toHaveLength(0)
  })

  it('takes no input while Undo puts the original back', async () => {
    service.compressPdf.mockImplementation(async function* () { yield good() })
    startCompressRun(['C:\\Books\\A.pdf'], '')
    await ended()
    holds.length = 0
    service.undoCompress.mockImplementation(async () => { expect(holds).toEqual([true]) })
    await run.undo()
    expect(holds).toEqual([true, false])
  })

  it('Stop ends the file under way and the ones after it; a file already done stays and can be taken back', async () => {
    service.compressPdf.mockImplementation(async function* (path: string, signal: AbortSignal) {
      if (path === '1.pdf') { yield good('one'); return }
      yield frame({ phase: 'Compressing', page: 1, pages: 9 })
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve()))
    })
    startCompressRun(['1.pdf', '2.pdf', '3.pdf'], '')
    await vi.waitFor(() => expect(run.frame.value?.phase).toBe('Compressing'))
    run.stop()
    await ended()
    expect(states()).toEqual(['done:done', 'skipped:stopped', 'skipped:stopped'])
    expect(service.compressPdf).toHaveBeenCalledTimes(2)
    expect(run.kept.value.map((row) => row.jobId)).toEqual(['one'])
  })

  it('leaves a file whose edits from before a crash were not answered yet', async () => {
    drafts.of.add('1.pdf')
    startCompressRun(['1.pdf'], '')
    await ended()
    drafts.of.clear()
    expect(states()).toEqual(['skipped:draft'])
    expect(service.compressPdf).not.toHaveBeenCalled()
  })

  it('a file that fails does not end the folder', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    service.compressPdf.mockImplementation(async function* (path: string) {
      if (path === '1.pdf') throw new Error('gone')
      yield path === '2.pdf' ? frame({ done: true, status: 'VerifyFailed', error: 'page 3: pixels' }) : path === '3.pdf' ? frame({ done: true, status: 'SkippedSmallGain' }) : good()
    })
    service.commitCompress.mockRejectedValue(new Error('in use'))
    startCompressRun(['1.pdf', '2.pdf', '3.pdf', '4.pdf'], '')
    await ended()
    expect(states()).toEqual(['failed:failed', 'failed:verifyFailed', 'skipped:skippedSmallGain', 'failed:failed'])
    expect(service.discardCompress).toHaveBeenCalledWith('job')
    error.mockRestore()
  })
})
