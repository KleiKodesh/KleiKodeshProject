import { expect, it } from 'vitest'
import { headerField } from './fastDocViewHeaderFields'

const now = new Date(2026, 1, 3, 16, 5)
it('writes Word\'s codes in the short form of the language', () => {
  expect(headerField('PAGE')).toEqual({ code: 'PAGE', result: '1' })
  expect(headerField('DATE', 'he', now)).toEqual({ code: 'DATE \\@ "d.M.yyyy"', result: '3.2.2026' })
  expect(headerField('TIME', 'he', now)).toEqual({ code: 'TIME \\@ "H:mm"', result: '16:05' })
  expect(headerField('DATE', 'en-US', now)).toEqual({ code: 'DATE \\@ "M/d/yy"', result: '2/3/26' })
  expect(headerField('TIME', 'en-US', now)).toEqual({ code: 'TIME \\@ "h:mm am/pm"', result: '4:05 PM' })
})
