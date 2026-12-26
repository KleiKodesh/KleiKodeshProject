import { SHORTCUTS_BY_ID } from '@/shortcuts/shortcutRegistry'

/** The notebook find's keys that act only while its bar shows (FastDocViewPage). */
const FIND_BAR_KEYS: readonly string[] = ['doc.find.previous', 'doc.find.matchCase', 'doc.find.wholeWord', 'doc.find.regex',
  'doc.find.preserveCase', 'doc.find.replaceOne', 'doc.find.replaceAll']
/** The keys a new notebook's first page takes itself (NotebookFastDocView onDraftFormatKey). */
const DRAFT_KEYS: readonly string[] = ['doc.format.bold', 'doc.format.italic', 'doc.format.underline']

/**
 * A text-editing key (bold, headings...; `ids`: the shortcuts it is) typed in an edited document - in either of its views or in a
 * note's editor - or a find key anywhere in its page while its find bar shows: the page's own handler takes it, never the
 * app (Ctrl+B is the reading toolbar's too). The find's toggles (Alt+W...) are the app's while no bar shows.
 */
export function isTextEditingKey(eventTarget: EventTarget | null, ids: readonly string[]): boolean {
  const target = eventTarget as Element | null
  if (!target?.closest) return false
  if (target.closest('.notebook-draft')) return ids.some((id) => DRAFT_KEYS.includes(id))
  const isInText = !!target.closest('.fast-doc-view [contenteditable="true"], .inline-note-text')
  const isFindShown = !!target.closest('.fast-doc-view')?.querySelector('[data-doc-find-bar]')
    || !!target.closest('[data-doc-find-shown]')      // a note's editor, drawn outside its page
  if (!isInText && !isFindShown) return false
  return ids.some((id) => {
    if (id === 'doc.find' || id === 'doc.replace' || id.startsWith('doc.find.')) return isFindShown || (isInText && !FIND_BAR_KEYS.includes(id))
    if (id.startsWith('doc.inlineSuggest.')) return isInText && !!target.closest('[data-inline-suggest-shown]')   // only while grey text shows
    return isInText && SHORTCUTS_BY_ID.get(id)?.scope === 'docEditing'
  })
}
