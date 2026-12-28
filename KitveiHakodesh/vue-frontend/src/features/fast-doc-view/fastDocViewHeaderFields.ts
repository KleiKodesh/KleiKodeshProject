/** The fields the Header & Footer tab puts in: Word's codes, and what they show until the page counts them. */
export type HeaderField = 'PAGE' | 'NUMPAGES' | 'DATE' | 'TIME'

/**
 * A date or time in the language's own short form, as LibreOffice takes the number formatter's standard one (fldmgr.cxx SwFieldMgr::GetDefaultFormat), written
 * as Word's picture (ECMA-376 17.16.4.1).
 */
function picture(field: 'DATE' | 'TIME', language: string | undefined): string {
  const parts = new Intl.DateTimeFormat(language, field === 'DATE' ? { dateStyle: 'short' } : { timeStyle: 'short' }).formatToParts(new Date(2001, 1, 3, 4, 5))
  const isHalfDay = parts.some(({ type }) => type === 'dayPeriod')
  return parts.map(({ type, value }) => {
    switch (type) {
      case 'day': return 'd'.repeat(value.length)
      case 'month': return 'M'.repeat(Math.min(value.length, 2))
      case 'year': return value.length > 2 ? 'yyyy' : 'yy'
      case 'hour': return (isHalfDay ? 'h' : 'H').repeat(value.length)
      case 'minute': return 'mm'
      case 'dayPeriod': return 'am/pm'
      // the marks a language puts around a date (U+200F, a narrow space) are no part of a picture
      case 'literal': return value.replace(/[\u200E\u200F]/g, '').replace(/[\u202F\u00A0]/g, ' ')
      default: return ''
    }
  }).join('')
}

export function headerField(field: HeaderField, language?: string, now = new Date()): { code: string; result: string } {
  if (field === 'PAGE' || field === 'NUMPAGES') return { code: field, result: '1' }
  return {
    code: `${field} \\@ "${picture(field, language)}"`,
    result: new Intl.DateTimeFormat(language, field === 'DATE' ? { dateStyle: 'short' } : { timeStyle: 'short' }).format(now).replace(/[\u200E\u200F]/g, '').replace(/[\u202F\u00A0]/g, ' '),
  }
}
