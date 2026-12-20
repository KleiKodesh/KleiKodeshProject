// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('./errorReportEndpoint', () => ({
  ERROR_REPORT_ENDPOINT: 'https://reports.test/api',
  ERROR_REPORT_TIMEOUT_MS: 1000,
  hasErrorReportEndpoint: () => true,
}))

// The report is posted by the service (the collector has no CORS headers).
vi.mock('@/webview-host/serviceClient', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  serviceCall: vi.fn(async () => ({ status: 200, body: '{}', error: '' })),
}))

function payload(id: string, withCorrection = false): any {
  return {
    report_id: id, sender_email: '', subject: 's', book_title: 'ספר', current_ref: 'א', line_number: 1,
    selected_text: 'x', error_details: 'טעות', context_text: '', file_path: '', source_folder: '',
    library_version: '', created_at: new Date().toISOString(), schema_version: 2,
    report_kind: withCorrection ? 'text_correction' : 'free_text', content_digest: '',
    location: { line_index: 0, book_id: 1, library_build_id: null, he_ref: null },
    source_hint: { source_folder: '', library_relative_path: '', repo_path: null },
    client: { app_version: '1', platform: 'test' },
    ...(withCorrection ? { correction: { original_line: 'x', original_selection: null, selection_offset: null,
      proposed_text: 'y', context_before: '', context_after: '' } } : {}),
  }
}

describe('error report history (device side)', () => {
  beforeEach(() => { localStorage.clear(); vi.resetModules() })

  it('counts each sent report and keeps history; saved ones can be edited, sent, cancelled', async () => {
    const svc = await import('./errorReportService')
    expect((await svc.sendErrorReport(payload('a'))).sentTotal).toBe(1)
    expect((await svc.sendErrorReport(payload('b'))).sentTotal).toBe(2)
    expect(svc.sentErrorReportList.value.map((e) => e.report_id)).toEqual(['b', 'a'])

    svc.queueErrorReport(payload('c', true))
    svc.queueErrorReport(payload('d'))
    svc.updatePendingErrorReport('c', { errorDetails: 'חדש', proposedText: 'z' })
    const c = svc.pendingErrorReportList.value.find((p) => p.report_id === 'c')!
    expect(c.error_details).toBe('חדש')
    expect(c.correction?.proposed_text).toBe('z')
    svc.removePendingErrorReport('d')
    expect(svc.pendingErrorReportList.value.map((p) => p.report_id)).toEqual(['c'])

    expect((await svc.sendPendingErrorReport('c'))?.sentTotal).toBe(3)
    expect(svc.pendingErrorReportList.value).toEqual([])

    svc.clearSentErrorReportHistory()
    expect(svc.sentErrorReportList.value).toEqual([])
    expect(svc.sentErrorReportTotal.value).toBe(3)

    vi.resetModules()
    const reloaded = await import('./errorReportService')
    expect(reloaded.sentErrorReportTotal.value).toBe(3)
  })
})
