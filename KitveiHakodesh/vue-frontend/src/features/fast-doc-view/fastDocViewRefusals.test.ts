// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { FAST_DOC_VIEW_EDIT_REFUSED } from '@/webview-host/notebooksApi'
import { ServiceError } from '@/webview-host/serviceClient'
import { documentRefusal, editRefusalReason } from './fastDocViewRefusals'
import he from '@/i18n/locales/he/fastDocView.json'
import en from '@/i18n/locales/en/fastDocView.json'

const refused = (reason: string, data = {}) => new ServiceError('refused', FAST_DOC_VIEW_EDIT_REFUSED, { reason, ...data })
const key = (path: string, named?: Record<string, unknown>) => path + (named ? JSON.stringify(named) : '')

describe('an edit refusal names its reason', () => {
  it('the place\'s by name, an unknown one Other', () => {
    expect(editRefusalReason(refused('Field'))).toBe('Field')
    expect(editRefusalReason(refused('Something'))).toBe('Other')
    expect(editRefusalReason(new Error('no refusal'))).toBe('Other')
  })
  it('the document\'s has a sentence of its own; a place\'s and another error have none', () => {
    expect(documentRefusal(refused('Indexing'), key)).toBe('fastDocView.notEdited.indexing')
    expect(documentRefusal(refused('ChangedOutside', { keptAt: 'C:\\j' }), key)).toBe('fastDocView.notEdited.changedOutsideKept{"path":"C:\\\\j"}')
    for (const error of [refused('Field'), refused('Other'), refused('toString'), new ServiceError('x', 'FastDocViewChangedOutside', { reason: 'ChangedOutside' }), new Error('x')])
      expect(documentRefusal(error, key)).toBeNull()
  })
  it('every one has its he and en text', () => {
    for (const texts of [he, en]) {
      for (const reason of ['Field', 'TrackedChange', 'Style', 'StyleName', 'NotRectangle', 'TooManyColumns', 'Other'] as const) expect(texts.formatBar.refusedReason[reason]).toBeTruthy()
      for (const reason of ['changedOutside', 'changedOutsideKept', 'indexing', 'waitingEdits', 'tooBig'] as const) expect(texts.notEdited[reason]).toBeTruthy()
      expect(texts.notEdited.changedOutsideKept).toContain('{path}')
    }
  })
})
