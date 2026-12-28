import { cleanHebrewText } from '@/utils/hebrewTextCleaning'
import { censorDivineNames } from '@/utils/censorDivineNames'
import { useSettingsStore } from '@/stores/settingsStore'
import { withoutPlaceMarks } from './fastDocViewPlaceMarks'

/** A tag (kept as is) or the text between tags (censored): attributes such as bookmark links never change. */
const TAG_OR_TEXT = /(<[^>]*>)/
const HEBREW_LETTER = /[א-ת]/

/** Divine-name censoring over the text of an HTML fragment only. */
export function censorDivineNamesInHtml(html: string, options: Parameters<typeof censorDivineNames>[1]): string {
  if (typeof options === 'string' ? options === 'none' : options?.mode === 'none') return html
  return html.split(TAG_OR_TEXT).map((part) => (part.startsWith('<') || !HEBREW_LETTER.test(part) ? part : censorDivineNames(part, options))).join('')
}

/** A block's or note's HTML as the reader shows it: without the marks of an edited page (they would cut a word; `isEdited`: it is one), the clean-text options, then the divine-name settings. */
export function fastDocViewDisplayHtml(html: string, isEdited = false): string {
  const settingsStore = useSettingsStore()
  return censorDivineNamesInHtml(cleanHebrewText(isEdited ? html : withoutPlaceMarks(html), settingsStore.cleanTextFlags), settingsStore.censorOptions)
}
