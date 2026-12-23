// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { editRefusalReason } from './useFastDocViewEditor'
import he from '@/i18n/locales/he/fastDocView.json'
import en from '@/i18n/locales/en/fastDocView.json'

describe('an edit refusal names its reason', () => {
  it('ChangedOutside (a big file changed on disk during edits) is named, unknown reasons are Other', () => {
    expect(editRefusalReason('ChangedOutside')).toBe('ChangedOutside')
    expect(editRefusalReason('Field')).toBe('Field')
    expect(editRefusalReason('Lists')).toBe('Lists')
    expect(editRefusalReason('Something')).toBe('Other')
    expect(editRefusalReason(undefined)).toBe('Other')
  })
  it('every named reason has its he and en text', () => {
    for (const reason of ['Field', 'TrackedChange', 'Style', 'StyleName', 'ChangedOutside', 'NotRectangle', 'TooManyColumns', 'Lists', 'Other']) {
      expect((he as any).formatBar.refusedReason[reason]).toBeTruthy()
      expect((en as any).formatBar.refusedReason[reason]).toBeTruthy()
    }
  })
})
