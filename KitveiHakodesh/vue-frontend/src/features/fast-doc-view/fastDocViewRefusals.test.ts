// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { FAST_DOC_VIEW_EDIT_REFUSED } from '@/webview-host/notebooksApi'
import { ServiceError } from '@/webview-host/serviceClient'
import { documentRefusal, editRefusalReason, failureText, isRefusal, isStopped } from './fastDocViewRefusals'
import { FastDocViewPlaceOutsideParagraph, FastDocViewTextChanged, RefusedAsChanged, RefusedEdit } from './fastDocViewEditing'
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
    expect(documentRefusal(refused('FindNotRead'), key)).toBe('fastDocView.notEdited.findNotRead')
    expect([isStopped(refused('Stopped')), isStopped(refused('Field')), isStopped(new Error('x'))]).toEqual([true, false, false])
    expect(documentRefusal(refused('FindNotRead'), key)).toBe('fastDocView.notEdited.findNotRead')
    for (const error of [refused('Field'), refused('Other'), refused('toString'), new ServiceError('x', 'FastDocViewChangedOutside', { reason: 'ChangedOutside' }), new Error('x')])
      expect(documentRefusal(error, key)).toBeNull()
  })
  it('what is told never shows the marker, and only an error of ours is told by its message', () => {
    const told = (error: unknown) => [failureText(error, key), isRefusal(error)]
    expect(told(refused('Field'))).toEqual(['notebooks.cannotEditHere', true])
    expect(told(new RefusedEdit())).toEqual(['notebooks.cannotEditHere', true])
    expect(told(new RefusedAsChanged())).toEqual(['notebooks.changedMeanwhile', true])
    expect(told(refused('TooMuchPasted'))).toEqual(['fastDocView.notEdited.tooMuchPasted', true])
    expect(told(refused('Indexing'))).toEqual(['fastDocView.notEdited.indexing', true])
    expect(told(new FastDocViewPlaceOutsideParagraph(1, 1, 'past', new Error('past')))).toEqual(['notebooks.cannotEditHere', false])
    expect(told(new FastDocViewTextChanged())).toEqual(['notebooks.textChanged', false])
    expect(told(new Error('the disk is full'))).toEqual(['the disk is full', false])
  })
  it('every one has its he and en text', () => {
    for (const texts of [he, en]) {
      for (const reason of ['Field', 'TrackedChange', 'Style', 'StyleName', 'NotRectangle', 'TooManyColumns', 'Other'] as const) expect(texts.formatBar.refusedReason[reason]).toBeTruthy()
      for (const reason of ['changedOutside', 'changedOutsideKept', 'indexing', 'waitingEdits', 'tooBig', 'findNotRead', 'tooMuchPasted'] as const) expect(texts.notEdited[reason]).toBeTruthy()
      expect(texts.notEdited.changedOutsideKept).toContain('{path}')
    }
  })
})
