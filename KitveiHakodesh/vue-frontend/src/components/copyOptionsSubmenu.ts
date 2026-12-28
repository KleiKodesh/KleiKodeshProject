import {
  IconCopy20Regular, IconDocumentArrowRight20Regular, IconOptions20Regular, IconSave20Regular,
  IconTextFootnote20Regular, IconTextQuote20Regular, IconTextWrapOff20Regular,
} from '@iconify-prerendered/vue-fluent'
import type { ContextMenuCheckboxItem, ContextMenuSubmenuItem } from '@/components/ContextMenu.vue'
import { copyCleanMenuItems } from '@/components/copyCleanMenuItems'
import { SourceAtEndIcon, SourceAtStartIcon } from '@/components/textGlyphIcon'
import { useCopyOptionsDraft, type CopyOptions } from '@/composables/copyOptions'
import { t } from '@/i18n'

/**
 * The copy options of a text menu, after its copy commands. The ticks are for the copies in this submenu only;
 * "set as default" makes them the options of every copy. `bookText`: the options that need a book's lines
 * (source, quotation, notes, one block) too, not only the cleaning ones.
 */
export function copyOptionsSubmenu(copy: (options: CopyOptions) => void, copyIntoWord: (options: CopyOptions) => void, bookText: boolean): ContextMenuSubmenuItem {
  const { draft, reset, toggle, isDefault, setAsDefault, snapshot } = useCopyOptionsDraft()
  const bookItems: ContextMenuCheckboxItem[] = [
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.joinLines'), icon: IconTextWrapOff20Regular,
      get checked() { return draft.copyJoinLines },
      onChange: (value: boolean) => { draft.copyJoinLines = value },
    },
    // start/end: one choice shown as two checkboxes (ticking one clears the other).
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.sourceStart'), icon: SourceAtStartIcon,
      get checked() { return draft.copySourcePosition === 'start' },
      onChange: (value: boolean) => toggle('sourceStart', value),
    },
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.sourceEnd'), icon: SourceAtEndIcon,
      get checked() { return draft.copySourcePosition === 'end' },
      onChange: (value: boolean) => toggle('sourceEnd', value),
    },
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.quote'), icon: IconTextQuote20Regular,
      get checked() { return draft.copyAsSourceWithQuotation },
      onChange: (value: boolean) => toggle('sourceWithQuotation', value),
    },
    {
      type: 'checkbox', tick: true,
      label: t('bookView.copy.withNotes'), icon: IconTextFootnote20Regular,
      get checked() { return draft.copyWithNotes },
      onChange: (value: boolean) => toggle('withNotes', value),
    },
  ]
  return {
    type: 'submenu',
    label: t('bookView.copy.options'), icon: IconOptions20Regular,
    onMenuOpen: reset,
    items: [
      ...(bookText ? bookItems : []),
      ...copyCleanMenuItems(draft),
      { type: 'separator' },
      {
        label: t('bookView.copy.setDefault'), title: t('bookView.copy.setDefaultHint'), icon: IconSave20Regular, keepOpen: true,
        // Greyed out: the ticks are the default already.
        get disabled() { return isDefault() },
        action: setAsDefault,
      },
      { type: 'separator' },
      { label: t('bookView.copy.copy'), icon: IconCopy20Regular, action: () => copy(snapshot()) },
      { label: t('bookView.copy.intoWord'), icon: IconDocumentArrowRight20Regular, action: () => copyIntoWord(snapshot()) },
    ],
  }
}
