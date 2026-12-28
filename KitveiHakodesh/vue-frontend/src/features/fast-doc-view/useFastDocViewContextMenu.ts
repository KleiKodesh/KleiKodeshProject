import { IconSlideTextCursor20Regular } from '@iconify-prerendered/vue-fluent'
import { IconClipboardTextLtr20Regular, IconTextEffects20Regular, IconTextT20Regular } from '@iconify-prerendered/vue-fluent'
import { IconCopy20Regular, IconDocumentArrowRight20Regular, IconSearch20Regular, IconCut20Regular, IconClipboardPaste20Regular } from '@iconify-prerendered/vue-fluent'
import { useHostWindow } from '@/composables/detachedWindow/hostWindow'
import { t } from '@/i18n'
import type { ContextMenuItem } from '@/components/ContextMenu.vue'
import { copyOptionsSubmenu } from '@/components/copyOptionsSubmenu'
import { withCopyOptions, type CopyOptions } from '@/composables/copyOptions'
import type { PaneNavigation } from '@/composables/usePaneNavigation'
import { pasteIntoWord } from '@/webview-host/bridge'
import { toHebrewSearchQuery } from '@/features/book-view/lines/useBookViewLineCopyMenu'
import { logged } from '@/utils/errorLog'
import { selectedDrawing } from './fastDocViewSelectedDrawing'
import type { FastDocViewPasteOption } from './fastDocViewPasteHtml'

/**
 * The book view's text context menu (useBookViewLineCopyMenu) for a Word document: the same
 * labels, shortcuts and order, keeping only the items that need no book data. Copy is the
 * native copy of the rendered selection; the app-wide copy listener (GlobalContextMenu) applies
 * the shared "copy clean text" setting to it. Line links, bookmarks, notes, highlights, error
 * reports and the source/quote/notes/join copy options need book and line ids, so they are left out.
 */
export function useFastDocViewContextMenu(options: {
  selectAllInContainer: () => void
  paneNavigation: PaneNavigation
  /** Editing mode: copies a selection whose rows are not all drawn (select all) - resolves true when written, false when that failed, null when it is the browser's; awaited before Word pastes. */
  copySelection?: () => Promise<boolean | null>
  /** Editing mode: cut and paste at the head of the menu (the editor's own edits). */
  /** pasteRich: the clipboard's HTML too, as the editor's rich paste (useFastDocViewClipboard); else its text. */
  editing?: { cut: () => void; paste: (text: string) => void; pasteRich?: (option?: FastDocViewPasteOption) => Promise<void> }
}) {
  const hostWindow = useHostWindow()

  /** `ownOptions`: this copy's own, from the copy options menu; else the defaults. */
  function onCopy(ownOptions: CopyOptions | null = null): boolean {
    try {
      return withCopyOptions(ownOptions, () => hostWindow.document.execCommand('copy'))
    } catch {
      return false // clipboard unavailable
    }
  }

  /** As the book view: the clipboard is committed by the synchronous copy, then Word pastes. */
  function onPasteIntoWord(ownOptions: CopyOptions | null = null): void {
    void (async () => {
      const written = await options.copySelection?.()
      const copied = written === undefined || written === null ? onCopy(ownOptions) : written
      if (copied) await pasteIntoWord()
    })().catch(logged('useFastDocViewContextMenu: pasteIntoWord'))
  }

  /** The selection's Hebrew words as a library search, in this tab (the book view's own query rule). */
  function onSearchInRepository(): void {
    const selection = hostWindow.getSelection()
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return
    const query = toHebrewSearchQuery(selectedDrawing(selection.getRangeAt(0)).innerHTML)
    if (!query) return
    options.paneNavigation.openBookTarget({ route: '/search', title: t('bookView.copy.searchTabTitle', { query }), searchQuery: query })
  }

  /** The clipboard's text pasted by the editor (the window's own clipboard: the menu has no paste event). */
  function onPaste(): void {
    const editing = options.editing
    if (!editing) return
    if (editing.pasteRich) { editing.pasteRich().catch(logged('useFastDocViewContextMenu: paste')); return }
    hostWindow.navigator.clipboard.readText().then(editing.paste)
      .catch(logged('useFastDocViewContextMenu: paste'))
  }

  /** Word's paste options, as the button after a paste has them (FastDocViewPasteOptions). */
  const pasteOption = (option: FastDocViewPasteOption, icon: object) => ({
    label: t(`fastDocView.clipboard.${option}`), icon,
    action: () => { options.editing?.pasteRich?.(option).catch(logged('useFastDocViewContextMenu: paste with an option')) },
  })

  const items: ContextMenuItem[] = [
    ...(options.editing ? [
      { label: t('bookView.edit.cut'), icon: IconCut20Regular, action: options.editing.cut, shortcut: 'Ctrl+X' },
      { label: t('bookView.edit.paste'), icon: IconClipboardPaste20Regular, action: onPaste, shortcut: 'Ctrl+V' },
      ...(options.editing.pasteRich ? [{
        type: 'submenu', label: t('fastDocView.clipboard.pasteOptions'), icon: IconClipboardPaste20Regular,
        items: [pasteOption('keepSource', IconClipboardTextLtr20Regular), pasteOption('merge', IconTextEffects20Regular), pasteOption('textOnly', IconTextT20Regular)],
      }] : []),
    ] as ContextMenuItem[] : []),
    { label: t('bookView.selectAll'), icon: IconSlideTextCursor20Regular, action: options.selectAllInContainer, shortcut: 'Ctrl+A' },
    { label: t('bookView.copy.copy'), icon: IconCopy20Regular, action: onCopy, shortcut: 'Ctrl+C' },
    { label: t('bookView.copy.intoWord'), icon: IconDocumentArrowRight20Regular, action: onPasteIntoWord, shortcut: 'Ctrl+Shift+V' },
    { label: t('bookView.copy.toSearch'), icon: IconSearch20Regular, action: onSearchInRepository, shortcut: 'Ctrl+Shift+C' },
    // Not while editing: an editor's copy keeps the text as it is (useFastDocViewCopy, GlobalContextMenu).
    ...(options.editing ? [] : [copyOptionsSubmenu(onCopy, onPasteIntoWord, false)]),
  ]

  return { items, onPasteIntoWord, onSearchInRepository }
}
